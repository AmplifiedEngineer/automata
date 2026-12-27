import type { WorkItem } from "./schemas";

export const title = (s: string): string =>
  s.replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase());
export const clock = (s: string | number | null | undefined) =>
  s ? new Date(s).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "Not available";
export const elapsed = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};
export const attention = (j: WorkItem): boolean =>
  [
    "waiting",
    "dependency-wait",
    "retrying",
    "blocked",
    "paused",
    "operator-paused",
    "stopped",
  ].includes(j.stage);
export const done = (j: WorkItem): boolean => ["done", "closed"].includes(j.stage);
function hasPullRequest(job: WorkItem): boolean {
  return Boolean(job.pr);
}
function isUnfinished(job: WorkItem): boolean {
  return !done(job);
}
type Predicate<T> = (value: T) => boolean;
function allOf<T>(...predicates: Predicate<T>[]): Predicate<T> {
  return function matchesAll(value: T) {
    return predicates.every((predicate) => predicate(value));
  };
}
export const isReadyForReview = allOf(hasPullRequest, isUnfinished);
export const filterNames = ["All", "Active", "Attention", "Ready for review"] as const;
export type WorkstreamFilter = (typeof filterNames)[number];
export function progressIndex(j: WorkItem): number {
  const phase = j.checkpoint ?? (j.stage === "review" ? "receipt" : j.stage);
  const phaseIndex: Record<string, number> = {
    running: 0,
    plan: 0,
    approval: 0,
    build: 1,
    checks: 2,
    review: 2,
    publish: 3,
    receipt: 3,
    closed: 4,
  };
  return phaseIndex[phase] ?? -1;
}
