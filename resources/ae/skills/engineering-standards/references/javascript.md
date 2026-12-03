# JavaScript and TypeScript standards

Language-specific engineering standards for JavaScript and TypeScript, from the team's base standards. RFC 2119 keywords (MUST, SHOULD) carry their standard meanings.

The general rules (PR readiness, size, test types, the mocking philosophy, deployment) live in the main engineering-standards skill. This file adds only the JS and TS specifics and does not restate them. The project's own conventions, config and linters win where they disagree with this file.

## Validation and parsing: use a schema validator

**Prefer a schema validator (Zod, Valibot, or whatever the project already uses) for validation and parsing** over hand-written type guards, manual `if` checks, or casting with `as`. A schema is one source of truth: it validates at runtime and gives you the static type (Zod's `z.infer`, Valibot's `v.InferOutput`), so the shape and the check can't drift.

**Validate at the boundaries of the application.** Parse untrusted or untyped data the moment it enters the app, then work with typed values inside. Boundaries include:

- HTTP request bodies, query params, route params, and headers.
- Environment variables and config files.
- Responses from external APIs and third-party services.
- Message-queue and event payloads.
- Anything typed `any` or `unknown`: `JSON.parse` output, untyped DB rows, files read off disk.

In an HTTP handler, use `schema.safeParse(input)` and return a 400 on failure. `schema.parse(input)` throws, and Express turns an uncaught throw into a 500, which tells the client the server broke. Use `schema.parse(input)` where a throw is the right outcome, such as a config load that should stop the process at startup. Never cast across a boundary (`input as User`): `as` is a compile-time assertion with no runtime check, so malformed data flows straight in.

Check: `@typescript-eslint/consistent-type-assertions` with `assertionStyle: 'never'` bans `as` casts. `@typescript-eslint/no-unsafe-assignment` flags an `any` value, such as `JSON.parse` output, assigned to a typed variable, and `@typescript-eslint/no-explicit-any` flags an explicit `any`. The type-aware rules in this file need type information, which typescript-eslint gets from its `projectService` or `project` option.

### Pattern

Zod example (Valibot follows the same shape: define the schema, derive the type from it, parse at the edge):

```ts
import { z } from 'zod';

const CreateUser = z.object({
  email: z.string().email(),
  age: z.number().int().min(0),
});
type CreateUser = z.infer<typeof CreateUser>;  // type derived from the schema

app.post('/users', (req, res) => {
  const parsed = CreateUser.safeParse(req.body);  // returns a result, never throws
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid user' });  // bad input is a client error, not a 500
    return;
  }
  const body = parsed.data;  // typed CreateUser from here on
});
```

## Async: no floating promises

Every promise MUST be awaited, returned, or handled with `.catch`. A promise that nobody waits for hides its failure. Express 4 does not catch a rejected promise from an async handler, so the request can hang, or Node can exit on the unhandled rejection.

Check: `@typescript-eslint/no-floating-promises` flags a promise that is not awaited, returned or handled. `@typescript-eslint/no-misused-promises` flags an async function passed where a void-returning callback is expected, such as an async Express 4 handler. Both need type information.

## Testing: mocking in Jest or Vitest

**Prefer `mockDeep` for mocking objects, services, and interfaces.** Use `mockDeep<T>()` from `jest-mock-extended` (Jest) or `vitest-mock-extended` (Vitest) instead of hand-written `jest.fn()` object literals or `jest.mock()` module mocks.

Why:

- Type-safe: the mock is typed as `T`, so a change to the real interface breaks the test at compile time instead of passing against a stale shape.
- Deep by default: nested properties and methods are auto-stubbed, so `client.user.findMany()` works with no extra wiring.
- Less boilerplate: no per-method `jest.fn()`. The whole surface is mocked, and every call is a spy you can assert on.

This is the base rule "spy on the interface and verify call parameters" made concrete: a `mockDeep<T>()` is the typed interface spy. Inject it (constructor or parameter) rather than `jest.mock()`-ing the module, per the base rule "prefer dependency injection over global mocking".

### Pattern

```ts
// Jest: 'jest-mock-extended'   Vitest: 'vitest-mock-extended'
import { mockDeep, mockReset } from 'jest-mock-extended';
import type { OrderService } from './order-service';

const orders = mockDeep<OrderService>();  // fully typed, deep-mocked
beforeEach(() => mockReset(orders));       // fresh per test, no bleed

test('charges the customer once', async () => {
  orders.payments.charge.mockResolvedValue({ id: 'ch_1', status: 'paid' });
  await placeOrder(orders, cart);          // inject the mock
  expect(orders.payments.charge).toHaveBeenCalledWith(cart.total);
});
```

### When not to reach for mockDeep

- A single standalone function: `jest.fn()` or `vi.fn()` is enough.
- A module side effect you can't inject (a logger imported for its effect): `jest.mock()` or `vi.mock()` at the boundary.
- Anything the base rule says to leave alone: the database tables owned by another service, or a dependency you can exercise with a real object instead of a mock.

Check: we are not aware of a standard ESLint or typescript-eslint rule for the mock choice, so review it by hand.

## Common mistakes

- Repeating a bare string literal for a status, mode, or key. Define the values once in an `as const` object and derive the union type from it (`type Status = typeof Status[keyof typeof Status]`). Prefer that over a TS `enum`, which emits a runtime object and behaves differently under `const enum` and `isolatedModules`.
- Lint checks for the two points above: `no-restricted-syntax` with a `TSEnumDeclaration` selector bans enums, and `sonarjs/no-duplicate-string` (from `eslint-plugin-sonarjs`) flags a string literal repeated several times in a file.
