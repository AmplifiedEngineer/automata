# Remote connectivity plan

## Recommendation

Make **Cloudflare Tunnel + Cloudflare Access the primary remote transport and identity layer**. A named `cloudflared` tunnel provides outbound-only connectivity from the harness host. Cloudflare Access protects the API at the edge; the origin also validates Access JWTs (or enables `cloudflared` Protect with Access) so a routing mistake cannot bypass the policy. Tunnel supports WebSockets, which suits live activity updates.

For the native Android client, use Cloudflare Access **Managed OAuth** with Authorization Code + PKCE and a private-use Android redirect URI. Access supports non-browser OAuth clients and native redirect URIs. Keep the app free of Cloudflare service-token secrets. After Access authenticates the user, the harness applies its own tenant, project, and action permissions. Pair the device key with the Access identity so a lost phone can be revoked independently.

Keep **Tailscale Serve as an optional private-network transport** for customers who already operate a tailnet or explicitly want the harness inaccessible through Cloudflare. Do not make Tailscale a prerequisite for Cloudflare users. Never publish the control API without Access or equivalent origin authentication.

## Existing constraints

- `openDashboard` listens on `127.0.0.1` and checks `Host` against localhost. Write routes require same-origin JSON.
- The HTTP API returns workstream details, conversation, agent runs, and up to 80 activity events. It accepts questions, queued messages, controls, and lesson corrections.
- The React dashboard polls. There is no event stream, remote API authentication, native app, or device registry.
- Terminal events can contain repository paths and command output. Treat these as private operator data.

## Target shape

```mermaid
flowchart LR
  phone["Android app"] -->|"OAuth PKCE + HTTPS"| access["Cloudflare Access"]
  access -->|"Access JWT"| tunnel["Cloudflare Tunnel"]
  tunnel -->|"loopback reverse proxy"| api["Remote API adapter"]
  api --> app["Application ports"]
  app --> data["Tenant journal and config"]
  app --> workers["Isolated workstream workers"]
```

## Architecture

### Cloudflare edge

- Keep the local React dashboard on its current loopback port and behaviour.
- Add a separate `remote` adapter on another loopback port. Publish only that API through a named Cloudflare Tunnel. This avoids weakening the dashboard's current local `Host` and `Origin` checks.
- Put a Cloudflare Access self-hosted application in front of the API hostname before publishing the tunnel route. Use Managed OAuth for Android and browser login for a future web client.
- Validate `Cf-Access-Jwt-Assertion` at the API origin: signature, issuer, audience, expiry, not-before, and required identity claims. Cache signing keys with rotation support. Alternatively configure `cloudflared` Protect with Access and still apply application-level authorisation at the origin.
- Do not accept identity from `Host`, `Origin`, or arbitrary `X-Forwarded-*` headers. No service token or client secret belongs in the APK.
- For a hosted multi-tenant deployment, use one shared ingress tunnel (or a small redundant set) routing to the shared control plane. Route tenant identity inside the authenticated API; do not create one tunnel per tenant by default.

### Remote API and workflow

- Use versioned routes such as `/api/v1/workstreams`, `/api/v1/workstreams/{key}`, `/api/v1/workstreams/{key}/messages`, and `/api/v1/workstreams/{key}/controls`.
- Express application actions as domain commands and validate every boundary with Zod. Return stable error codes and require an idempotency key for writes.
- Authorise the Access subject against an application-level tenant/project membership. Cloudflare Access establishes identity; the harness decides which tenant data and actions that identity can access.
- Stream live activity over authenticated WebSockets. Include durable journal event IDs and a `since` cursor so reconnects replay missed events. Keep bounded polling as a fallback.
- Store per-device public keys and grants in the journal. Bind a device key on first OAuth login; revoke a device without changing the user's Cloudflare identity.
- Use least-privilege scopes: read workstreams/activity, ask questions, steer conversation, pause/resume. Exclude provider policy, tenant administration, and new-device approval from initial phone scopes.
- Audit each remote write with tenant, subject, device ID, workstream, action, timestamp, idempotency key, and outcome. Never log OAuth access/refresh tokens.
- Apply request-size and rate limits, short access-token lifetimes, refresh-token rotation/revocation, replay protection, and strict schemas.

