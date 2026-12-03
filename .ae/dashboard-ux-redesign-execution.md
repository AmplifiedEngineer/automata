# Dashboard UX redesign execution

## Objective and acceptance criteria

- Status: implementation complete; automated verification passes; 200% zoom effective-width simulation passes
- Objective: Deliver the approved dashboard redesign in four small increments.
- Acceptance criteria: Follow the local approved plan at `docs/ae/plans/dashboard-ux-redesign.md`; preserve workflow semantics and API contracts; meet responsive, focus, loading, error, and status requirements.

## Scope

- Included: Theme and shell, board and cards, inspector and mutation feedback, supporting panels and configuration data access.
- Excluded: Backend workflow changes, new routes, analytics, saved views, drag and drop, new persisted preferences.

## Requirements and decisions

- Calm neutral design direction approved by the user.
- Keep Vite SPA, shadcn primitives, semantic theme tokens, and TanStack Query data ownership.
- Browser-test tooling and verification are included in the approved plan.

## Affected components

| Component                               | Change                                                         | Evidence or decision               |
| --------------------------------------- | -------------------------------------------------------------- | ---------------------------------- |
| `web/style.css`                         | Theme tokens and type base                                     | Approved plan visual specification |
| `web/app.tsx`                           | Selection stability, inspector sheet, query mutation ownership | R4-R6                              |
| `web/features/workstream-board/`        | Board, cards, summary, and extracted column definitions        | R1-R3, R7                          |
| UI primitives and panel features        | Dialog, dropdown menu, shared panel presentation               | R4, R8                             |
| `e2e/web`                               | Browser regression tests in Chromium and Firefox               | Approved verification plan         |
| `web/features/configuration-screen.tsx` | Query data ownership                                           | R8                                 |

## Steps

1. Update tokens and add accessible Dialog and DropdownMenu wrappers.
2. Reshape board hierarchy, summary, cards, and responsive layout.
3. Keep ticket selection stable and add pending/error mutation feedback.
4. Update supporting panels and configuration Query usage.
5. Review the diff and verify focus restoration after the selected card disappears.

## Verification

- `bun run typecheck` passed.
- `bun run test` passed: 49 tests across 9 files, 0 failures. This resolves the previously recorded failures in reliability, workflow, provider fixtures, and worker tests.
- `bun run test:web` passed: 10 tests in Chromium and Firefox, including search/count behavior, ticket action feedback, duplicate configuration-save prevention, keyboard menu/dialog behavior, reduced motion, and focus restoration after the selected card leaves the board.
- The focus test waits for actual board DOM removal; role queries had returned zero earlier because the open modal hides the page from accessibility queries.
- `bun run build` passed. It emits the existing 771.85 kB JavaScript chunk-size warning and Vite module-level `use client` directive warnings.
- `bun run bdd` exited successfully but discovered 0 scenarios and 0 steps; it provides no behavioral coverage yet.
- Chromium and Firefox passed horizontal-overflow checks at 320, 375, 768, 1024, and 1440 CSS pixels in light and dark themes. Keyboard menu navigation, Escape behavior, dialog focus containment, and reduced-motion transition removal also pass in both browsers.
- The browser suite also checks 720 CSS pixels, the effective viewport width for a 1440px desktop at 200% zoom. This verifies reflow at that effective width; native browser zoom controls were not exercised.
- Path-expansion tests passed for `~`, `$HOME`, and `${HOME}`, including an integration check that creates registry and state files in the expanded home directories.
- The configuration pane documents supported home-path forms. Frontend structure review confirmed feature folders, `.ts` for non-JSX modules, same-module value/type import grouping, and the centralized bottom export in `badge.tsx`. No follow-up edits were needed.
- `git diff --check` passed. The changed code and ledger were formatted. `bun run format:check` still reports 49 files outside this change that need formatting.
- Native browser zoom controls remain unverified. The effective 720 CSS pixel viewport for 200% zoom is covered in the browser suite.
- The approved redesign excludes `web/setup.html`; its standalone startup wizard remains outside this implementation. Keeping it independent lets the Bun host serve setup before the Vite dashboard is available.

## Risks and dependencies

- Semantic theme contrast was measured from the CSS token pairs: light/dark body text 14.64:1/16:1, muted text 4.93:1/6.82:1, primary text 6.22:1/9:1, and input boundaries 3.10:1/4.10:1. The input token was darkened to meet the 3:1 non-text contrast target. Browser testing verified keyboard menu/dialog behavior and reduced motion. Native browser zoom controls remain unverified; the effective-width viewport is tested.
- `bun run verify` was not run as one command, but its constituent typecheck, unit test, BDD, and build commands passed separately (BDD found zero scenarios).
- The user-requested local UI state review concluded that React state/reducers remain suitable for ephemeral UI and TanStack Query for server state. No cross-feature local coordination problem currently justifies adding signals, Jotai, or Zustand.
