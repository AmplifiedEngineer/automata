# Source file conventions

## Names

Use lower kebab case and name a file for one domain capability or responsibility. Add a role suffix when it clarifies the boundary:

- `*.service.ts` for application/domain services
- `*.repository.ts` for persistence ports or implementations
- `*.adapter.ts` for external-system adapters
- `*.schema.ts` for boundary parsing and validation
- `*.factory.ts` for dependency selection and construction

Keep provider-specific code in provider-specific files. Avoid generic plural or catch-all names such as `issues.ts`, `clients.ts`, or `utils.ts`. Application port names can remain direct domain names, for example `issue-tracker.ts`.

## Functional style

Prefer named, stateless functions for transformations and domain rules. Keep I/O at adapters and application orchestration. Use classes when an instance must encapsulate state or a resource; put methods on the prototype instead of allocating per-instance closures when practical.

Use `neverthrow` `Result`/`ResultAsync` for expected failures and Zod safe parsing at external boundaries. Keep errors typed and preserve causes. Do not use exceptions for normal control flow. Translate errors only at a boundary that must expose a Promise or process-level failure.

Use `ts-pattern` for exhaustive branching over closed unions. Avoid wrapping every operation in a closure or abstraction without a clear boundary or reuse.
