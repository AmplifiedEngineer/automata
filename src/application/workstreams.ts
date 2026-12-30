import type {
  Journal,
  PullRequests,
  Workspace,
  Memory,
  WorkflowPorts,
  DependencyEdge,
  DependencyGate,
  Peer,
} from "./ports/workflow.ts";
import {
  CLAIMS_RELEASED_EVENT,
  DEPENDENCY_CLEARED_EVENT,
  DEPENDENCY_WAIT_EVENT,
  REBUILD_ON_NEW_BASE_EVENT,
} from "./ports/workflow.ts";
import type { IssueTracker, TrackerIssue } from "./ports/issue-tracker.ts";
import type {
  Policy,
  WorkstreamState,
  Operation,
  Comment,
  PullDiscussion,
} from "#/src/domain/model.ts";
import type { Phase } from "#/src/domain/workflow-state.ts";
import type { DiscoveredIssue } from "./ports/issue-tracker.ts";
import { blockersFor, type Blocker, type DependencyTicket } from "#/src/domain/dependency.ts";
import { transition } from "#/src/domain/workflow-state.ts";
import { Workstream } from "#/src/domain/workstream.ts";
import { checkProse } from "#/src/domain/public-text.ts";
import { digest, limited } from "#/src/domain/identity.ts";
import { inputs, event } from "#/src/domain/discussion.ts";
import { needsOperatorAction, retryAfterMs, retryDelayMs } from "#/src/domain/retry-policy.ts";
import { match } from "ts-pattern";
import { z } from "zod";

const approvalLine = /^approve plan (?:[a-f0-9]{16}|[1-9]\d*)$/i;
const commentReceipt = z.looseObject({
  id: z.union([z.string(), z.number()]).optional(),
  addPullRequestReviewThreadReply: z
    .looseObject({
      comment: z.looseObject({ id: z.union([z.string(), z.number()]).optional() }).optional(),
    })
    .optional(),
});
const isIssue = (target: string) => target === "issue" || target === "jira"; // Existing Jira journals use the earlier channel.
const receiptChannel = (target: string) => (["ci", "conflict"].includes(target) ? "pr" : target);
// Bookkeeping events the agent has no use for.
const NON_AGENT_EVENTS = [
  DEPENDENCY_WAIT_EVENT,
  DEPENDENCY_CLEARED_EVENT,
  CLAIMS_RELEASED_EVENT,
  REBUILD_ON_NEW_BASE_EVENT,
];
const NO_EDGES: DependencyEdge[] = [];
type GateOutcome = "proceed" | "refreshed" | "blocked";
const uniquePaths = (...lists: Array<readonly string[]>) => [...new Set(lists.flat())];
const asDependencyTicket = (peer: Peer): DependencyTicket => ({
  key: peer.key,
  queuePriority: peer.queuePriority,
  firstEventId: peer.firstEventId,
  expectedPaths: uniquePaths(peer.expectedPaths, peer.claimedPaths),
  changedPaths: peer.changedPaths,
});
const heldTargets = (j: WorkstreamState): string[] => Object.keys(j.waiting ?? {});
const waitingForInput = (j: WorkstreamState) => heldTargets(j).length > 0;
type WorkflowEvent = ReturnType<typeof event>;
type Snapshot = {
  paused: boolean;
  closed: "CLOSED" | "MERGED" | null;
  i: TrackerIssue | null;
  pr: PullDiscussion | null;
  events: WorkflowEvent[];
};
function required<T>(value: T | null | undefined, label: string): T {
  if (value == null) throw Error(`Workflow invariant failed: ${label} is missing`);
  return value;
}
const isInPhase = (operation: Operation, phase: Phase): boolean => operation.phase === phase;
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
const hasUnseenEvent = (j: WorkstreamState, events: WorkflowEvent[], targets?: string[]) =>
  events.some(
    (candidate) =>
      (!targets || targets.includes(candidate.target)) &&
      j.seen[candidate.target] !== candidate.version &&
      (isIssue(candidate.target) ||
        candidate.target === "conflict" ||
        candidate.target === "ci" ||
        candidate.data.comments.length > 0),
  );

