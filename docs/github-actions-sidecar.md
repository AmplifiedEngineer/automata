# GitHub Actions sidecar

This adapter dispatches a workflow in a separate public runner repository while keeping private project names, refs, task text, and repository credentials out of the dispatch event. The public workflow receives only a random 256-bit job ID. It exchanges a GitHub Actions OIDC token for the job payload and a short-lived GitHub App installation token through the harness sidecar.

## Trust model

- The sidecar binds every job to an explicit `GH_ALLOWED_TARGET_REPOSITORIES` allow-list.
- The GitHub App installation must be limited to the public runner repository and the private target repositories. Do not install it across the whole organisation unless needed.
- The app needs `Actions: write` for the runner repository, and `Contents: read/write`, `Pull requests: write`, and `Issues: read` for target repositories. Reduce permissions if a workflow does not need them.
- The runner accepts only OIDC tokens signed by GitHub with audience `ae-harness`, from the exact runner repo, protected branch, workflow file and `workflow_dispatch` event configured in the sidecar.
- A job can be claimed once. The returned installation token is scoped to the one target repository and expires according to GitHub's installation-token policy.
- The public repo should allow Actions only for approved actions, protect its default branch and workflow files with organisation rulesets, require CODEOWNERS review for `.github/workflows/**`, disable fork PR workflows, and allow dispatch only to trusted organisation members. Do not use `pull_request_target` to execute PR code.
- Put the sidecar behind HTTPS (for example, Cloudflare Tunnel + Access). The worker endpoint validates GitHub's signed OIDC identity; do not expose it on a public origin port. If Cloudflare Access protects the tunnel, create a service token for this application and store its client ID and secret as Actions secrets in the CI repo. Never put either value in the public workflow file.

The dispatch request does not accept arbitrary workflow refs. `GH_CI_REF` is fixed by the operator. The job ID is a bearer locator, not a secret that authorises a job; the OIDC identity and queued job record are both required.

## Configure

Create a GitHub App, install it only on the CI repo and approved private project repos, and set its permissions described above. Export:

```sh
GH_APP_ID=123456
GH_APP_INSTALLATION_ID=12345678
GH_APP_PRIVATE_KEY_PATH=/run/secrets/harness-app.pem
GH_CI_REPOSITORY=acme/project-x-ci
GH_CI_WORKFLOW=worker.yml
GH_CI_REF=main
GH_ALLOWED_TARGET_REPOSITORIES=acme/project-x
GH_RUNNER_SIDECAR_PORT=4782
# Optional override. The default is ~/.config/ae/automata/github-runner-jobs.sqlite.
# GH_RUNNER_JOBS_DB=/absolute/path/github-runner-jobs.sqlite
```

Keep the private key readable only by the harness service account. The sidecar binds to loopback. Publish it via an authenticated tunnel or reverse proxy with HTTPS. It does not require a long-lived user PAT.

## Run

```sh
bun --no-env-file src/cli.ts runner serve
bun --no-env-file src/cli.ts runner dispatch acme/project-x main "Implement issue PROJ-123; open a draft PR"
```

Use the returned job ID in the UI/activity record; do not print task payloads or the GitHub App token in logs. Job rows are retained for audit and one-time-claim enforcement; add retention only after the harness has persisted the result.

## Public worker workflow

Store this as `.github/workflows/worker.yml` in the CI repo. `HARNESS_URL` is an organisation Actions variable containing the HTTPS sidecar URL. The workflow file is public; it contains no private repository or credentials.

```yaml
name: Harness worker
on:
  workflow_dispatch:
    inputs:
      job_id:
        description: Opaque queued job ID
        required: true
        type: string
permissions:
  id-token: write
  contents: read
jobs:
  execute:
    if: github.repository == 'acme/project-x-ci' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    timeout-minutes: 360
    steps:
      - name: Claim authorised job
        id: claim
        env:
          ACTIONS_ID_TOKEN_REQUEST_URL: ${{ env.ACTIONS_ID_TOKEN_REQUEST_URL }}
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: ${{ env.ACTIONS_ID_TOKEN_REQUEST_TOKEN }}
          JOB_ID: ${{ inputs.job_id }}
          HARNESS_URL: ${{ vars.HARNESS_URL }}
          CF_ACCESS_CLIENT_ID: ${{ secrets.CF_ACCESS_CLIENT_ID }}
          CF_ACCESS_CLIENT_SECRET: ${{ secrets.CF_ACCESS_CLIENT_SECRET }}
        run: |
          set -euo pipefail
          oidc="$(curl --fail --silent --show-error \
            "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=ae-harness" \
            -H "Authorization: bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}" | jq -r .value)"
          curl --fail --silent --show-error -X POST "${HARNESS_URL}/claim" \
            -H 'content-type: application/json' \
            -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" \
            -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}" \
            -d "$(jq -n --arg jobId "$JOB_ID" --arg oidcToken "$oidc" '{jobId:$jobId,oidcToken:$oidcToken}')" \
            > "$RUNNER_TEMP/claim.json"
          echo 'payload-file='"$RUNNER_TEMP/claim.json" >> "$GITHUB_OUTPUT"
      - name: Run isolated worker
        env:
          CLAIM_FILE: ${{ steps.claim.outputs.payload-file }}
        run: |
          set -euo pipefail
          # Parse claim.json without printing it. Clone the exact returned repo/ref with
          # git -c http.extraheader using gitToken, execute the configured agent, and
          # create/update the PR. Never echo the token or enable shell tracing.
          # Implement this step with the pinned worker image/action for your agent CLI.
          echo 'Install and invoke the approved worker runtime here.'
      - name: Remove claim material
        if: always()
        run: rm -f "$RUNNER_TEMP/claim.json"
```

The example intentionally leaves the agent runtime as an explicit integration point: Codex/Claude CLI auth and the issue-specific execution contract must be supplied by your chosen worker image. For production, avoid writing the claim (which contains a Git token and private task text) to disk; pass it over stdin to a dedicated worker process and scrub its environment on exit. `RUNNER_TEMP` is ephemeral on GitHub-hosted runners, but deletion is still useful hygiene.

## Cleanup and observability

GitHub Actions logs can capture commands, environment dumps, and tool output. The worker must redact credentials before emitting output. Keep the harness's durable activity journal as the source of truth. Configure short Actions run retention for the public CI repository, and have a scheduled job delete completed runs after verifying the harness recorded their result. Deleting logs is not a substitute for preventing secrets from entering logs.

## Current limits

The sidecar supports dispatch and one-time claim. Job completion callbacks, log streaming, cancellation, stale-queue recovery, token revocation, configurable concurrency, and automated Actions-run cleanup should be added before unattended production use. If a claim succeeds but GitHub token issuance fails, mark/requeue the job operationally rather than rerunning the workflow with the same job ID.