### Android client

- Kotlin + Jetpack Compose. Views: workstream list, workstream activity, conversation/steering, connection and paired-device settings.
- Use the system browser for Managed OAuth Authorization Code + PKCE. Store refresh credentials using Android Keystore-backed encryption; keep short-lived access tokens in memory where practical.
- Cache read-only snapshots. If offline, keep messages clearly marked unsent and submit with idempotency keys after reconnection. Do not silently queue pause/resume.
- Deliver agent questions and daemon notifications as Android notifications with deep links to the workstream.
- Show terminal output as an expandable read-only block with labelled stdout/stderr, exit status, truncation marker, and copy action. Do not expose an interactive shell in the mobile app.

### Tailscale option

Offer Tailscale Serve as an alternate transport for a self-hosted customer who wants tailnet-only access. The same remote API, OAuth/device authorisation, journal cursor, and mobile screens remain in place. Tailscale network membership can narrow reachability, but must not replace API authentication or tenant authorisation.

## Multi-tenant cost model

This is an **illustrative managed-service estimate**, not an invoice forecast. It separates the connectivity bill from the dominant variable cost: model usage. Prices below are USD unless marked AUD. Estimates exclude tax, FX fees, customer-specific compute spikes, storage/backups, logs, data transfer, Liam memory hosting, tracker plans, and support.

### Cloudflare costs

| Deployment shape                                   |           Cloudflare Tunnel |                                                             Cloudflare Access | Cost implication                                                                                              |
| -------------------------------------------------- | --------------------------: | ----------------------------------------------------------------------------: | ------------------------------------------------------------------------------------------------------------- |
| Hosted SaaS, shared API                            |      One/few shared tunnels | Access for staff/admins; customer users authenticate through product identity | First 1,000 tunnels are included. Tenant count alone does not add tunnel charges.                             |
| Customer-hosted agent, one tunnel per tenant       | One tunnel per installation |                                         Access users per installation/account | First 1,000 tunnels included; additional tunnels are $4.50 each/month.                                        |
| Every product user authenticated as an Access seat |               Shared tunnel |                         First 50 active users free, then $7/active user/month | 1,000 users: $6,650/month. Prefer application-level customer identity to avoid charging Access per SaaS user. |

For a tunnel-per-customer model, 10,000 tenants means 9,000 paid tunnels: **$40,500/month** (about **A$60,900/month** at USD/AUD 1.5042). For a shared hosted service, the tunnel line remains near zero; use Access for the small operator/admin group and use the product's own tenant auth for customer seats.

### Compute and model assumptions

- **Control plane:** one always-on Linux Fargate task at 2 vCPU / 4 GB. Illustrative Sydney on-demand rate: $0.04856 per vCPU-hour and $0.00532 per GB-hour; 730 hours/month gives **$86.43/month**. Real deployments need redundancy and will scale this component.
- **Workstream worker:** one isolated 2 vCPU / 4 GB task, billed only while active: **$0.1184/task-hour**. At 2 active hours per ticket, compute is **$0.2368 per ticket**. This assumes the worker image runs the coding agent and checks directly; the current Docker/Podman-in-Docker setup must be adapted for a managed task runtime before using this estimate.
- **Model usage:** tenant-owned API keys are the default. The harness records per-tenant usage but does not pay the model bill. As an illustration, 500,000 input and 100,000 output tokens per ticket cost about **$2/ticket** on GPT-6.2 Sol, **$8/ticket** on GPT-6.2 Astra, or **$0.43/ticket** on Qwen 2.5 Coder 32B. Actual usage depends on repository size, agent turns, retries, review rounds, caching, and model choice. Do not pool a developer's interactive CLI subscription as the service's inference plan.
- **Turso config:** one shared registry can start on the free tier. If using one database per tenant, current plan limits/prices are 100 databases on Free, then Developer at $4.99/month (annual-billed equivalent) for unlimited databases; higher tiers may be needed for aggregate workload, retention, or support requirements. Runtime journals and Liam storage still need a durable-hosting design.