type WorkIssue = Omit<TrackerIssue, "comments"> & { comments: Comment[] };
function commentsFor(target: string, issue: WorkIssue, pr: PullDiscussion | null) {
  if (isIssue(target)) return issue.comments;
  if (target.startsWith("thread:"))
    return pr?.threads.find((t) => "thread:" + t.id === target)?.comments;
  return pr?.general;
}
export class Engine {
  c: Policy;
  journal: Journal;
  tracker: IssueTracker;
  pullRequests: PullRequests;
  workspace: Workspace;
  memory: Memory;
  me: string;
  stopping: boolean;
  queue: Map<string, WorkstreamState>;
  active: Map<string, Promise<void>>;
  discoveryError?: string;
  flushingMemory?: Promise<void>;
  constructor(
    c: Policy,
    { journal, tracker, pullRequests, workspace, memory }: WorkflowPorts,
    me: string,
  ) {
    this.c = c;
    this.journal = journal;
    this.tracker = tracker;
    this.pullRequests = pullRequests;
    this.workspace = workspace;
    this.memory = memory;
    this.me = me;
    this.stopping = false;
    this.queue = new Map();
    this.active = new Map();
  }
  interrupted(j: WorkstreamState, allowNewDirection = false) {
    const control = this.journal.control(j.key);
    return (
      this.journal.workMode() !== "running" ||
      control.paused ||
      control.stopped ||
      (!allowNewDirection && control.revision > (j.op?.directionRevision ?? 0))
    );
  }
  save(j: WorkstreamState, k: string, d?: unknown) {
    this.journal.save(j, k, d);
  }
  ticketCommentRejected(j: WorkstreamState, body: string) {
    return j.rejectedTicketComment === digest([j.key, body]);
  }
  ticketCommentApproved(j: WorkstreamState, body: string) {
    const fingerprint = digest([j.key, body]);
    if (j.rejectedTicketComment === fingerprint) return false;
    const pending = j.pendingTicketComment;
    if (pending?.fingerprint === fingerprint) {
      if (j.approvedTicketComment !== pending.id) return false;
      delete j.pendingTicketComment;
      delete j.approvedTicketComment;
      this.save(j, "ticket-comment-approved", { id: pending.id });
      return true;
    }
    j.pendingTicketComment = {
      id: crypto.randomUUID(),
      action: "Post comment to ticket",
      details: body,
      fingerprint,
    };
    delete j.approvedTicketComment;
    this.save(j, "ticket-comment-awaiting-approval", { id: j.pendingTicketComment.id });
    return false;
  }
  async snapshot(j: WorkstreamState): Promise<Snapshot> {
    const i = await this.tracker.issue(j.key);
    if (i.url) j.url = i.url;
    const assignedToMe = i.assignee === this.me;
    if (j.assignedToMe !== assignedToMe || j.trackedBy !== this.me) {
      j.assignedToMe = assignedToMe;
      j.trackedBy = this.me;
      this.journal.save(j, "assignment-checked", { assignedToMe });
    }
    const allowed = assignedToMe && i.project === j.project;
    if (!allowed) return { paused: true, closed: null, i: null, pr: null, events: [] };
    const found = j.pr ? await this.pullRequests.pr(j) : null;
    const pr = found?.state === "OPEN" ? found : null;
    if (found?.state === "MERGED" && !j.mergedObserved) {
      j.mergedObserved = true;
      this.journal.recordOutcome(j.key, "lesson", {
        observation: "Change merged by a human reviewer",
        status: "merged",
        source: "pull-request",
        pr: j.pr,
        at: Date.now(),
      });
    }
    if (found && found.state !== "OPEN")
      return { paused: false, closed: found.state, i: null, pr: null, events: [] };
    if (i.summary && j.summary !== i.summary) {
      j.summary = i.summary;
      this.save(j, "summary-updated");
    }
    // Reconcile an ambiguous provider response before deciding which comments are human input.
    for (const delivery of Object.values(j.deliveries ?? {})) {
      const messages = commentsFor(delivery.channel, i, pr) ?? [];
      const actor = isIssue(delivery.channel) ? this.me : this.pullRequests.login;
      const match = messages.find(
        (c) =>
          c.actor === actor &&
          (delivery.commentId
            ? String(c.id) === delivery.commentId
            : delivery.attemptedAt &&
              c.body.trim() === delivery.body &&
              !(delivery.prior ?? []).includes(String(c.id))),
      );
      if (match) {
        if ("own" in match) match.own = true;
        if (!delivery.commentId) {
          delivery.commentId = String(match.id);
          delivery.sent = true;
          delete delivery.body;
          delete delivery.prior;
          this.save(j, "comment-reconciled", {
            channel: delivery.channel,
            commentId: delivery.commentId,
          });
        }
      }
    }
    const p = required(this.c.projects[j.project], `project ${j.project}`);
    const events = inputs(j, i, pr, this.me, this.pullRequests.login, {
      ...p,
      reviewers: [...(p.reviewers ?? []), this.c.operatorGithubLogin].filter(
        (reviewer): reviewer is string => Boolean(reviewer),
      ),
    });
    for (const e of events) {
      const data = {
        ...e.data,
      };
      data.comments = data.comments.filter((c) => !approvalLine.test(c.body.trim()));
      e.data = data;
      e.version = digest(e.target.startsWith("thread:") ? data.comments : data);
    }
    if (pr?.mergeable === "CONFLICTING") {
      const base = await this.workspace.remote(j, j.base);
      const general = events.find((e) => e.target === "pr");
      events.unshift(
        event(
          "conflict",
          {
            head: pr.headRefOid,
            ...(base ? { base } : {}),
            comments: general?.data.comments ?? [],
          },
          pr.general,
        ),
      );
    }
    if (pr && p.watchCI) {
      const failed = await this.pullRequests.failedChecks(j, pr.headRefOid);
      if (failed.length)
        events.push(
          event(
            "ci",
            {
              head: pr.headRefOid,
              failed,
              comments: events.find((e) => e.target === "pr")?.data.comments ?? [],
            },
            pr.general,
          ),
        );
    }
    if (
      pr &&
      !events.some((e) => e.target === "pr") &&
      (j.op?.target === "pr" || this.journal.control(j.key).revision > (j.directionThrough ?? 0))
    ) {
      events.push(event("pr", { comments: [] }, pr.general));
    }
    return {
      paused: false,
      closed: null,
      i,
      pr,
      events,
    };
  }
  async updateTrackerStatus(
    j: WorkstreamState,
    event: "workStarted" | "needsInput" | "readyForReview",
    status: string,
    source: string,
  ) {
    if (!this.tracker.transition) return;
    const pending = j.pendingTrackerUpdates ?? [];
    if (pending.some((update) => update.event === event && update.status === status)) return;
    const gate = this.c.trackerUpdateGates[event];
    if (gate === "manual") {
      j.pendingTrackerUpdates = [...pending, { id: crypto.randomUUID(), event, status, source }];
      this.save(j, "tracker-update-awaiting-approval", { event, status });
      return;
    }
    await this.tracker.transition(j.key, status, { assignee: this.me, source });
    j.trackerStatus = status;
    this.save(j, "tracker-status-updated", { event, status });
  }
  async note(j: WorkstreamState, target: string, text: string, id: string, ss: Snapshot) {
    const issue = required(ss.i, "snapshot issue");
    const msgs = commentsFor(target, issue, ss.pr);
    if (!msgs) return;
    const actor = isIssue(target) ? this.me : this.pullRequests.login;
    // Recognise an already-posted receipt from an older installation.
    if (msgs.some((c) => c.actor === actor && c.body.includes("[ae-harness " + id + "]"))) return;
    j.deliveries ??= {};
    let delivery = j.deliveries[id];
    if (delivery?.sent || delivery?.rejected) return;
    if (!delivery) {
      const op = required(j.op, "operation");
      const kind = op.phase === "approval" ? "planApproval" : isIssue(target) ? "ticket" : "reply";
      let body = await this.workspace.prose(
        kind,
        required(op.w, "operation checkout").dir,
        {
          draft: text,
          feedback: op.feedback,
          phase: op.phase,
          ticket: j.key,
          verifiedChecks: op.checks?.commands,
          pr: ss.pr?.url,
        },
        [op.sha, op.w?.head, op.w?.base].filter((value): value is string => value !== undefined),
      );
      if (kind === "planApproval")
        body += "\n\nTo approve this plan, reply with “approve plan " + op.approval + "”.";
      if (isIssue(target) && op.phase === "receipt" && ss.pr && !body.includes(ss.pr.url))
        body += "\n\n" + ss.pr.url;
      body = checkProse(
        body,
        kind,
        [op.sha, op.w?.head, op.w?.base].filter((value): value is string => value !== undefined),
      );
      const current = await this.snapshot(j);
      if (
        current.paused ||
        current.closed ||
        (op.phase !== "receipt" &&
          (current.events ?? []).find((e) => e.target === target)?.version !== op.version)
      ) {
        throw Error("Ticket or discussion changed while preparing a reply");
      }
      const beforeSend = commentsFor(target, required(current.i, "snapshot issue"), current.pr);
      if (!beforeSend) return;
      delivery = j.deliveries[id] = {
        channel: receiptChannel(target),
        body,
        prior: beforeSend
          .filter((c) => c.actor === actor && c.body.trim() === body)
          .map((c) => String(c.id)),
      };
      this.save(j, "comment-prepared", {
        channel: delivery.channel,
      });
    }
    // Allow eventually consistent comment reads to catch up after a lost acknowledgement.
    if (delivery.attemptedAt && Date.now() - delivery.attemptedAt < 60000)
      throw Error("Waiting for comment acknowledgement");
    if (this.interrupted(j, j.op?.phase === "receipt")) return false;
    const deliveryBody = required(delivery.body, "comment body");
    if (
      isIssue(target) &&
      j.op?.phase === "receipt" &&
      this.ticketCommentRejected(j, deliveryBody)
    ) {
      // Only the receipt is optional. Questions and plan approvals need their comment to reach the ticket.
      delivery.rejected = true;
      delete delivery.body;
      delete delivery.prior;
      this.save(j, "ticket-comment-rejected", { channel: delivery.channel });
      return;
    }
    if (isIssue(target) && !this.ticketCommentApproved(j, deliveryBody)) return false;
    delivery.attemptedAt = Date.now();
    this.save(j, "comment-sending", {
      channel: delivery.channel,
    });
    const receipt = commentReceipt.parse(
      isIssue(target)
        ? await this.tracker.post(j.key, deliveryBody)
        : await this.pullRequests.reply(j, target, deliveryBody),
    );
    const commentId = receipt?.id ?? receipt?.addPullRequestReviewThreadReply?.comment?.id;
    if (commentId != null) {
      delivery.commentId = String(commentId);
      delete delivery.prior;
      delete delivery.body;
    }
    delivery.sent = true;
    this.save(j, "comment-sent", {
      channel: delivery.channel,
      commentId: delivery.commentId,
    });
  }
  async finish(j: WorkstreamState, kind: string, detail: Record<string, unknown> = {}) {
    // Retain the worktree descriptor across an interrupted cleanup.
    j.cleanup = j.op?.w ?? j.cleanup;
    this.clearWait(j);
    j.op = null;
    this.save(j, kind, detail);
    await this.cleanup(j);
  }
  clearWait(j: WorkstreamState) {
    // Edges are cleared even when waitingOn is unset: a crash between the two
    // writes in gate() leaves stored edges without a waitingOn to clear them.
    this.journal.replaceDependencies(j.key, "build", NO_EDGES);
    if (!j.waitingOn) return;
    delete j.waitingOn;
    this.save(j, DEPENDENCY_CLEARED_EVENT);
  }
  async liveBlockers(candidates: Blocker[]): Promise<Blocker[]> {
    // Only an overlapping blocker's pull request is read, so an unrelated broken
    // one cannot fail the gate. Lookups run one at a time, so a large overlap cannot
    // flood the GitHub API.
    const live: Blocker[] = [];
    for (const candidate of candidates) {
      if (await this.isOpenBlocker(candidate)) live.push(candidate);
    }
    return live;
  }
  private async isOpenBlocker(candidate: Blocker): Promise<boolean> {
    const blocker = this.journal.job(candidate.blocker);
    if (!blocker?.pr) return true;
    return (await this.pullRequests.pr(blocker)).state === "OPEN";
  }
  /**
   * Decides whether the ticket may proceed. A ticket that waited and finds the base moved
   * gets a fresh worktree on the new base, reported as "refreshed" so the caller rebuilds from it.
   */
  async gate(j: WorkstreamState, o: Operation, stage: DependencyGate): Promise<GateOutcome> {
    if (j.pr) return "proceed";
    const expectedPaths = o.plan?.expectedPaths ?? [];
    const changedPaths = j.changedPaths ?? [];
    const self: DependencyTicket = {
      key: j.key,
      queuePriority: j.queuePriority,
      firstEventId: this.journal.firstEventId(j.key),
      expectedPaths,
      changedPaths,
    };
    const peers = this.journal.peers(j.repo, j.base, j.key).map(asDependencyTicket);
    const blockers = await this.liveBlockers(
      blockersFor(self, peers, this.journal.control(j.key).released),
    );
    if (!blockers.length) {
      j.claimedPaths = uniquePaths(expectedPaths, changedPaths);
      const stale = j.waitingOn ? o.w : undefined;
      if (!stale || (await this.workspace.remote(j, j.base)) === stale.base) {
        this.clearWait(j);
        return "proceed";
      }
      // The checkout comes first so a failure leaves the wait in place and the refresh is retried.
      const fresh = await this.workspace.checkout(j);
      j.cleanup = stale;
      o.w = fresh;
      // The candidate was built on the old base, so it is dropped in the same save that stores the new checkout.
      if (stage === "review") {
        o.sha = undefined;
        o.checks = undefined;
        o.review = undefined;
        transition(o, "build");
      }
      this.clearWait(j);
      await this.cleanup(j);
      return "refreshed";
    }
    const waitingOn = blockers.map((b) => b.blocker).sort();
    const edges = blockers.map(({ blocker, sharedPaths }) => ({ blocker, paths: sharedPaths }));
    if (!this.storedEdgesMatch(j.key, stage, edges))
      this.journal.replaceDependencies(j.key, stage, edges);
    if (waitingOn.join() !== (j.waitingOn ?? []).join()) {
      j.waitingOn = waitingOn;
      this.save(j, DEPENDENCY_WAIT_EVENT, { stage, blockers });
    }
    return "blocked";
  }
  storedEdgesMatch(waiter: string, gate: DependencyGate, edges: DependencyEdge[]) {
    const stored = this.journal.dependencies(waiter);
    return (
      stored.length === edges.length &&
      edges.every((edge) =>
        stored.some(
          (row) =>
            row.blocker === edge.blocker &&
            row.gate === gate &&
            row.paths.join("\0") === edge.paths.join("\0"),
        ),
      )
    );
  }
  priorWork(j: WorkstreamState) {
    return this.journal.events(j.key, 16).filter((entry) => !NON_AGENT_EVENTS.includes(entry.kind));
  }
  worktreeContext(j: WorkstreamState, o: Operation) {
    return {
      base: o.w?.base,
      head: o.w?.head,
      priorWork: this.priorWork(j),
      dependencies: this.journal.dependencies(j.key),
    };
  }
  releaseStopped(j: WorkstreamState) {
    if (j.waitingOn) {
      delete j.claimedPaths;
      this.clearWait(j);
      return;
    }
    // A crash in gate() can leave stored edges without waitingOn, so the rows are checked too.
    if (this.journal.hasDependencies(j.key))
      this.journal.replaceDependencies(j.key, "build", NO_EDGES);
    if (!j.claimedPaths) return;
    delete j.claimedPaths;
    this.save(j, CLAIMS_RELEASED_EVENT);
  }
  async cleanup(j: WorkstreamState) {
    if (!j.cleanup) return;
    await this.workspace.release(j.cleanup);
    delete j.cleanup;
    this.save(j, "worktree-released");
  }
  setMessage(j: WorkstreamState, o: Operation, body: string, kind: string, lesson = "") {
    transition(o, "message");
    Object.assign(o, {
      body,
      kind,
      lesson,
    });
    this.save(j, "message-prepared", {
      kind,
      target: o.target,
    });
  }
  repair(j: WorkstreamState, o: Operation, error: unknown) {
    o.failure = limited(errorMessage(error));
    o.attempt = (o.attempt ?? 0) + 1;
    const failureKey = digest([o.phase, o.failure.replace(/\d+/g, "#").slice(0, 1200)]);
    o.repeatedFailures ??= {};
    o.repeatedFailures[failureKey] = (o.repeatedFailures[failureKey] ?? 0) + 1;
    const repeated = o.repeatedFailures[failureKey];
    if (o.attempt >= this.c.repairAttempts || repeated >= (this.c.repeatedFailureLimit ?? 2)) {
      this.setMessage(
        j,
        o,
        (repeated >= (this.c.repeatedFailureLimit ?? 2)
          ? "The same failure repeated " + repeated + " times"
          : "I could not verify this change after " + o.attempt + " attempts") +
          ".\n\n" +
          limited(o.failure, 1800) +
          "\n\nWhat should I change before retrying?",
        "question",
      );
    } else if (o.phase !== "build") transition(o, "build");
    this.save(j, "repair", { attempt: o.attempt, failure: o.failure, repeatedFailures: repeated });
  }
  async step(j: WorkstreamState) {
    await this.cleanup(j);
    const control = this.journal.control(j.key);
    if (j.terminal || control.paused || control.stopped || this.journal.workMode() !== "running")
      return;
    const ss = await this.snapshot(j);
    if (ss.paused) {
      if (!j.paused) {
        j.paused = true;
        this.save(j, "paused");
      }
      return;
    }
    if (ss.closed) {
      j.terminal = ss.closed;
      delete j.claimedPaths;
      await this.finish(j, "closed", {
        state: ss.closed,
      });
      return;
    }
    if (j.paused) {
      j.paused = false;
      this.save(j, "resumed");
    }
    const issue = required(ss.i, "active tracker issue");
    let o = j.op;
    if (!o) {
      const e = ss.events.find(
        (v) =>
          j.seen[v.target] !== v.version &&
          (isIssue(v.target) ||
            v.target === "conflict" ||
            v.target === "ci" ||
            v.data.comments.length),
      );
      if (e?.target === "pr" && e.data.comments?.length) {
        const accepted = new Set(
          [
            this.me,
            this.pullRequests.login,
            ...(this.c.projects[j.project].reviewers ?? []),
          ].filter(Boolean),
        );
        const feedback = e.data.comments.filter((c) => accepted.has(c.actor ?? ""));
        if (feedback.length) {
          this.journal.recordOutcome(j.key, "lesson", {
            observation: "Human review feedback after publication",
            feedback: feedback
              .map((c) => c.body)
              .join("\n")
              .slice(0, 3000),
            status: "review-feedback",
            pr: j.pr,
          });
          const latest = this.journal.latestLesson(j.key);
          if (latest)
            this.journal.recordOutcome(j.key, "correction", {
              correction: feedback
                .map((c) => c.body)
                .join("\n")
                .slice(0, 2000),
              corrects: latest.id,
              source: "human-review",
              status: "review-feedback",
              pr: j.pr,
            });
        }
      }
      const pending = control.revision > (j.directionThrough ?? 0);
      const channel = Object.keys(j.waiting ?? {})[0] ?? (j.pr ? "pr" : (j.issueChannel ?? "jira"));
      const followUp =
        pending &&
        (ss.events.find((v) => v.target === channel) ?? ss.events.find((v) => v.target === "pr"));
      const input = e || followUp;
      if (!input) return;
      if (j.completed) {
        j.completed = false;
        this.save(j, "work-reopened", { reason: "New tracker activity" });
      }
      const begun = new Workstream(j).begin(input, control.revision);
      if (begun.isErr()) return;
      o = begun.value;
      o.commandFloor = control.commandRevision;
      this.save(j, "received", {
        target: input.target,
        version: input.version,
        data: input.data,
      });
    }
    const e = ss.events.find((v) => v.target === o.target);
    // A pushed candidate can change mergeability. Finish its receipt from the journal.
    const delivered = Boolean(
      o.phase === "receipt" ||
      (o.phase === "publish" &&
        o.sha &&
        (ss.pr?.headRefOid === o.sha ||
          (!j.pr && (await this.workspace.remote(j, j.branch)) === o.sha))),
    );
    if (
      !delivered &&
      ((o.directionRevision ?? 0) < control.revision ||
        !e ||
        e.version !== o.version ||
        (ss.pr && o.w && ss.pr.headRefOid !== o.w.head))
    ) {
      await this.finish(
        j,
        (o.directionRevision ?? 0) < control.revision ? "direction-changed" : "superseded",
        {
          target: o.target,
        },
      );
      return;
    }
    if (!o.w && o.phase === "plan") {
      o.w = await this.workspace.checkout(j);
      this.save(j, "checkout", {
        head: o.w.head,
        base: o.w.base,
      });
    }
    const context = {
      ticket: {
        key: j.key,
        summary: issue.summary,
        description: issue.description,
      },
      repo: j.repo,
      pr: j.pr,
      request: e,
      operatorDirection: control.notes,
      reviewFeedback: o.feedback,
      directionAlreadyHandledThrough: j.directionThrough ?? 0,
      priorWork: this.priorWork(j),
      memory: o.memory,
      base: o.w?.base,
      head: o.w?.head,
      dependencies: this.journal.dependencies(j.key),
      previousLesson: this.journal.latestLesson(j.key),
    };
    if ((o.phase === "plan" || o.phase === "build") && !o.memory) {
      await this.memory.sync(this.journal);
      o.memory = await this.memory.recall(
        j.repo,
        [issue.summary, e?.data.comments?.at(-1)?.body, issue.description]
          .filter((value): value is string => Boolean(value))
          .join(" "),
      );
      context.memory = o.memory;
    }
    if (o.phase === "plan") {
      const loopKey =
        o.target === "ci"
          ? digest([
              required(e, "CI discussion event").data.failed?.map((failure) => failure.name) ?? [],
              e?.data.comments ?? [],
            ])
          : null;
      if (loopKey && (j.ciRuns?.[loopKey] ?? 0) >= this.c.repairAttempts) {
        o.plan = {
          decision: "question",
          report:
            "The same CI checks still fail after " +
            this.c.repairAttempts +
            " published repairs. Please clarify the expected behaviour or required runner setup in this PR.",
          lesson: "",
          optimisations: [],
        };
      } else
        o.plan = await this.workspace.agent(
          "plan",
          required(o.w, "planning checkout").dir,
          context,
        );
      o.loopKey = loopKey ?? undefined;
      o.feedback = e?.data.comments.at(-1)?.body?.slice(0, 2000);
      const plan = required(o.plan, "generated plan");
      if (plan.acceptanceCriteria?.length) {
        const configured = this.c.projects[j.project].checks;
        const valid = plan.acceptanceCriteria.every(
          (criterion, index) =>
            /^AC-\d+$/.test(criterion.id) &&
            criterion.criterion.trim() &&
            criterion.checkIds.every(
              (id) => /^CHECK-\d+$/.test(id) && Number(id.slice(6)) <= configured.length,
            ) &&
            (criterion.checkIds.length > 0 || !!criterion.manual?.trim()) &&
            (index === 0 ||
              Number(criterion.id.slice(3)) >
                Number(
                  required(
                    plan.acceptanceCriteria?.[index - 1],
                    "previous acceptance criterion",
                  ).id.slice(3),
                )),
        );
        if (!valid) {
          o.plan.decision = "question";
          o.plan.report +=
            "\n\nThe acceptance evidence map contains invalid criterion IDs or references to checks that are not configured. Clarify the criteria or add the missing checks.";
        }
      }
      if (plan.decision === "build" && !plan.acceptanceCriteria?.length) {
        plan.decision = "question";
        plan.report +=
          "\n\nThe plan has no acceptance criteria, so it cannot be submitted for approval. Add verifiable acceptance criteria and evidence.";
      }
      if (plan.decision === "build" && plan.questions?.length) {
        plan.decision = "question";
        plan.report +=
          "\n\nThe plan still has open decisions. Resolve them before requesting approval.";
      }
      this.save(j, "plan", plan);
      if (plan.decision !== "build") {
        if (o.target === "conflict" && plan.decision === "answer")
          throw Error("Conflict requires repair or a question");
        this.setMessage(j, o, plan.report, plan.decision, plan.lesson);
      } else {
        new Workstream(j).requestApproval(commentsFor(o.target, issue, ss.pr) ?? []);
        this.save(j, "approval-requested", {
          token: o.approval,
        });
      }
    }
    if (this.interrupted(j, delivered)) return;
    if (o.phase === "approval") {
      if (o.dashboardReview) {
        const review = o.dashboardReview;
        delete o.dashboardReview;
        if (review.action === "approve") {
          transition(o, "build");
          this.save(j, "plan-approved-in-dashboard", { comment: review.comment ?? "" });
        } else if (review.action === "request-changes") {
          o.feedback = review.comment;
          o.plan = undefined;
          o.approval = undefined;
          o.approvalBaseline = undefined;
          transition(o, "plan");
          this.save(j, "plan-changes-requested", { comment: review.comment });
          return;
        } else {
          o.feedback = review.comment;
          o.approval = undefined;
          o.approvalBaseline = undefined;
          transition(o, "plan");
          j.blocked = true;
          j.blockedReason =
            "Plan rejected by the reviewer. Add direction and retry to generate a revised plan.";
          this.save(j, "plan-rejected-in-dashboard", { comment: review.comment });
          return;
        }
      }
      const authorised = isIssue(o.target)
        ? this.me
        : this.c.operatorGithubLogin || this.pullRequests.login;
      const replies = ["ci", "conflict"].includes(o.target)
        ? required(ss.pr, "pull request discussion").general
        : required(e, "approval discussion event").conversation;
      const approval = required(o.approval, "approval token");
      if (/^[a-f0-9]{16}$/i.test(approval)) {
        o.legacyApproval = approval;
        o.approval = String((j.planNumber = (j.planNumber ?? 0) + 1));
        o.approvalBaseline = replies.map((c) => String(c.id));
        this.save(j, "approval-numbered", {
          number: o.approval,
        });
      }
      const approved = isInPhase(o, "build") || new Workstream(j).hasApproval(replies, authorised);
      if (!approved) {
        await this.note(
          j,
          o.target,
          required(o.plan, "approved plan").report,
          digest(["approval", j.key, approval]),
          ss,
        );
        return;
      }
      if (o.phase === "approval") {
        transition(o, "build");
        this.save(j, "exact-authority", {
          token: o.approval,
          actor: authorised,
        });
      }
    }
    while (["build", "checks", "review"].includes(o.phase)) {
      if (this.interrupted(j)) return;
      if (o.phase === "build") {
        if (!o.started && !o.sha) {
          const waiting = match(await this.gate(j, o, "build"))
            .with("blocked", () => true)
            .with("refreshed", () => {
              Object.assign(context, this.worktreeContext(j, o));
              return false;
            })
            .with("proceed", () => false)
            .exhaustive();
          if (waiting) return;
        }
        const plan = required(o.plan, "implementation plan");
        let work = required(o.w, "implementation checkout");
        if (o.started) {
          const fresh = await this.workspace.checkout(j, o.sha);
          j.cleanup = work;
          o.w = fresh;
          work = fresh;
          this.save(j, "worktree-replaced");
          await this.cleanup(j);
          if (fresh.head !== context.head || fresh.base !== context.base) {
            await this.finish(j, "base-changed");
            return;
          }
        }
        o.started = true;
        this.save(j, "build-started");
        o.planFile = await this.workspace.planFile(
          j,
          plan,
          o.approval
            ? "Exact approval " + o.approval
            : "Exact reviewer approval " + (o.approval ?? "from dashboard"),
        );
        if (o.target === "conflict" && !o.sha) await this.workspace.merge(work);
        const planFile = required(o.planFile, "implementation plan file");
        const result = await this.workspace.agent("implement", work.dir, {
          ...context,
          plan,
          planFile,
          observedFailure: o.failure ?? null,
        });
        if (result.decision === "question") {
          this.setMessage(j, o, result.report, "question", result.lesson);
          break;
        }
        try {
          o.sha = await this.workspace.commit(
            j,
            { ...work, head: o.sha ?? work.head },
            result.title,
          );
          const paths = await this.workspace.changedPaths(work, o.sha);
          j.changedPaths = paths;
          this.journal.recordChangedPaths(j.key, paths);
          o.result = result;
          o.started = false;
          transition(o, "checks");
          this.save(j, "candidate-saved");
        } catch (error) {
          this.repair(j, o, error);
        }
      } else if (o.phase === "checks") {
        try {
          o.checks = await this.workspace.checks(
            j,
            required(o.w, "checks checkout"),
            required(o.sha, "candidate SHA"),
          );
          transition(o, "review");
          this.save(j, "checks-passed", o.checks);
        } catch (error) {
          this.repair(j, o, error);
        }
      } else {
        const next = match(await this.gate(j, o, "review"))
          .with("blocked", () => "stop" as const)
          .with("refreshed", () => {
            Object.assign(context, this.worktreeContext(j, o));
            this.save(j, REBUILD_ON_NEW_BASE_EVENT, { base: o.w?.base });
            return "rebuild" as const;
          })
          .with("proceed", () => "review" as const)
          .exhaustive();
        if (next === "stop") return;
        if (next === "rebuild") continue;
        const work = required(o.w, "review checkout");
        const plan = required(o.plan, "review plan");
        const checks = required(o.checks, "completed checks");
        const review = await this.workspace.agent("review", work.dir, {
          ...context,
          plan,
          sha: required(o.sha, "candidate SHA"),
          checks,
          evidence: checks.evidence ?? [],
          base: work.base,
        });
        o.review = review;
        this.save(j, "self-review", review);
        if (review.verdict === "inconclusive")
          this.setMessage(j, o, "Review needs clarification.\n\n" + review.report, "question");
        else if (review.verdict === "repair") this.repair(j, o, Error(review.report));
        else {
          transition(o, "publish");
          this.save(j, "verified", {
            sha: required(o.sha, "candidate SHA"),
            title: required(o.result, "implementation result").title,
          });
        }
      }
    }
    if (o.phase === "publish") {
      const permit = new Workstream(j).publication();
      if (permit.isErr()) throw Error(permit.error);
      const sha = required(o.sha, "publication SHA");
      const work = required(o.w, "publication checkout");
      const result = required(o.result, "publication result");
      const plan = required(o.plan, "publication plan");
      const checks = required(o.checks, "publication checks");
      if (!j.pr && !o.prText) {
        const known = [sha, work.head, work.base];
        let title;
        try {
          title = checkProse(result.title, "title", known);
        } catch {
          title = await this.workspace.prose(
            "title",
            work.dir,
            {
              draft: result.title,
              ticket: j.key,
            },
            known,
          );
        }
        const body = await this.workspace.prose(
          "prBody",
          work.dir,
          {
            ticketUrl: j.url || issue.url,
            summary: result.report,
            reason: plan.report,
            checks: checks.commands,
            risks: plan.risks,
            sources: plan.sources,
          },
          known,
        );
        o.prText = {
          title,
          body,
        };
        this.save(j, "pr-text-prepared");
      }
      // Re-read authority, discussion, and refs after slow model and test runs.
      const now = await this.snapshot(j);
      if (now.paused || now.closed) return;
      const remote = await this.workspace.remote(j, j.branch);
      if (remote !== o.sha) {
        const current = now.events.find((v) => v.target === o.target);
        if (
          !current ||
          current.version !== o.version ||
          (await this.workspace.remote(j, j.base)) !== work.base
        ) {
          await this.finish(j, "superseded-before-push");
          return;
        }
        if (remote !== (j.pr ? work.head : null)) {
          if (j.pr) {
            await this.finish(j, "branch-moved");
            return;
          }
          throw Error("Ticket branch already exists with an unrelated commit");
        }
        if (this.interrupted(j)) return;
        await this.workspace.push(j, work, sha);
      }
      if (this.interrupted(j, true)) return;
      if (!j.pr) {
        const prText = required(o.prText, "prepared pull request text");
        j.pr = await this.pullRequests.open(j, prText.title, prText.body);
      }
      transition(o, "receipt");
      this.save(j, "published", {
        pr: j.pr,
        sha,
      });
    }
    if (o.phase === "receipt") {
      const now = await this.snapshot(j);
      if (now.closed || now.paused) return;
      if (this.interrupted(j, true)) return;
      const result = required(o.result, "receipt implementation result");
      const plan = required(o.plan, "receipt plan");
      const checks = required(o.checks, "receipt checks");
      const pr = required(now.pr, "receipt pull request");
      if (isIssue(o.target)) await this.pullRequests.ready(j, this.c.projects[j.project].reviewers);
      const body = isIssue(o.target)
        ? [result.report, pr.url, ...plan.optimisations].join("\n")
        : result.report;
      if (
        (await this.note(
          j,
          o.target,
          body,
          digest(["receipt", j.key, o.target, o.version, required(o.sha, "receipt SHA")]),
          now,
        )) === false
      )
        return;
      await this.workspace.completePlan(required(o.planFile, "receipt plan file"));
      j.directionThrough = Math.max(j.directionThrough ?? 0, o.directionRevision ?? 0);
      j.seen[o.target] = o.version;
      const lesson = [
        plan.lesson,
        result.lesson,
        o.failure ? "Previously failed check or review: " + limited(o.failure, 900) : "",
      ]
        .filter(Boolean)
        .join("\n");
      if (lesson || o.priorQuestion || !isIssue(o.target)) {
        const lessonData = {
          observation: lesson || result.report,
          priorQuestion: o.priorQuestion,
          source: o.target,
          feedback: o.feedback,
          resolution: result.report,
          pr: j.pr,
          sha: o.sha,
          verification: checks.commands,
          status: "pending human feedback",
          correctedBy: null,
        };
        this.save(j, "lesson", lessonData);
      }
      if (e?.data.comments?.length) {
        const latest = this.journal.latestLesson(j.key);
        const feedback = e.data.comments.at(-1)?.body ?? "";
        if (
          latest &&
          /wrong|incorrect|missed|regression|revert|should have|failed/i.test(feedback)
        ) {
          this.journal.recordOutcome(j.key, "correction", {
            correction: feedback.slice(0, 2000),
            corrects: latest.id,
            source: "human-review",
            pr: j.pr,
          });
        }
      }
      if (o.loopKey) {
        j.ciRuns ??= {};
        j.ciRuns[o.loopKey] = (j.ciRuns[o.loopKey] ?? 0) + 1;
      }
      const workflow = this.c.projects[j.project].jiraWorkflow;
      if (workflow && this.tracker.transition) {
        await this.updateTrackerStatus(
          j,
          "readyForReview",
          workflow.review,
          j.trackerStatus ?? workflow.working,
        );
        j.handedOff = true;
        j.claimed = false;
      }
      await this.finish(j, "completed-change", {
        sha: o.sha,
        pr: j.pr,
        optimisations: plan.optimisations,
      });
    } else if (o.phase === "message") {
      const now = await this.snapshot(j);
      if (now.closed || now.paused) return;
      if (now.events.find((v) => v.target === o.target)?.version !== o.version) {
        await this.finish(j, "superseded-before-reply");
        return;
      }
      if (this.interrupted(j)) return;
      const kind = required(o.kind, "message kind");
      const body = required(o.body, "message body");
      if (
        (await this.note(
          j,
          o.target,
          body,
          digest([j.key, o.target, o.version, kind, o.directionRevision]),
          now,
        )) === false
      )
        return;
      j.directionThrough = Math.max(j.directionThrough ?? 0, o.directionRevision ?? 0);
      j.seen[o.target] = o.version;
      if (kind === "question") {
        const workflow = this.c.projects[j.project].jiraWorkflow;
        if (workflow && this.tracker.transition) {
          await this.updateTrackerStatus(
            j,
            "needsInput",
            workflow.input,
            j.trackerStatus ?? workflow.working,
          );
          j.claimed = false;
        }
        j.waiting ??= {};
        j.waiting[o.target] = body;
      }
      if (o.lesson)
        this.save(j, "lesson", {
          observation: o.lesson,
          source: o.target,
          version: o.version,
          status: "unverified retrospective",
        });
      await this.finish(j, kind, {
        body,
        optimisations: o.plan?.optimisations,
      });
      if (kind === "answer" && o.target !== "pr" && !j.pr) {
        j.completed = true;
        delete j.claimedPaths;
        this.save(j, "work-satisfied", {
          reason: "Issue already satisfied; no code change required",
        });
      }
    }
  }
  async tick({ background = false } = {}) {
    const jobs = new Map(this.journal.jobs().map((j) => [j.key, j]));
    let discoveries: DiscoveredIssue[] = [];
    try {
      discoveries = await this.tracker.discover();
      this.discoveryError = undefined;
    } catch (error) {
      this.discoveryError = errorMessage(error);
      if (!jobs.size) throw error;
      console.error("Tracker discovery: " + errorMessage(error));
    }
    if (this.stopping) return;
    for (const issue of discoveries) {
      const project = issue.project,
        p = this.c.projects[project];
      if (!p || !/^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/.test(issue.key)) continue;
      const j = jobs.get(issue.key);
      if (j) {
        if (this.active.has(j.key)) continue;
        if (!j.completed && !j.op && !j.pr) {
          const recentAnswer = this.journal
            .events(j.key, 80)
            .filter((entry) => entry.kind === "answer")
            .at(-1);
          if (recentAnswer) {
            try {
              const answer = String(JSON.parse(recentAnswer.body).body ?? "");
              if (
                /already (?:been )?implemented|no code change (?:is )?needed|already satisfied/i.test(
                  answer,
                )
              ) {
                j.completed = true;
                delete j.claimedPaths;
                this.save(j, "work-satisfied-migrated", {
                  reason: "Existing agent answer confirms no code change is needed",
                });
              }
            } catch {
              /* Ignore malformed historical activity records. */
            }
          }
        }
        const statusChanged = j.trackerStatus !== (issue.status ?? j.trackerStatus);
        j.trackerStatus = issue.status ?? j.trackerStatus;
        if (j.assignedToMe === false || j.trackedBy !== this.me) {
          j.assignedToMe = true;
          j.trackedBy = this.me;
          this.save(j, "assignment-checked", { assignedToMe: true });
        } else if (statusChanged) {
          this.save(j, "tracker-status", { status: j.trackerStatus });
        }
        continue;
      }
      const discovered = Workstream.discover(issue, p, this.tracker.namespace).state;
      discovered.assignedToMe = true;
      discovered.trackedBy = this.me;
      const configuredTrigger = p.jiraWorkflow?.trigger ?? this.c.status;
      if (issue.status === configuredTrigger) {
        discovered.queueState = "todo";
        discovered.queuePriority =
          this.journal.jobs().reduce((max, value) => Math.max(max, value.queuePriority ?? -1), -1) +
          1;
      } else discovered.queueState = "backlog";
      jobs.set(discovered.key, discovered);
      this.save(discovered, "discovered");
    }
    this.queue.clear();
    const globalMode = this.journal.workMode();
    for (const j of jobs.values()) {
      if (this.active.has(j.key)) continue;
      if (j.queueState === undefined) {
        const workflow = this.c.projects[j.project]?.jiraWorkflow;
        const hasStarted = !!j.op || !!j.claimed || !!j.handedOff || !!j.pr;
        j.queueState =
          hasStarted || j.trackerStatus === (workflow?.trigger ?? this.c.status)
            ? "todo"
            : "backlog";
        if (j.queueState === "backlog") delete j.queuePriority;
        else if (j.queuePriority === undefined) j.queuePriority = jobs.size;
        this.save(j, "queue-state-initialized", { queueState: j.queueState });
      }
      const control = this.journal.control(j.key);
      if (control.stopped) this.releaseStopped(j);
      if (j.blocked && control.retryRevision > (j.retryThrough ?? 0)) {
        j.blocked = false;
        j.blockedReason = undefined;
        j.errors = 0;
        j.retryAfter = 0;
        j.retryThrough = control.retryRevision;
        this.save(j, "operator-retry", {
          retryRevision: control.retryRevision,
        });
      }
      if (
        j.blocked ||
        j.assignedToMe === false ||
        j.queueState !== "todo" ||
        control.paused ||
        control.stopped ||
        globalMode !== "running"
      )
        continue;
      const workflow = this.tracker.transition && this.c.projects[j.project]?.jiraWorkflow;
      if (workflow) {
        if (j.completed) continue;
        const heldTargetsForJob = waitingForInput(j)
          ? heldTargets(j)
          : j.handedOff
            ? ["pr", "conflict", "ci"]
            : undefined;
        const directionPending = control.revision > (j.directionThrough ?? 0);
        if (waitingForInput(j) || j.handedOff) {
          const current = await this.snapshot(j);
          const relevantEvent =
            !current.paused && hasUnseenEvent(j, current.events, heldTargetsForJob);
          if (!directionPending && !relevantEvent) continue;
        }
      }
      if ((j.terminal && !j.cleanup) || (j.retryAfter ?? 0) > Date.now() || this.active.has(j.key))
        continue;
      this.queue.set(j.key, j);
    }
    this.dispatch();
    if (!background) {
      await this.drain();
      await this.memory.sync(this.journal);
    } else if (!this.flushingMemory) {
      this.flushingMemory = this.memory
        .sync(this.journal)
        .catch((error) => console.error("Liam journal export: " + error.message))
        .finally(() => {
          this.flushingMemory = undefined;
        });
    }
  }
  dispatch() {
    while (
      !this.stopping &&
      this.journal.workMode() === "running" &&
      this.queue.size &&
      this.active.size < this.c.maxParallelWorkstreams
    ) {
      const entry = this.queue.entries().next().value;
      if (!entry) return;
      const [key, job] = entry;
      this.queue.delete(key);
      const running = this.workspace
        .withProject(job.project, () => this.runJob(job), job.key)
        .finally(() => {
          this.active.delete(key);
          this.dispatch();
        });
      this.active.set(key, running);
    }
  }
  stopScheduling() {
    this.stopping = true;
    this.queue.clear();
  }
  async drain() {
    while (this.active.size) await Promise.all([...this.active.values()]);
  }
  async runJob(j: WorkstreamState) {
    try {
      const p = this.c.projects[j.project];
      if (!p || p.repo !== j.repo || p.base !== j.base)
        throw Error("Project routing changed for existing job");
      const workflow = p.jiraWorkflow;
      const control = this.journal.control(j.key);
      if (control.paused || control.stopped || this.stopping) return;
      if (workflow && this.tracker.transition && !j.claimed && !j.completed) {
        j.claimPending = true;
        this.save(j, "claim-pending");
        await this.updateTrackerStatus(
          j,
          "workStarted",
          workflow.working,
          j.trackerStatus ?? workflow.trigger,
        );
        j.claimPending = false;
        j.claimed = true;
        j.handedOff = false;
        this.save(j, "claimed");
      }
      do {
        const before = JSON.stringify(j.op);
        await this.step(j);
        if (
          !j.op ||
          j.paused ||
          j.blocked ||
          j.op.phase === "approval" ||
          this.stopping ||
          this.interrupted(j) ||
          JSON.stringify(j.op) === before
        )
          break;
      } while (true);
      if (j.errors) {
        j.errors = 0;
        j.retryAfter = 0;
        this.save(j, "recovered");
      }
    } catch (err) {
      j.errors = (j.errors ?? 0) + 1;
      const message = limited(errorMessage(err), 3000);
      const blocked = needsOperatorAction(err);
      const control = this.journal.control(j.key);
      const delay = retryAfterMs(err) ?? retryDelayMs(j.errors);
      j.blocked = blocked;
      j.blockedReason = blocked ? message : undefined;
      j.retryThrough = blocked ? control.retryRevision : j.retryThrough;
      j.retryAfter = blocked ? 0 : Date.now() + delay;
      this.save(j, blocked ? "blocked" : "error", {
        message,
        category: blocked ? "operator-action" : "transient",
        delayMs: blocked ? null : delay,
        retryAfter: j.retryAfter,
      });
      console.error(
        j.key +
          ": " +
          message +
          (blocked
            ? " (operator action required; use /retry after fixing it)"
            : " (retry scheduled)"),
      );
    }
  }
}
