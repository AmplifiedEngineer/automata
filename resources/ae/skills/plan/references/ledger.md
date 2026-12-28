# Implementation ledger

The ledger is the checklist that carries an approved plan through to the last pull request. The plan skill creates it when the user approves the plan. The implement skill works through it, one item at a time, and marks each item the moment it is done. A new session reads it and continues where the last one stopped.

The plan says what to build and does not change while the work runs. The ledger holds only progress. When they disagree about what to build, the plan wins.

## Location

Save it to `.ae/ledger/<plan-file-name>`, at the root of the checkout where the work runs. A plan at `docs/ae/plans/remove-note.md` has its ledger at `.ae/ledger/remove-note.md`.

It must stay out of git, because it changes on every branch of a stack. In a git repository, when `git check-ignore -q .ae/ledger/` fails, append the line `.ae/` to the file that `git rev-parse --git-path info/exclude` prints. When that file does not end in a newline, add one first.

Keep it until every pull request in it is merged, then delete it. The pr skill does this when it merges a pull request, and a resume does it for a pull request that merged elsewhere.

## Format

````markdown
# Ledger: <plan title>

Plan: docs/ae/plans/<slug>.md
Delivery: stacked

## Pull requests
| Segment | Title | Requires | Branch | Base | PR | Status |
|---|---|---|---|---|---|---|
| S1 | Store the owner of a note | none | feat/note-owner | main | https://github.com/o/r/pull/12 | open |
| S2 | Remove a note | S1 | feat/remove-note | feat/note-owner | | in progress |

## Items
### S1
- [x] 1. Add the owner field. Files: `src/store.mjs`, `test/store.test.mjs`. Check: `node --test`. Commit: 1a2b3c4
### S2
- [~] 2. Export remove(id). Files: `src/store.mjs`. Check: `node --test`.
- [ ] 3. Document remove(id). Files: `README.md`. Check: read the rendered page.

## Notes
- None
````

- **Delivery** is `single`, `independent` or `stacked`. Independent pull requests all target the default branch. In a stack, each one targets the branch of the one before it.
- **Pull requests** has one row per Segment, in delivery order. Each row settles the branch name and the base before any work starts. Its status is `todo`, `in progress`, `open`, `merged` or `blocked`.
- **Items** has one line per increment of the plan, in the order to build them, under its Segment. Each line names the files it touches and the check that proves it. Split an increment into two items when it needs two commits.
- **Notes** holds each block and its question, and each change to the ledger that the plan did not foresee.

| Mark | Meaning |
|---|---|
| `[ ]` | Not started |
| `[~]` | In progress |
| `[x]` | Done: its check passed, and its commit exists when the work is in git |
| `[!]` | Blocked. The reason is in Notes |

## Create it

After the user approves the plan, copy every Segment and every increment into the format above, with every item `[ ]` and every row `todo`. Check that each increment appears once, and that no Segment requires a later one. Then tell the user the path of the ledger.

When a ledger for the plan already exists, do not overwrite it. Bring it in line with the plan: add new items, keep the marks of the items that did not change, set a changed item back to `[ ]`, and record this in Notes.

## Work through it

1. Take the first item that is not `[x]` and whose Segment is not blocked. Mark it `[~]` before the first edit. Keep one item `[~]` at a time, except for items that run in parallel subagents.
2. Build it, run its check and commit it. Then mark it `[x]` and add the short commit hash. Do this before you start the next item. Small items are no exception: the saved ledger must show `[x]` for this item before any command edits a file for the next one, so never build or mark two items in one command. Never mark an item whose check did not pass.
3. When an item is blocked, mark it `[!]`, set its Segment to `blocked` and write the question in Notes. Continue with a Segment that does not require it.
4. When the last item of a Segment is `[x]`, open its pull request and write the URL in its row.

Only the main session writes the ledger. A subagent reports back, and the main session marks the item after it has checked the work.

## Resume it

Compare the ledger with the repository before you continue. The repository wins.

- `[x]`: confirm that the commit is on the Segment's branch with `git log`. Without a hash, confirm that the change is in the files. When it is not there, set the item back to `[ ]`.
- `[~]`: the last session stopped in the middle. Read `git status`, `git diff` and the commits after the last `[x]` item. Keep the work that is right and finish it. Do not start again from nothing, and do not discard changes you did not make.
- A pull request: read its state with `gh pr view <url> --json state`, and update its row.

Say in one or two lines where the work stands, then continue with the next item. Do not redo an item that is `[x]` and confirmed.
