# AE Automata

A local TypeScript service that delivers an assigned issue to a GitHub pull request and follows the human review. Each ticket has a durable workstream, a private Git worktree and a versioned plan. The worker and React dashboard run as separate processes. A supervised process can restart while a paused ticket stays paused.

## Run it

Node.js 26 is the required runtime, and npm is the package manager. `package-lock.json` is committed, and `npm ci` installs the locked dependencies. The project pins Node 26.15.1 in `mise.toml`. With mise, run `mise install`; use `mise exec -- node …` or initialise mise in your shell so its shims precede Homebrew in `PATH`. Otherwise, `which node` can continue to resolve to Homebrew. Node runs the TypeScript sources directly, without a compile step.

Install Git, GitHub CLI, TWG CLI (recommended for Jira), ACLI (Jira fallback), and Podman or Docker. During setup, choose either ChatGPT subscription sign-in or an OpenAI API key for Codex, and either Claude subscription sign-in or an Anthropic API key for Claude Code. The subscription sign-in runs on the host in your browser. Set `agentExecution` to `host` in `config.json` to run the installed CLIs directly. Start the container runtime, then run:

```sh
npm ci
gh auth login --hostname github.com
gh auth setup-git --hostname github.com
twg login
# Optional Jira fallback: acli jira auth login --web
npm start
```

On first run, `npm start` opens a local browser wizard. It detects TWG, ACLI, `liamd`, `gh`, Codex, Claude Code, Podman and Docker, checks GitHub CLI authentication for the selected host, and preselects sensible local defaults. Detected tools are shown before saving; you still choose the tracker, organisation, repository and project details. The wizard can start Codex's `codex login` flow and Claude's `claude setup-token` flow on the host, so their browser sign-in does not need to run inside a worker container. Codex's ChatGPT OAuth credentials, including its refresh token, are stored in a private file under `~/.config/ae/automata/codex`; Claude's subscription token and any API keys are stored in the private `.env` file. Credentials are never returned to the setup page. It creates `~/.config/ae/automata/config.json`, initialises the project settings database, and writes a private `.env` template beside the config. The wizard binds to loopback only. You can also open it with `npm run setup`.

Stop the worker and dashboard before reconfiguring. Run `npm run setup` to replace the bootstrap and selected tenant/project configuration; the wizard pre-fills the current settings and preserves existing `.env` values. Changing trackers selects a separate state directory so each tracker keeps its own journal and worktrees. Restart the worker and dashboard after setup. The screen follows your system appearance by default; choose light or dark in the wizard to override it.

The setup wizard also lets you choose whether to build the agent image locally or pull a prebuilt image, and limit parallel verification containers independently of agent workstreams. Checks each use a container capped at 4 GiB; leave the limit at one on smaller hosts.

