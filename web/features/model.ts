import { z } from "zod";

export const pollIntervalMs = 1000;
export const title = (s: string): string =>
  s.replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase());
export const clock = (s: string | number | null | undefined) =>
  s ? new Date(s).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "Not available";
export const elapsed = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};
export const job = z.object({
  key: z.string(),
  summary: z.string(),
  repo: z.string(),
  stage: z.string(),
  trackerStatus: z.string().nullable().optional(),
  trackerEligible: z.boolean().optional(),
  inQueue: z.boolean().optional(),
  inBacklog: z.boolean().optional(),
  checkpoint: z.string().nullable().optional(),
  assignedToMe: z.boolean().optional(),
  queuePriority: z.number().nullable().optional(),
  queueState: z.enum(["backlog", "todo"]).optional(),
  paused: z.boolean().optional(),
  stopped: z.boolean().optional(),
  issueUrl: z.url({ protocol: /^https$/ }).nullish(),
  pr: z.object({ number: z.number(), url: z.url({ protocol: /^https$/ }) }).nullable(),
});
export type WorkItem = z.infer<typeof job>;
export const notification = z.object({
  id: z.number(),
  key: z.string(),
  kind: z.string(),
  at: z.string(),
  message: z.string().nullable().optional(),
  details: z.record(z.string(), z.unknown()).nullable().optional(),
});
export type Notification = z.infer<typeof notification>;

export const overview = z.object({
  tenant: z.string(),
  tracker: z.string(),
  activeStatus: z.string(),
  capacity: z.number(),
  checkCapacity: z.number(),
  globalMode: z.enum(["running", "paused", "stopped"]),
  preferences: z.object({
    contentWidth: z.enum(["centered", "full"]),
  }),
  daemon: z.object({
    status: z.string(),
    error: z.string().nullish(),
    lastPoll: z.number().nullish(),
    active: z.array(z.string()),
    queued: z.array(z.string()),
    checks: z.object({ active: z.number(), waiting: z.number(), capacity: z.number() }).optional(),
  }),
  notifications: z.array(notification),
  jobs: z.array(job),
});
export type Overview = z.infer<typeof overview>;
const operatorState = z.object({
  paused: z.boolean(),
  stopped: z.boolean(),
  revision: z.number(),
  retryRevision: z.number(),
  notes: z.array(
    z.object({ id: z.number(), kind: z.enum(["context", "request"]), body: z.string() }),
  ),
});
const queuedMessage = z.object({
  id: z.number(),
  at: z.string(),
  kind: z.string(),
  text: z.string(),
  status: z.string(),
  reply: z.string().nullable(),
  files: z.array(z.object({ name: z.string(), type: z.string(), size: z.number() })),
});
export const detail = job.extend({
  messages: z.array(queuedMessage),
  pendingTicketComment: z
    .object({ id: z.string(), action: z.string(), details: z.string(), fingerprint: z.string() })
    .nullable(),
  pendingTrackerUpdates: z.array(
    z.object({
      id: z.string(),
      event: z.enum(["workStarted", "needsInput", "readyForReview"]),
      status: z.string(),
      source: z.string(),
    }),
  ),
  blockedReason: z.string().nullable(),
  runBudgets: z.object({
    stageSeconds: z.record(z.string(), z.number()).optional(),
    totalSeconds: z.number(),
    extraSeconds: z.number(),
  }),
  conversation: z.array(
    z.object({ id: z.number(), at: z.string(), question: z.string(), answer: z.string() }),
  ),
  agentRuns: z.array(
    z.object({
      id: z.number(),
      stage: z.string(),
      provider: z.string(),
      started: z.number(),
      ended: z.number().nullable(),
      outcome: z.string().nullable(),
      budgetMs: z.number().nullable(),
      output: z.unknown().nullable(),
      stream: z.string(),
      streamUpdated: z.number().nullable(),
      skillTrace: z.object({ skills: z.array(z.string()), guides: z.array(z.string()) }),
    }),
  ),
  control: operatorState,
  checkpoint: z.string().nullable(),
  provider: z.string(),
  branch: z.string(),
  worktree: z.string().nullable(),
  questions: z.array(z.string()),
  approval: z.string().nullish(),
  dashboardReview: z
    .object({
      action: z.enum(["approve", "request-changes", "reject"]),
      comment: z.string().optional(),
    })
    .nullable(),
  planMarkdown: z.string().nullable(),
  events: z.array(
    z.object({
      at: z.string(),
      kind: z.string(),
      id: z.number(),
      detail: z.string().nullish(),
      command: z.string().nullish(),
      exitCode: z.number().nullable().nullish(),
      stdout: z.string().nullable().nullish(),
      stderr: z.string().nullable().nullish(),
      cwd: z.string().nullable().nullish(),
    }),
  ),
});
export type TicketDetail = z.infer<typeof detail>;
export const attention = (j: WorkItem): boolean =>
  ["waiting", "retrying", "blocked", "paused", "operator-paused", "stopped"].includes(j.stage);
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