### Monthly workload scenarios

Assume **10 tickets per tenant per month**, with 2 worker task-hours per ticket, and one 2 vCPU / 4 GB always-on control-plane task. This cost table uses shared Cloudflare ingress, product-level tenant authentication, one Turso Developer plan, and no Access charge for customer seats.

| Tenants | Tickets/month | Worker compute | Model: GPT-6.2 Sol | Model: GPT-6.2 Astra | Estimated subtotal: Sol to Astra |
| ------: | ------------: | -------------: | -----------------: | -------------------: | -------------------------------: |
|      10 |           100 |         $23.68 |               $200 |                 $800 |           **$315 to $915/month** |
|     100 |         1,000 |        $236.80 |             $2,000 |               $8,000 |       **$2,328 to $8,328/month** |
|   1,000 |        10,000 |      $2,368.00 |            $20,000 |              $80,000 |     **$22,459 to $82,459/month** |

Subtotals include $86.43 shared control plane and $4.99 Turso Developer plan. The 10-tenant scenario could be about $5/month cheaper if it stays within Turso Free. At the reference FX rate of USD 1 = AUD 1.5042, the 1,000-tenant subtotal is about **A$33.8k to A$124.0k/month**. The model is the dominant cost and should be budgeted per tenant with hard monthly caps, per-stage model routing, cached prompts, and usage alerts.

Treat the Fargate worker cost as a lower-bound compute model: durable worktree storage, resilient journal storage, log ingestion, egress, and task orchestration add to it. AWS bills Fargate from requested CPU, memory, and storage while tasks run; tasks have 20 GB ephemeral storage included, and additional service/network charges may apply. A production quote should be rebuilt in AWS Pricing Calculator after deciding worker isolation and storage.

### Lower-cost alternatives to benchmark

1. **Use a lower-priced coding model by default.** Cloudflare Workers AI lists Qwen 2.5 Coder 32B at $0.66 per million input tokens and $1.00 per million output tokens. At the same assumed 500k/100k tokens per ticket, that is **$0.43/ticket**, versus $2 for GPT-6.2 Sol and $8 for GPT-6.2 Astra. The coding CLI adapters do not currently use Workers AI, so this requires an inference/tool-loop adapter and a repo-task quality benchmark. Use frontier models only for escalations, ambiguous plans, security-sensitive reviews, and failed cheap-model attempts.

2. **Consider Cloudflare Containers for isolated worker execution.** A 2-vCPU / 8-GiB / 16-GB `standard-3` container running for two hours has an illustrative charge of about **$0.21 per ticket** at 20% average CPU activity, before egress and filesystem snapshots. This calculation uses the listed rates for provisioned memory/disk and active CPU. It is slightly below the $0.237 Fargate task estimate, while providing twice the RAM. If CPU stays active above roughly 29% of the run, the Fargate estimate is cheaper. This is workload-sensitive: benchmark actual agent/check CPU before selecting it. Containers start with ephemeral disk; persist worktrees through snapshots or object storage, whose price and restore latency are excluded. The current nested Podman/Docker check flow must be adapted to run commands inside the isolated container.

3. **Move idle orchestration off an always-on VM.** A Cloudflare Workers Paid account starts at $5/month and includes initial Workers and Durable Objects usage. A Worker + Durable Objects can host the API, scheduler, and durable workflow metadata; it cannot run the current long-lived Node.js daemon and CLI subprocesses unchanged. This option requires event-driven scheduling/webhooks and container workers. Metered invocations, CPU, DO storage, alarms, and logging apply beyond included usage.

4. **Use the existing local Qwen runner for the prototype or a bring-your-own-compute tier.** Its inference API bill is zero while using already-owned hardware, but capacity, uptime, electricity, and hardware replacement are real costs. It is not a multi-tenant capacity plan by itself. BYOK similarly removes model charges from the harness operator's bill while shifting them to each customer; it does not reduce the ecosystem's total spend.