For networks that block public npm access, point npm at your company mirror with `npm ci --registry="$NPM_REGISTRY"`. The agent runtime image is built for `linux/amd64` and `linux/arm64` and published to GitHub Container Registry as `ghcr.io/amplifiedengineer/ae-automata-agent:1` when files under `support/agent-runtime/` or the publishing workflow change on `main`. The GHCR package is public, so Podman and Docker can pull it without registry login. See [GitHub's GHCR authentication instructions](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry) if you choose to authenticate:

```sh
podman pull ghcr.io/amplifiedengineer/ae-automata-agent:1
```

For Docker, replace `podman` with `docker`. If preflight reports `unauthorized`, verify the image name and tag and try the pull directly. The setup wizard defaults to pulling this prebuilt image, so the work computer does not need npm access to build the agent runtime.

Set a Git author name and email. The worker builds the configured agent image in `build` mode or pulls it in `pull` mode. It also pulls each verification image through Docker or Podman when needed. `.env` selects one authentication method per provider with `CODEX_AUTH_METHOD` and `CLAUDE_AUTH_METHOD`. API-key mode passes `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` as appropriate. Codex subscription mode mounts its dedicated private `CODEX_HOME` into the sandbox so Codex can read and refresh `auth.json`; Claude subscription mode passes `CLAUDE_CODE_OAUTH_TOKEN`. Credentials are supplied at runtime and are not baked into the image. Jira uses the authenticated TWG CLI first and falls back to authenticated ACLI when TWG is unavailable or unauthenticated. Jira API credentials are not stored by the harness. For Linear, `.env` needs `LINEAR_API_KEY`. Then install and check the supervisors:

```sh
node src/cli.ts doctor
node src/cli.ts service install
node src/cli.ts service status
```

`npm start` builds the web assets, starts the worker and dashboard together, prints the dashboard URL, and opens it in your default browser. The dashboard shows only tickets assigned to the authenticated tracker user in a kanban from queue through human review. Ticket cards show workflow progress, start/pause/stop actions and queue ordering; global controls apply to all workstreams. Selecting a card opens its checkpoint, conversation, worktree, PR and event history. Agent output shows streaming Claude text and structured results. The Worker output button opens a terminal view of the master orchestrator log, refreshed every second and capped at 200 KB. Stop preserves the checkpoint. The dashboard can display local state and accept control commands while the worker is stopped.

Use the header controls to change layout width or theme, open notifications, view the master worker terminal, and open Configuration. The Configuration screen reads and updates the setup values without exposing credentials. Runtime configuration changes require restarting the worker and dashboard. Tickets in To Do can be removed back to the backlog from their card. Dashboard and workstream failures also appear in Notifications.

Oxfmt formats the code. `npm run format` formats the repository, and the pre-commit hook formats staged source files automatically. `npm ci` registers the repository hook through the `prepare` script.

`service install` installs and starts two per-user launchd jobs on macOS, or two systemd user units on Linux. macOS user agents run while the account is logged in. Both supervisors restart failed processes. Use `service stop`, `start`, `restart` and `uninstall` for the pair. Installation captures the current executable, working directory, PATH, `.env` file path and optional LIAM_CONFIG. Config, secrets, database and state default under `~/.config/ae/automata/`. Set `AE_CONFIG` and `AE_ENV_FILE` to select different files. For a foreground worker without a dashboard, use `node src/cli.ts run --worker-only`; `node src/cli.ts web` runs only the dashboard. The CLI loads `.env` beside its config file, with exported environment variables taking precedence. `once` runs one live polling cycle.

At service startup the worker preflights the bundled skills, the configured agent runtime and its credentials, the container runtime and configured images (building or pulling the agent image, then pulling missing verification images), and the Git author identity. It does not pick up tickets while preflight is failing. Tracker identity and GitHub API access are checked before work starts; use `doctor` to check repository access and configured base branches as well.

## Configuration and credentials

The bootstrap file selects a tenant, state directory and configuration database. Project routes, plan authority, agent provider, concurrency and poll settings live in libSQL. First-run setup stores the bootstrap config, environment file, database and state under `~/.config/ae/automata/`. Existing setups keep their configured paths. For hosted Turso set `registryUrl` to your `libsql://…turso.io` URL and supply `TURSO_AUTH_TOKEN` in the process environment before opening the setup wizard. An import transaction replaces one tenant's project definitions. Stage provider and role instructions are loaded at each invocation. Restart the worker and dashboard for changes to other workflow settings. Use a distinct dashboard port per tenant on a shared host. A previous single-tenant Jira configuration seeds the default tenant once and can reuse its existing journal.

| Issue source  | Tenant tracker setting                                    | Selection and credentials                                                                                                                                                                                                                                                                                                                                                                             |
| ------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Jira Cloud    | `{"type":"jira","url":"https://your-team.atlassian.net"}` | Authenticated TWG CLI account (preferred) or ACLI account and exact status name. Run `twg login`; the adapter falls back to ACLI if TWG is missing or unauthenticated. No Jira token is saved in the harness. Select the matching Jira site in the CLI when you have more than one.                                                                                                                   |
| Linear        | `{"type":"linear"}`                                       | Authenticated Linear user, team key and state name. Supply a personal `LINEAR_API_KEY`.                                                                                                                                                                                                                                                                                                               |
| GitHub Issues | `{"type":"github"}`                                       | Open issues assigned to the authenticated GitHub user with the configured label. Optional project `issueRepo` selects a separate issue repository. `githubHost` defaults to `github.com`; use a host such as `tenant.ghe.com` for GitHub Enterprise Cloud and run `gh auth login --hostname <host>` plus `gh auth setup-git --hostname <host>`. Optional `githubOrg` constrains repository ownership. |

Set `agentProvider` to `codex` (default) or `claude` at tenant level or for an individual project. All three trackers use GitHub for Git and PR review. Initialise Git HTTPS credentials and grant the service account the repository access it needs to push branches, manage PRs and read checks. The default concurrency is two workstreams.

The GitHub issue and pull request adapter uses Octokit. It resolves authentication through
`gh auth token --hostname <host>` without logging the token. Linear uses the official
`@linear/sdk` and reads `LINEAR_API_KEY` from the environment.

Jira defaults to TWG with ACLI fallback. To opt into direct Jira Cloud REST calls for identity,
discovery, issue reads and comments, supply an Atlassian OAuth 2.0 access token as
`JIRA_OAUTH_ACCESS_TOKEN` through your process environment. Use a token issued for your own
authorised integration and the configured site. This mode does not obtain or refresh tokens
and is intended for trials. Mapped workflow transitions still use the guarded ACLI command.
The default CLI mode needs no personal Jira API token.

## Pause, resume and steer

```sh
node src/cli.ts pause CLIP-123
node src/cli.ts stop CLIP-123
node src/cli.ts start CLIP-123
node src/cli.ts context CLIP-123 "Mobile clients can still send an empty value."
node src/cli.ts request CLIP-123 "Add a regression case for those clients."
node src/cli.ts resume CLIP-123
```

A pause or stop takes effect at the next safe checkpoint. An in-flight CLI call, test or remote operation can finish. Both preserve the current workstream checkpoint; Start resumes it. The dashboard also has global Start, Pause and Stop controls. Reordering queued cards changes the durable dispatch order. A verified candidate can proceed to publication without rebuilding. An interrupted implementation call is replayed from the last committed candidate in a private worktree.

Context records a fact or constraint. A side request asks for a change to the ticket. Both survive a daemon or dashboard restart. New direction supersedes an unpublished plan, invalidates its approval and goes back through planning and verification. A change that was already pushed is reconciled first, then the new request is processed against the same PR. Completed actions and open questions remain in the history. Local Q&A is available without steering a workstream.

## Architecture and durable workflow

The **Workstream** aggregate owns the lifecycle of one ticket. Its state machine covers planning, optional approval, implementation, checks, self-review, publication, and acknowledgement or clarification. A ticket waits at the build and review gates while an older ticket in the same repository and base changes a path it also changes. The wait ends when that ticket finishes, or when an operator releases it. A failed check or blocking self-review feeds the implementation repair loop. Operator pause is independent of the checkpoint, so pausing at review preserves the candidate and the passing checks.

The harness runs on Node.js and uses the built-in `node:sqlite` driver for its local journals and locks.

| Layer                 | Code                                             | Responsibility                                                                                                       |
| --------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Domain                | `src/domain`                                     | Aggregate, legal transitions, ownership, plan authority, publication invariants, discussion and public writing rules |
| Application           | `src/application`                                | Deliver a workstream, record an operator command and answer a question through ports                                 |
| Issue adapters        | `src/adapters/issues`                            | Jira, Linear, GitHub Issues and pull request integration                                                             |
| Agent adapters        | `src/adapters/agents`                            | Claude Code, Codex, role prompts and isolated Git worktrees                                                          |
| Configuration         | `src/adapters/configuration`                     | Zod contracts and Turso/libSQL tenant configuration                                                                  |
| Memory                | `src/adapters/memory`                            | Liam MCP integration with local journal fallback                                                                     |
| Journal               | `src/adapters/journal`                           | Durable SQLite workstream state, events and queued messages                                                          |
| Operations            | `src/adapters/operations`                        | Daemon, dashboard HTTP API, message validation and OS supervision                                                    |
| Runtime and telemetry | `src/adapters/runtime`, `src/adapters/telemetry` | Managed subprocesses and OpenTelemetry                                                                               |
| Composition and UI    | `src/cli.ts`, `web/app.tsx`, `web/features`      | Wire the ports and serve the React interface built with Vite                                                         |

An SQLite transaction persists a ticket snapshot with its journal event. Operator commands use a separate transactional inbox, so a worker saving an older in-memory snapshot cannot overwrite newer direction. A repeat delivery with the same command ID is idempotent. An exclusive lock admits one worker per state directory. Liam handles scoped recall and learning. The local journal is authoritative for restart and delivery reconciliation. Back up the entire state directory, the registry and Liam's storage.

### Optional: install LIAM for shared semantic memory

The workbench runs without LIAM using its local journal memory. Install LIAM when you want semantic recall and a shared memory store across separate harness state directories.

Use the LIAM source revision in `pins.json`. Its workspace and daemon use Apache 2.0. The older `v0.1.1` daemon package declares AGPL-3.0-only. The instructions below build the pinned source using the upstream Rust toolchain. The daemon and CLI are separate programs from this project.

```sh
git clone https://github.com/protocortex/liam.git vendor/liam
LIAM_REVISION="$(node -p 'require("./pins.json").liam')"
git -C vendor/liam checkout --detach "$LIAM_REVISION"
(cd vendor/liam && cargo install --locked --path crates/daemon)
mkdir -p ~/.liam
test -f ~/.liam/liam.toml || cp vendor/liam/liam.toml ~/.liam/liam.toml
export LIAM_CONFIG="$HOME/.liam/liam.toml"
liam fetch-models
liamd serve
```

Start `liamd serve` once under the service account, in another terminal or under a supervisor. If an existing service already owns the same socket, use that service. The harness launches `liamd proxy` and negotiates the MCP tools for each client process. All worktrees in the daemon share one multiplexed connection. An optional top-level `liamBinary` can point to an absolute path. Set the same `LIAM_CONFIG` for the server, harness and Q&A CLI when using custom paths.

## What starts and stops work

| Event                                                | Behaviour                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Assigned issue is in the configured status           | A polling cycle picks it up, including eligible issues already present at startup. The order of the assignment and status changes does not matter.                                                                                                                                |
| A requirement is unclear                             | The harness posts a question to the ticket. The assignee, reporter and account IDs listed in the project's optional `jiraResponders` can answer.                                                                                                                                  |
| Requirements are clear                               | The planner records acceptance criteria, risks, sources and optional optimisations. The implementation worker receives an approved, versioned plan file and a linked Git worktree.                                                                                                |
| A test or self-review finds a problem                | The implementer receives the observed failure and retries. The default limit is three attempts per build. An inconclusive self-review or exhausted attempts produces a clarification request.                                                                                     |
| A candidate passes checks and self-review            | The harness pushes the verified commit to the ticket branch, opens a draft PR, marks it ready and links it from the issue. Project `reviewers` are GitHub logins to request. Repository CODEOWNERS rules can also nominate reviewers.                                             |
| A human leaves inline feedback                       | The worker reads the entire unresolved thread, path, diff hunk and outdated status. It answers in that thread, asks for clarification there or pushes a verified correction to the same PR and explains the change in one or two sentences. It leaves resolution to the reviewer. |
| A human leaves a review summary or top-level comment | The answer appears in the PR conversation. Authorised feedback comes from repository owners, members, collaborators, the operator or configured reviewers. Bot posts and the harness's own receipts do not trigger work.                                                          |
| The base conflicts with the branch                   | The worker merges the current base into the ticket branch in its own worktree, resolves the conflict, tests and reviews the result, then uses a normal fast-forward push. Ambiguous intent goes to the PR.                                                                        |
| A check fails on the PR head                         | With `watchCI` enabled, the worker reads check-run summaries and legacy commit statuses. It attempts a repair for the current head. Repeated failures from the same checks reach a retry limit and trigger a question.                                                            |
| Ownership or status changes                          | Reassignment pauses the job. Leaving the configured status pauses pre-PR work. An existing PR continues through review while the ticket remains assigned to the same user. Closing or merging the PR ends the job.                                                                |

The daemon polls for new tickets while existing builds run. `maxParallelWorkstreams` defaults to 2. Additional tickets queue until a slot is free. A ticket has one active operation. Tickets in the same repository share a bare Git object store and use distinct worktrees, branches and indexes. Fetch and worktree registration are serialised per repository. Implementation and verification overlap. Each test container has its own resource limits, so choose a concurrency value your machine can sustain. `once` drains the eligible queue before exiting. Polling can miss a ticket that enters and leaves the configured status between polls. A human approves and merges the PR.

## Plan authority and GitHub identity

Plans are saved as Markdown handovers under `.ae/plans/` and remain drafts until a reviewer approves them. The dashboard shows the full plan and supports keyboard navigation, approval, change requests with comments, and rejection. The worker implements only an approved plan. Older `planAuthority` settings remain accepted for configuration compatibility, but every plan now requires per-plan review.

- **exact** requires per-document confirmation. Review plans in the dashboard or reply with the exact `approve plan <number>` phrase shown in the tracker conversation. Changed input or a changed candidate invalidates stale work. Issue approval comes from the authenticated assignee. PR approval comes from top-level `operatorGithubLogin` if supplied, otherwise the authenticated GitHub login.

Using your personal GitHub login makes it the PR author. If you want to be the approving reviewer yourself, run the GitHub adapter and Git HTTPS pushes as a separate automation identity, set `operatorGithubLogin` to your personal login and add that login to the project reviewers.

## Tests and dependencies in the managed repository

The harness commits locally, archives the exact SHA and runs the configured command arrays in order inside one disposable container. The runner has a read-only root, a writable temporary working directory, no external network and no mounted Git, Jira or Codex credentials. The image must contain `sh`, `tar` and your build toolchain. Each check must return non-zero on failure. Changes to test files during execution are discarded with the container.

For projects with package dependencies, pre-build an image with the package manager and an offline cache for the target lockfile. For an npm project, bake the npm cache into the image, install from the committed `package-lock.json` with `npm ci --offline`, then run build, lint and test. Pin production verification images by digest and refresh the cache when dependencies change. For a Rust project, supply Rust, the locked crate dependencies and a suitable offline Cargo configuration. Tests that require network services need a project-specific runner extension.

Agent stages run in short lived containers from `support/agent-runtime/Dockerfile`. Claude runs through the Claude Code CLI with structured results and streaming output. Codex runs through its CLI. Credentials are passed only at runtime and are not baked into the image. For Codex subscription authentication, a single process-wide lock serializes Codex runs that share the refreshable auth file. Planning, review, writing and Q&A mount a private clone of the active worktree read-only. Implementation can write to its private clone. The harness applies only the resulting patch to the ticket worktree. Task files mount read-only. Containers have a read-only root, dropped Linux capabilities, no-new-privileges, process, memory and CPU limits, and no engine socket or general host home mount. Codex subscription mode mounts only its dedicated credential directory read-write so refreshed credentials persist. Agent containers need network access to provider APIs. Treat prompt injection as a risk because code running in the agent container can read the provider credential and use the container network. Set `agentExecution` to `host` to use installed CLIs with the configured credentials. `npm run dev` starts the harness dashboard and worker logs. `node src/cli.ts containers` lists harness containers. Use `containers inspect ID`, `containers logs ID` and `containers stop ID` to manage a harness container.

## Ask questions and inspect memory

```sh
node src/cli.ts status
node src/cli.ts history CLIP-123
node src/cli.ts ask CLIP-123 "Why did you choose this design, and what proved the fix?"
node src/cli.ts ask YOUR-ORG/YOUR-REPO "Which review mistakes keep recurring?"
```

Plans, failed checks, clarifications, self-reviews and verified corrections are exported to LIAM with `remember`. Each memory identifies its source ticket and journal event. Planning recalls related experience with `recall` and supplies it to implementation. Q&A also recalls from LIAM. Repository scopes separate unrelated projects. Ticket-specific Q&A includes recent journal evidence for the current operation. The writing and engineering standards take precedence over remembered observations.

LIAM is optional at runtime. If `liamd` is missing or unavailable, the harness recalls relevant prior plans, repairs, completed changes and verified lessons from the local journal and continues the workstream. Unreviewed or pending lessons are excluded. The journal remains authoritative, and event exports stay queued; LIAM is retried with backoff and catches up after it returns. The `doctor` command reports `local-journal` when running in fallback mode. Back up the harness state directory for local memory and Liam's event log and database for the shared memory store.

`npm run test:liam` runs an explicit live smoke test against the configured daemon. It records and recalls one diagnostic memory in a fresh diagnostics scope. `doctor` only negotiates tools and does not write a diagnostic memory.

## Public replies

Each coding CLI invocation loads the pinned writing-style and engineering-standards instructions. A separate writing pass drafts PR text, issue comments, review replies and Q&A answers. The publishing boundary rejects hash-shaped output and requests a rewrite. Short review replies answer the reviewer directly. For example, “The parser now skips blank lines. I added a regression test for an empty file.” Operational history retains Git object IDs for verification and crash recovery.

## Retry and operator recovery

Transient workstream errors retry with jittered exponential backoff, capped at 15 minutes, and honour a supplied `Retry-After` value. Errors that usually need a human change (missing executables, credentials, permissions, images or invalid project routing) put that workstream in **blocked** state instead of retrying on a loop. Fix the cause, then send `/retry` in Conversation or run `node src/cli.ts retry CLIP-123`; the saved checkpoint is retried. Unknown errors continue with backoff. Startup preflight failures show `needs-attention` and are retried periodically so a corrected local setup can recover without restarting the service.

A ticket that waits for shared files shows a Waiting on other tickets panel in the ticket inspector. An operator can release a blocker there, or send `POST /api/tickets/<KEY>/release` with the JSON body `{"token": "<UUID>", "blocker": "<KEY>"}` from the dashboard origin. The route answers 409 when the blocker is no longer a live blocker of that ticket, when the token was already used for a different blocker, or when the ticket is closed. It answers 404 for an unknown or unassigned ticket, 403 when the request is not same-origin JSON, 413 when the body is over 1000 characters, and 400 when the body is malformed. Reusing a token with the same blocker returns the current control state. It does not repeat the answer recorded the first time.

The dashboard shows blocked jobs, their recorded reason, daemon health, queued work and verification container use. `maxConcurrentChecks` limits simultaneous test containers independently of `maxParallelWorkstreams`; it defaults to one because each test container is capped at 4 GiB.

## Restart behaviour

A separate SQLite lock permits one writer for the state directory. The daemon journals a candidate before its first push. On retry it compares the remote SHA, looks up a PR by its head and base, and reconciles the authored comment ID or prepared text against the pre-send conversation before posting again. If the service rejects a non-fast-forward push, it fetches a fresh snapshot on a later cycle. It rechecks assignment, discussion, head and base before publication. Provider outages use bounded backoff. Remote services cannot participate in a single transaction, so a human closing, retargeting or editing a PR during publication can still race the final remote call. Inspect `history` for the exact outcome.

Finished operations remove their linked worktree and temporary local branch. Older journalled operations can finish in their original clone. Preserve the complete state directory during an upgrade or restart. It holds the common Git object store, active worktrees and SQLite journal. A hard kill between worktree creation and journal persistence can leave an orphan. With the daemon stopped, compare `git worktree list` on the managed bare repository with the active operation paths before removing an orphan worktree.

See [docs/backup-restore.md](docs/backup-restore.md) for a consistent backup and restore procedure.

## Development and verification

```sh
npm run typecheck
npm test
npm run bdd
npm run build
# Or run all four
npm run verify
```

Executable Gherkin features in `features/workstream.feature` drive the application through its ports. Scenarios cover verified delivery, clarification in the same review thread, reassignment, interruption after a push, pause and resume across restart, and a side request during verification. Integration tests use real local Git repositories, worktrees, journals and libSQL databases. Tracker services, coding responses, Liam and hosted CI are simulated in the offline suite. `doctor` checks the configured live integrations.

Run `npm run dev` to start the daemon, dashboard API and Vite development server together. Frontend and daemon logs stay in the terminal, and the dashboard Worker output view mirrors the master orchestrator log. The Vite server proxies dashboard API requests to the configured dashboard port. Use `npm run web` to run only the dashboard backend.

[Amplified Engineer skills](https://github.com/AmplifiedEngineer/skills) · [Liam](https://github.com/protocortex/liam) · [Codex CLI](https://developers.openai.com/codex/noninteractive/) · [Claude Code CLI](https://code.claude.com/docs/en/cli-reference) · [Turso](https://docs.turso.tech/sdk/ts/reference)

## Conversation, agent history and notifications

Open **Conversation** on a ticket to ask a follow-up or read its latest 100 successful exchanges. The CLI and dashboard share the transcript, and each follow-up includes the last 12 exchanges. **Agent history** lists the latest 100 invocations with provider, stage, timestamps, elapsed time and outcome. A process interrupted before recording its result leaves the run awaiting completion. These records stay in the tenant's SQLite journal.

The dashboard's **Notifications** menu lists the latest 40 clarification requests, plan approval requests, PR publications and workflow errors. Selecting a notification opens its ticket.

Agent traces are exported as OTLP/HTTP when a collector endpoint is configured. The setup wizard adds these optional entries to `.env`; set the base endpoint (for example `http://127.0.0.1:4318`) or set `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` directly (for example `http://127.0.0.1:4318/v1/traces`). The worker prints the resolved traces URL on startup and warns when export is disabled.

```dotenv
OTEL_SERVICE_NAME=ae-automata
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
OTEL_TRACES_SAMPLER=always_on
```

Export is opt-in. Each span records the coding stage, provider, duration and outcome. Prompts, source code, ticket descriptions and conversation text remain outside the span payload.

## Conversation-driven workstreams

Selecting a kanban card opens a right-side detail panel with Activity and Conversation tabs. Activity combines workflow events and coding agent invocations in time order. Conversation accepts steering requests (default), additional context and questions. Send `/start`, `/pause`, `/stop` or `/retry` as its own message. Steering is durably recorded immediately, including while paused. Questions are processed in submission order by the dashboard and survive restarts. Failed questions remain visible and can be sent again. Card actions stay available from the More actions menu, while queue ordering remains visible on queued cards.

Paste files or images into the message box, or use the multiple-file picker. Each message accepts up to eight files and 8 MiB combined. Files are stored with the local ticket and materialised for relevant provider calls. Attached material is shared with the configured model provider. Image and document interpretation depends on the selected CLI and file format.

## Built-in roles and live stage routing

The release bundles the Amplified Engineer skills, their workflows, templates, examples and references in `resources/ae/skills`. The upstream licence is included and the source revision is recorded in `pins.json`. This is a generated snapshot and should not be edited directly; see [resources/README.md](resources/README.md). Run `npm run skills:sync` to update the snapshot, or `npm run skills:check` to verify it. A weekly workflow opens a draft pull request when upstream publishes a newer tag. Each invocation receives its own reference copy. The planner uses plan and research, the implementer uses implement and commit, the reviewer uses review, and the writer uses pull-request when preparing PR text. Writing style and engineering standards apply throughout.

Configure `stages` on a tenant or project in the import JSON. Allowed stage names are `plan`, `implement`, `review`, `write` and `ask`. Each accepts a `provider` and additional trusted `instructions`. Provider precedence is project stage, tenant stage, project default, then tenant default. Instructions combine tenant and project guidance with the built-in role.

Edit the stage settings and run `node src/cli.ts config import tenant.json` while a ticket is active. The next invocation reads the committed libSQL settings. An invocation already running finishes with the role and provider it started with. With a shared registry the update applies to all workers using that tenant and project. Use Conversation to steer the requirements of an individual ticket.

The harness passes trusted role instructions through Codex's developer-instruction configuration or Claude Code's appended system prompt. The user prompt carries ticket context, steering, the approved plan, available evidence and recalled Liam lessons. The plan is checkpointed locally before implementation. The reviewer receives the plan, candidate and verification evidence. The daemon retains authority over publication, retries and approvals.
