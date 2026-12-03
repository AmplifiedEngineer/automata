# Engineering guidance

- Store repository plans under `.ae/plans/`; keep `docs/ae/` ignored as requested.

Follow the repository's [engineering standards](resources/ae/skills/engineering-standards/SKILL.md) and [architecture compliance rules](resources/ae/skills/implement/references/architecture-compliance.md). These project-specific rules make those standards concrete for AE Automata.

## Web application

- Keep the dashboard a client-rendered React single-page application built by Vite. It is a local operator console, so do not introduce server-side rendering unless a future requirement changes the deployment model.
- Use TanStack Query for server state: fetching, caching, mutation state, invalidation and refetching. Do not copy query data into component state. Use React state or reducers for short-lived UI state, and effects only to synchronize with browser or external systems.
- Keep UI modules feature-oriented and composable. Prefer small components with explicit props and callbacks over one large component or implicit shared state. Add a state library only when a concrete coordination problem is not handled cleanly by React and TanStack Query.
- Use the existing shadcn components and semantic theme tokens. Keep keyboard access, focus behavior, responsive layouts and reduced-motion support in scope. Avoid custom CSS unless a layout cannot be expressed clearly with the existing tokens and utilities.
- UI SDK currently backs the shared dialog behavior. Before adding or changing UI SDK components, read `node_modules/@ui-sdk/react/docs/llms.txt` and the relevant component guide; keep the library behind `web/components/ui` and preserve the app's theme tokens.

## Worker and backend

- Preserve the hexagonal dependency direction enforced by `test/architecture.test.mjs`: domain rules stay in `src/domain`, use cases and ports stay in `src/application`, and infrastructure integrations stay in `src/adapters`. The composition root wires adapters to application ports.
- Keep domain and application code independent of databases, HTTP clients, process APIs, and vendor SDKs. Add or extend a port at the application boundary and implement it in an adapter; validate external data at adapter boundaries.
- Prefer composable functions and explicit dependencies. Use Strategy when selecting interchangeable providers, a Facade to simplify a real subsystem boundary, or a Builder when staged construction materially improves readability. Do not add patterns solely to satisfy a checklist.
- Use `neverthrow` Results for expected operational failures that callers need to handle or compose. Reserve exceptions for unexpected failures or established boundary behavior; avoid throw/catch control flow for ordinary branching.
- Use `ts-pattern` for exhaustive handling of meaningful discriminated unions and state-machine variants. Keep simple conditions simple. Preserve exhaustiveness and avoid unsafe casts or `any` when extending a union.
- Keep strict TypeScript guarantees. `src/domain` and application ports compile under the strict domain config; expand strict coverage incrementally without weakening existing checks. Do not use `any` or assertions to make a change pass; model uncertain values as `unknown` and narrow them explicitly.
- Treat every runtime boundary as untrusted, including HTTP request and response bodies, environment variables, CLI output, files, database rows, event payloads, MCP results and vendor SDK data. Parse inputs with Zod before using them, and validate data before persisting or returning it across a boundary.
- Derive TypeScript types from Zod schemas where practical. Prefer strict object schemas for application-owned contracts; allow forward-compatible external fields only when the integration requires them and document that choice.
- Use `safeParse` when invalid data is an expected recoverable outcome and compose its error as a `Result`; use `parse` where invalid data should fail at the boundary. Avoid unchecked `JSON.parse`, `any`, and type assertions as substitutes for validation.
- Keep the backend replaceable by a future Rust service. Treat the React app as an HTTP client: use explicit, versionable JSON request and response contracts, standard HTTP semantics, and transport-level data types that can be implemented independently in TypeScript and Rust. Keep backend business rules out of the browser and avoid relying on TypeScript-only serialization behavior or shared runtime classes at the API boundary.
- Keep backend capabilities behind transport-independent application interfaces. Isolate process, filesystem, database, and provider-specific details in adapters so an Axum (or equivalent) service can replace the TypeScript host without changing the React UI or domain contracts.

## Design choices

- Apply SOLID, composition, and dependency inversion where they reduce coupling or clarify ownership. Prefer the simplest design that keeps responsibilities and boundaries clear.
- Make state ownership explicit. Persistent workflow state belongs in the journal/configuration layer; remote tracker or provider state belongs behind adapters; ephemeral screen state belongs in React.
- Before changing a public API, persisted schema, ownership boundary, or runtime security model, document compatibility and migration needs and follow the architecture compliance rules.