### Recalculated low-cost managed scenario

This alternative keeps the same 10 tickets/tenant workload and uses Cloudflare Containers at 20% average CPU activity, one $5/month Workers Paid account, one $4.99/month Turso Developer plan, and one shared tunnel. Container free allowances are applied once at the account level. The $5 Workers price is only the starting account charge; excess Workers/DO activity, storage snapshots, R2/FUSE, and egress can raise it. Tenant BYOK is the default; the optional Qwen column below is platform COGS only if inference is called through the platform's own Workers AI account. If the tenant supplies a key to a compatible provider endpoint, that provider bills the tenant instead.

| Tenants | Tickets/month | BYOK harness infrastructure | Optional platform Qwen usage | Platform total with Qwen |
| ------: | ------------: | --------------------------: | ---------------------------: | -----------------------: |
|      10 |           100 |                     **$30** |                          $43 |            **$73/month** |
|     100 |         1,000 |                    **$219** |                         $430 |           **$649/month** |
|   1,000 |        10,000 |                  **$2,106** |                       $4,300 |         **$6,406/month** |

The BYOK infrastructure column is the relevant platform cost when tenants use their own keys. It is roughly **14 to 74% lower** than the Fargate baseline under these assumptions, mostly because the $5 Workers starting charge replaces an always-on Fargate controller. Container compute itself is only modestly cheaper at low CPU activity. Add Cloudflare Container snapshots and storage once retention and checkpoint frequency are chosen.

### High-volume tenant example: 200 tickets/day, two users

For a single tenant processing **200 tickets/day**, use 30 days/month: **6,000 tickets/month**. If each takes two hours in a 2-vCPU / 8-GiB Cloudflare Container, that is 12,000 worker-hours/month. Average concurrency is about **17 workers** when arrivals are spread across 24 hours, or **50** if work arrives during an eight-hour operating window. A 2× burst target means planning for about 34 or 100 worker slots, respectively; queueing and rate limits should prevent an issue burst from launching all jobs at once.

At the 20% average CPU assumption, estimated Cloudflare Container charges are about **$1,257/month** after the account-level included allowance. Add the **$5/month Workers Paid starting charge**; one tenant config database can fit the Turso Free allowance and two Cloudflare Access users fit within the free 50-user tier. That gives a preliminary platform subtotal of about **$1,262/month (USD)** before durable journal/worktree snapshots, R2/FUSE, egress, logs, and excess Workers/DO usage. The account pays this infrastructure bill; the tenant's model provider bills its API key separately.

With the same 500k input / 100k output token assumption, the tenant's estimated model spend is:

| Model assumption   | Per ticket | Per day (200 tickets) | Per 30-day month |
| ------------------ | ---------: | --------------------: | ---------------: |
| Qwen 2.5 Coder 32B |      $0.43 |                   $86 |       **$2,580** |
| GPT-6.2 Sol        |         $2 |                  $400 |      **$12,000** |
| GPT-6.2 Astra      |         $8 |                $1,600 |      **$48,000** |

These are usage examples, not provider quotes. The tenant pays these amounts when calls use its own provider key. If the harness uses the platform's shared Workers AI account, that model usage becomes platform cost instead. Before selling this workload, benchmark token consumption and CPU on representative tickets, enforce per-tenant daily concurrency and spend alerts, and test provider rate limits with both users active.

For a simpler code-first pilot, a DigitalOcean Basic Droplet with 2 vCPU / 4 GiB is advertised at $24/month and Sydney (`SYD1`) supports Basic Droplets. It can host the existing daemon and a small worker pool behind Cloudflare Tunnel, replacing the $86.43 Fargate control-plane baseline. This trades autoscaling and managed isolation for lower cost and more operations; worker capacity must be sized from measured peak concurrency, memory, and build time. Do not treat a single droplet as an HA production design.

## Delivery sequence

