# Engineering guidance

Follow the repository's [engineering standards](resources/ae/skills/engineering-standards/SKILL.md) and [architecture compliance rules](resources/ae/skills/implement/references/architecture-compliance.md). These project-specific rules make those standards concrete for AE Automata.

## Web application

- Keep the dashboard a client-rendered React single-page application built by Vite. It is a local operator console, so do not introduce server-side rendering unless a future requirement changes the deployment model.
- Use TanStack Query for server state: fetching, caching, mutation state, invalidation and refetching. Do not copy query data into component state. Use React state or reducers for short-lived UI state, and effects only to synchronize with browser or external systems.
- Keep UI modules feature-oriented and composable. Prefer small components with explicit props and callbacks over one large component or implicit shared state. Add a state library only when a concrete coordination problem is not handled cleanly by React and TanStack Query.
- Use the existing shadcn components and semantic theme tokens. Keep keyboard access, focus behavior, responsive layouts and reduced-motion support in scope. Avoid custom CSS unless a layout cannot be expressed clearly with the existing tokens and utilities.

## Worker and backend

- Preserve the hexagonal dependency direction enforced by `test/architecture.test.mjs`: domain rules stay in `src/domain`, use cases and ports stay in `src/application`, and infrastructure integrations stay in `src/adapters`. The composition root wires adapters to application ports.
- Keep domain and application code independent of databases, HTTP clients, process APIs, and vendor SDKs. Add or extend a port at the application boundary and implement it in an adapter; validate external data at adapter boundaries.
- Prefer composable functions and explicit dependencies. Use Strategy when selecting interchangeable providers, a Facade to simplify a real subsystem boundary, or a Builder when staged construction materially improves readability. Do not add patterns solely to satisfy a checklist.
- Use `neverthrow` Results for expected operational failures that callers need to handle or compose. Reserve exceptions for unexpected failures or established boundary behavior; avoid throw/catch control flow for ordinary branching.
- Use `ts-pattern` for exhaustive handling of meaningful discriminated unions and state-machine variants. Keep simple conditions simple. Preserve exhaustiveness and avoid unsafe casts or `any` when extending a union.
- Keep strict TypeScript guarantees. `src/domain` and application ports compile under the strict domain config; extend strict coverage incrementally when touching less strict areas rather than weakening existing checks.

## Design choices

- Apply SOLID, composition, and dependency inversion where they reduce coupling or clarify ownership. Prefer the simplest design that keeps responsibilities and boundaries clear.
- Make state ownership explicit. Persistent workflow state belongs in the journal/configuration layer; remote tracker or provider state belongs behind adapters; ephemeral screen state belongs in React.
- Before changing a public API, persisted schema, ownership boundary, or runtime security model, document compatibility and migration needs and follow the architecture compliance rules.
