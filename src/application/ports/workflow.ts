import type { IssueTracker } from "./issue-tracker.ts";
import type { CommandJournal } from "#/src/domain/direction.ts";
import type {
  WorkstreamState,
  Checkout,
  Checks,
  Plan,
  Review,
  Implementation,
  Recollection,
  PullDiscussion,
} from "#/src/domain/model.ts";
export const DEPENDENCY_WAIT_EVENT = "dependency-wait";
export const DEPENDENCY_CLEARED_EVENT = "dependency-cleared";
export const CLAIMS_RELEASED_EVENT = "claims-released";
export const REBUILD_ON_NEW_BASE_EVENT = "rebuild-on-new-base";
export type DependencyGate = "build" | "review";
export type DependencyEdge = { blocker: string; paths: string[] };
export type StoredDependency = DependencyEdge & {
  gate: DependencyGate;
  since: number;
};
/** A ticket that holds, or may hold, paths on the same repository and base. */
export type Peer = {
  key: string;
  pr: number | null;
  queuePriority: number | undefined;
  firstEventId: number | undefined;
  /** Paths the peer's current plan expects to touch. */
  expectedPaths: string[];
  claimedPaths: string[];
  changedPaths: string[];
};
export interface Journal extends CommandJournal {
  startRun(ticket: string, stage: string, provider: string, manifest?: unknown): number;
  endRun(id: number, outcome: string, output?: unknown): void;
  runs(ticket: string): unknown[];
  peers(repo: string, base: string, except: string): Peer[];
  firstEventId(ticket: string): number | undefined;
  replaceDependencies(waiter: string, gate: DependencyGate, edges: DependencyEdge[]): void;
  dependencies(ticket: string): StoredDependency[];
  hasDependencies(waiter: string): boolean;
  recordOutcome(ticket: string, kind: "lesson" | "correction", data: unknown): void;
  latestLesson(
    ticket: string,
  ): { id: number; observation?: string; correction?: string; status?: string } | null;
  recordChangedPaths(ticket: string, paths: string[]): void;
  conversation(ticket: string, limit?: number): unknown[];
  rememberTurn(ticket: string, question: string, answer: string): void;
  jobs(): WorkstreamState[];
  job(key: string): WorkstreamState | null;
  save(job: WorkstreamState, event: string, detail?: unknown): void;
  events(
    key: string,
    limit?: number,
  ): Array<{ id: number; kind: string; at: string; body: string }>;
  memoryEvents(
    repo: string,
    limit?: number,
  ): Array<{ id: number; key: string; kind: string; at: string; body: string }>;
}
export interface PullRequests {
  login: string;
  pr(
    job: WorkstreamState,
  ): Promise<(PullDiscussion & { state: "OPEN" }) | { state: "CLOSED" | "MERGED" }>;
  failedChecks(job: WorkstreamState, head: string): Promise<Array<{ name: string }>>;
  open(job: WorkstreamState, title: string, body: string): Promise<number>;
  ready(job: WorkstreamState, reviewers: string[]): Promise<void>;
  reply(job: WorkstreamState, channel: string, body: string): Promise<unknown>;
}
export type Stages = {
  plan: Plan;
  implement: Implementation;
  review: Review;
  write: { text: string };
  ask: { answer: string; sources: string[] };
};
export interface CodingProvider {
  check(): Promise<void>;
  invoke(input: {
    stage: keyof Stages;
    cwd: string;
    tmp: string;
    prompt: string;
    systemPrompt?: string;
    skillsRoot?: string;
    schema: object;
    images?: string[];
    attachmentDir?: string;
    allowedCommands?: string[];
  }): Promise<unknown>;
}
export interface Workspace {
  withProject<T>(project: string, fn: () => T, key?: string): T;
  withReadDirectory<T>(fn: (dir: string) => Promise<T>): Promise<T>;
  validate(): Promise<void>;
  agent<S extends keyof Stages>(
    stage: S,
    dir: string,
    data: Record<string, unknown>,
  ): Promise<Stages[S]>;
  prose(kind: string, dir: string, evidence: unknown, known?: string[]): Promise<string>;
  remote(job: Pick<WorkstreamState, "repo">, ref: string): Promise<string | null>;
  checkout(job: WorkstreamState, candidate?: string): Promise<Checkout>;
  release(work: Checkout): Promise<void>;
  planFile(job: WorkstreamState, plan: Plan, authority: string): Promise<string>;
  completePlan(file: string): Promise<void>;
  merge(work: Checkout): Promise<void>;
  commit(job: WorkstreamState, work: Checkout, title: string): Promise<string>;
  checks(job: WorkstreamState, work: Checkout, head: string): Promise<Checks>;
  changedPaths(work: Checkout, sha: string): Promise<string[]>;
  push(job: WorkstreamState, work: Checkout, head: string): Promise<void>;
}
export interface Memory {
  sync(journal: Journal): Promise<void>;
  recall(repo: string, query: string): Promise<Recollection>;
}
export interface WorkflowPorts {
  journal: Journal;
  tracker: IssueTracker;
  workspace: Workspace;
  pullRequests: PullRequests;
  memory: Memory;
}
