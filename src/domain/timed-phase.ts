import { match } from "ts-pattern";
import type { WorkstreamState } from "./model.ts";

export const TIMED_PHASES = [
  "queued",
  "plan",
  "approval",
  "waiting",
  "build",
  "repair",
  "checks",
  "review",
  "publish",
  "pr",
  "closed",
] as const;
export type TimedPhase = (typeof TIMED_PHASES)[number];

/** The phase a ticket's time counts towards. Time while a ticket is paused stays in its phase. */
export function timedPhase(state: WorkstreamState): TimedPhase {
  if (state.terminal) return "closed";
  if (!state.op) {
    // An unanswered question ends the operation, and the ticket then waits for a person.
    if (Object.keys(state.waiting ?? {}).length) return "approval";
    return state.pr ? "pr" : "queued";
  }
  if (state.waitingOn?.length) return "waiting";
  const { phase, attempt } = state.op;
  return match(phase)
    .returnType<TimedPhase>()
    .with("plan", "approval", "checks", "review", "publish", (same) => same)
    .with("build", () => (attempt > 0 ? "repair" : "build"))
    .with("receipt", "message", () => "publish")
    .exhaustive();
}
