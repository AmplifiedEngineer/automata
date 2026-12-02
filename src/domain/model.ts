import type { Phase } from "./workflow-state.ts";
export type ProviderName = "codex" | "claude";
export interface Project {
  jiraWorkflow?: { trigger: string; working: string; input: string; review: string };
  repo: string;
  base: string;
  checks: string[][];
  image: string;
  reviewers: string[];
  watchCI: boolean;
  planAuthority: "standing" | "exact";
  agentProvider?: ProviderName;
  issueRepo?: string;
  issueResponders?: string[];
  jiraResponders?: string[];
}
export interface Policy {
  projects: Record<string, Project>;
  agentProvider: ProviderName;
  status: string;
  operatorGithubLogin?: string;
  repairAttempts: number;
  maxParallelWorkstreams: number;
  maxConcurrentChecks: number;
  stageBudgetSeconds: Partial<Record<"plan" | "implement" | "review" | "write" | "ask", number>>;
  runBudgetSeconds: number;
  repeatedFailureLimit: number;
  trackerUpdateGates: {
    workStarted: "manual" | "automatic";
    needsInput: "manual" | "automatic";
    readyForReview: "manual" | "automatic";
  };
}
export interface Checkout {
  dir: string;
  base: string;
  head: string;
  cache?: string;
  localBranch?: string;
}
export interface Checks {
  sha: string;
  commands: string[][];
  output: string;
  evidence?: Array<{ criterionId: string; command: string[]; result: "passed" | "failed" }>;
}
export interface Plan {
  objective?: string;
  scope?: string[];
  requirements?: string[];
  decisions?: Array<{ decision: string; rationale: string; evidence: string }>;
  components?: Array<{ component: string; change: string; contractImpact: string }>;
  interfaceChanges?: string[];
  acceptanceCriteria?: Array<{
    id: string;
    criterion: string;
    checkIds: string[];
    manual?: string;
  }>;
  implementationSteps?: string[];
  verificationPlan?: string[];
  dependencies?: string[];
  documentationUpdates?: string[];
  questions?: Array<{ question: string; options: string[]; recommendation: string }>;
  decision: "build" | "question" | "answer";
  report: string;
  risks?: string[];
  sources?: string[];
  optimisations: string[];
  lesson: string;
}
export interface Implementation {
  decision: "changed" | "question";
  report: string;
  title: string;
  lesson: string;
}
export interface Review {
  verdict: "pass" | "repair" | "inconclusive";
  report: string;
}
export interface Recollection {
  text: string;
  degraded: string[];
}
export interface Operation {
  phase: Phase;
  target: string;
  version: string;
  prior: string | null;
  attempt: number;
  repeatedFailures?: Record<string, number>;
  priorQuestion?: string;
  directionRevision?: number;
  w?: Checkout;
  memory?: Recollection;
  plan?: Plan;
  runStartedAt?: number;
  runBudgetExtensionSeconds?: number;
  loopKey?: string;
  feedback?: string;
  approval?: string;
  approvalBaseline?: string[];
  dashboardReview?: { action: "approve" | "request-changes" | "reject"; comment?: string };
  legacyApproval?: string;
  started?: boolean;
  startedAt?: number;
  elapsedMs?: number;
  planFile?: string;
  sha?: string;
  result?: Implementation;
  checks?: Checks;
  review?: Review;
  failure?: string;
  prText?: { title: string; body: string };
  kind?: string;
  body?: string;
  lesson?: string;
  runId?: number;
}
export interface Delivery {
  channel: string;
  body?: string;
  prior?: string[];
  commentId?: string;
  attemptedAt?: number;
  sent?: boolean;
}
export interface PendingExternalAction {
  id: string;
  action: string;
  details: string;
  fingerprint: string;
}
export interface WorkstreamState {
  key: string;
  project: string;
  repo: string;
  base: string;
  branch: string;
  workingPaths?: string[];
  changedPaths?: string[];
  summary?: string;
  assignedToMe?: boolean;
  trackedBy?: string;
  queuePriority?: number;
  queueState?: "backlog" | "todo";
  trackerStatus?: string;
  pendingTrackerUpdates?: Array<{
    id: string;
    event: "workStarted" | "needsInput" | "readyForReview";
    status: string;
    source: string;
  }>;
  claimPending?: boolean;
  claimed?: boolean;
  handedOff?: boolean;
  completed?: boolean;
  runBudgetExtensionSeconds?: number;
  url?: string;
  issueChannel?: string;
  seen: Record<string, string>;
  pr: number | null;
  op: Operation | null;
  planNumber?: number;
  directionThrough?: number;
  waiting?: Record<string, string>;
  deliveries?: Record<string, Delivery>;
  pendingTicketComment?: PendingExternalAction;
  approvedTicketComment?: string;
  rejectedTicketComment?: string;
  ciRuns?: Record<string, number>;
  terminal?: string;
  paused?: boolean;
  errors?: number;
  retryAfter?: number;
  cleanup?: Checkout;
  mergedObserved?: boolean;
  blocked?: boolean;
  blockedReason?: string;
  retryThrough?: number;
}
export interface Comment {
  id: string;
  body: string;
  actor?: string | null;
  association?: string;
  type?: string;
  own?: boolean;
}
export interface IssueDiscussion {
  summary: string;
  description: string;
  reporter?: string | null;
  comments: Comment[];
}
export interface ReviewThread {
  id: string;
  path?: string;
  line?: number | null;
  outdated?: boolean;
  hunk?: string;
  comments: Comment[];
}
export interface PullDiscussion {
  state: string;
  url: string;
  headRefOid: string;
  mergeable: string;
  general: Comment[];
  threads: ReviewThread[];
}
export interface DiscussionData {
  comments: Comment[];
  summary?: string;
  description?: string;
  path?: string;
  line?: number | null;
  outdated?: boolean;
  hunk?: string;
  head?: string;
  base?: string;
  failed?: Array<{ name: string }>;
}