1. **Architecture decisions and threat model:** decide hosted SaaS versus customer-hosted agents, tenant isolation, data residency, retention, and BYOK/API billing. The Cloudflare edge must be in the threat model.
2. **Remote API contract:** define v1 workstream, activity, conversation, notifications, questions, controls, and cursor schemas; map to application ports.
3. **Cloudflare edge and OAuth prototype:** configure a named Tunnel and Access self-hosted app; validate native Managed OAuth + PKCE with the Android callback; verify JWT validation at the origin before adding remote writes.
4. **Authorisation and audit:** implement tenant/project membership, device key binding/revocation, scopes, idempotency, audit events, request limits, and rate limits.
5. **Realtime transport:** add authenticated WebSocket subscription and journal replay; verify reconnect, duplicate delivery, and event retention.
6. **Android read-only alpha:** OAuth login, workstream list, activity/conversation, terminal output, and notifications.
7. **Android steering:** questions and queued direction, then explicit pause/resume confirmation and audit visibility. Add offline queue after idempotency behaviour is proven.
8. **Managed workers and cost controls:** adapt containerized verification to isolated cloud workers; add per-tenant budgets, model usage accounting, concurrency quotas, and kill switches.
9. **Cost benchmark:** compare the existing CLI providers, Qwen 2.5 Coder 32B through Workers AI, and the local Qwen runner on a representative issue set; measure task success, tool errors, token usage, CPU, memory, and elapsed time.
10. **Tailscale transport (optional):** implement if customer-hosted users request tailnet-only connectivity.

## Acceptance criteria

- The harness origin has no public listener and no router port-forwarding; only `cloudflared` establishes outbound connectivity.
- Cloudflare Access protects every published API route, and the origin rejects invalid, wrong-issuer, wrong-audience, expired, or not-yet-valid JWTs.
- The current local dashboard remains loopback-only and keeps its existing local browser checks.
- An unentitled or revoked user/device cannot read or mutate another tenant's data, even with a valid Access token.
- Reconnecting WebSockets resume from a durable cursor without losing accepted messages or duplicating effects.
- Every remote write is attributable to a user and paired device in the activity history.
- Cloudflare service-token secrets and provider credentials never ship in the APK.
- Each tenant has concurrency, storage, and model-spend limits; administrators can suspend a tenant without impacting others.
- Disabling the remote adapter removes the remote path while the local worker and dashboard continue.

## Open decisions

- Is v1 a centrally hosted SaaS, customer-hosted daemon, or both? This determines whether one shared Tunnel or one tunnel per tenant is appropriate.
- Should customer login use the operator's Cloudflare Access identity org, or a product-owned OIDC provider behind Access? Cost model assumes product-owned customer identity.
- Does the worker runtime move from Docker/Podman execution to isolated ECS tasks, or should tenants bring their own execution host?
- Set per-tenant event retention, terminal-output limit, memory/storage quotas, concurrency, and monthly inference budget.
- Choose whether Turso is a shared config registry or one config database per tenant, and whether runtime journal/Liam are self-hosted or managed.

## References

- [Cloudflare Tunnel overview](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/)
- [Cloudflare Access for self-hosted applications](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)
- [Cloudflare Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)
- [Cloudflare Access JWT validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)
- [Cloudflare Zero Trust pricing](https://www.cloudflare.com/sase/products/access/)
- [Cloudflare Tunnel platform pricing and limits](https://developers.cloudflare.com/tunnel/features/tunnels-for-platforms/)
- [AWS Fargate pricing](https://aws.amazon.com/fargate/pricing/)
- [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- [Cloudflare Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)
- [Cloudflare Containers pricing](https://developers.cloudflare.com/containers/platform/pricing/)
- [Cloudflare Container limits and instance types](https://developers.cloudflare.com/containers/platform/limits/)
- [Cloudflare Container disk persistence FAQ](https://developers.cloudflare.com/containers/faq/)
- [DigitalOcean Droplet pricing](https://www.digitalocean.com/pricing/droplets)
- [DigitalOcean regional availability](https://docs.digitalocean.com/platform/regional-availability/)
- [Turso pricing](https://turso.tech/pricing)
- [OpenAI API pricing](https://developers.openai.com/api/docs/pricing)
- [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)
