# Quality gate

Run this gate on an implementation plan after you write it and before you ask the user to approve it. Load the delegation skill first. The gate has three phases. Each phase is one read-only agent.

| Phase | Agent | Brief | Blocks on |
|---|---|---|---|
| 1. Fact check | `ae:fact-checker` | The whole plan. Ask it to check paths, signatures, callers, test support, step order, and that every increment sits in exactly one Segment and no Segment depends on a later one. | FAIL |
| 2. Challenge | `ae:critic`, focus `plan` | The whole plan and the Phase 1 report. | FAIL |
| 3. Test review | `ae:test-reviewer` | The plan's Verification section and each increment's acceptance checks, with the Phase 1 report. | FAIL |

Run Phase 1 first. Start Phases 2 and 3 in the same turn after it returns.

## Rules

1. Send each phase the complete current plan, never a diff or a summary of the last round.
2. PASS or WARN ends the phase. Do not run an extra round to be safe.
3. FAIL: change the plan to close each blocking finding, then run the same phase again.
4. No reply, an empty reply or a verdict of INCONCLUSIVE means the phase did not run. It blocks like FAIL. Start the agent once more, then do the check yourself and say so.
5. A verdict covers only the plan text the phase received. After a change to steps, files, Segments or tests, run again every phase the change could affect. When unsure, run all three.
6. When subagents are not available, do the three checks yourself one at a time, and say so in the plan.

## Rounds and STUCK

A phase runs at most 5 rounds. A round is one dispatch of that phase.

A blocking finding is one marked blocking, or a failed check from the fact-checker. Compare two rounds by a key per blocking finding: its title in lowercase without punctuation, plus its anchor (`file:line`, or the increment name when no file applies). If a change only moved a line, compare the file and the title.

From round 2, a round made no progress when either holds:
- It has as many blocking findings as the round before, or more.
- Its findings are a subset of the round before and still hold the first blocking finding of that round.

Two no-progress rounds in a row end the phase as STUCK. STUCK blocks like FAIL. A FAIL in round 5 also stops the phase.

On STUCK or a FAIL in the last round, stop. Keep `Status: draft`. Report each remaining blocking finding with its anchor, the rounds used, and one line per change you tried. Do not ask for approval. The user decides what to do next.

## Record

Write the result in the plan's `Quality gate` section before you ask for approval: one line per phase with the verdict, the round, and each WARN item. Show WARN items to the user when you ask for approval. A WARN does not block.
