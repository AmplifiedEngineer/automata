import type { Journal, PullRequests, Workspace, Memory, WorkflowPorts } from "./ports/workflow.ts";
import type { IssueTracker } from "./ports/issue-tracker.ts";
import type { Policy, WorkstreamState } from "../domain/model.ts";
import { transition } from "../domain/workflow-state.ts";
import { Workstream } from "../domain/workstream.ts";
import { checkProse } from "../domain/public-text.ts";
import { digest, limited } from "../domain/identity.ts";
import { inputs, event } from "../domain/discussion.ts";
import { needsOperatorAction, retryAfterMs, retryDelayMs } from "../domain/retry-policy.ts";

const approvalLine = /^approve plan (?:[a-f0-9]{16}|[1-9]\d*)$/i;
const isIssue = (target) => target === "issue" || target === "jira"; // Existing Jira journals use the earlier channel.
const receiptChannel = (target) => (["ci", "conflict"].includes(target) ? "pr" : target);
const heldTargets = (j: WorkstreamState) => Object.keys(j.waiting ?? {});
const waitingForInput = (j: WorkstreamState) => heldTargets(j).length > 0;
const hasUnseenEvent = (j: WorkstreamState, events, targets = undefined) =>
  events.some(
    (candidate) =>
      (!targets || targets.includes(candidate.target)) &&
      j.seen[candidate.target] !== candidate.version &&
      (isIssue(candidate.target) ||
        candidate.target === "conflict" ||
        candidate.target === "ci" ||
        candidate.data.comments.length > 0),
  );

function commentsFor(target, issue, pr) {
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
  interrupted(j, allowNewDirection = false) {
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
  async snapshot(j: WorkstreamState) {
    const i = await this.tracker.issue(j.key);
    if (i.url) j.url = i.url;
    const assignedToMe = i.assignee === this.me;
    if (j.assignedToMe !== assignedToMe || j.trackedBy !== this.me) {
      j.assignedToMe = assignedToMe;
      j.trackedBy = this.me;
      this.journal.save(j, "assignment-checked", { assignedToMe });
    }
    const workflow = this.tracker.transition && this.c.projects[j.project]?.jiraWorkflow;
    const allowed = workflow
      ? assignedToMe &&
        i.project === j.project &&
        [
          j.claimed ? workflow.working : workflow.trigger,
          ...(waitingForInput(j) ? [workflow.input] : []),
          ...(j.handedOff ? [workflow.review] : []),
          ...(j.op?.phase === "receipt" ? [workflow.review] : []),
          ...(j.op?.phase === "message" && j.op.kind === "question" ? [workflow.input] : []),
        ].includes(i.status)
      : new Workstream(j).permits(i, this.me, this.c.status);
    if (!allowed)
      return {
        paused: true,
      };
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
    if (found && found.state !== "OPEN") return { closed: found.state };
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
              !delivery.prior.includes(String(c.id))),
      );
      if (match) {
        match.own = true;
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
    const p = this.c.projects[j.project];
    const events = inputs(j, i, pr, this.me, this.pullRequests.login, {
      ...p,
      reviewers: [...(p.reviewers ?? []), this.c.operatorGithubLogin].filter(Boolean),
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
            base,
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
      i,
      pr,
      events,
    };
  }
  async note(j, target, text, id, ss) {
    const msgs = commentsFor(target, ss.i, ss.pr);
    if (!msgs) return;
    const actor = isIssue(target) ? this.me : this.pullRequests.login;
    // Recognise an already-posted receipt from an older installation.
    if (msgs.some((c) => c.actor === actor && c.body.includes("[ae-harness " + id + "]"))) return;
    j.deliveries ??= {};
    let delivery = j.deliveries[id];
    if (delivery?.sent) return;
    if (!delivery) {
      const op = j.op;
      const kind = op.phase === "approval" ? "planApproval" : isIssue(target) ? "ticket" : "reply";
      let body = await this.workspace.prose(
        kind,
        op.w.dir,
        {
          draft: text,
          feedback: op.feedback,
          phase: op.phase,
          ticket: j.key,
          verifiedChecks: op.checks?.commands,
          pr: ss.pr?.url,
        },
        [op.sha, op.w.head, op.w.base],
      );
      if (kind === "planApproval")
        body += "\n\nTo approve this plan, reply with “approve plan " + op.approval + "”.";
      if (isIssue(target) && op.phase === "receipt" && !body.includes(ss.pr.url))
        body += "\n\n" + ss.pr.url;
      body = checkProse(body, kind, [op.sha, op.w.head, op.w.base]);
      const current = await this.snapshot(j);
      if (
        current.paused ||
        current.closed ||
        (op.phase !== "receipt" &&
          current.events.find((e) => e.target === target)?.version !== op.version)
      ) {
        throw Error("Ticket or discussion changed while preparing a reply");
      }
      const beforeSend = commentsFor(target, current.i, current.pr);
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
    if (isIssue(target) && !this.ticketCommentApproved(j, delivery.body)) return false;
    delivery.attemptedAt = Date.now();
    this.save(j, "comment-sending", {
      channel: delivery.channel,
    });
    const receipt = isIssue(target)
      ? await this.tracker.post(j.key, delivery.body)
      : await this.pullRequests.reply(j, target, delivery.body);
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
  async finish(j, kind, detail = {}) {
    // Retain the worktree descriptor across an interrupted cleanup.
    j.cleanup = j.op?.w ?? j.cleanup;
    j.op = null;
    this.save(j, kind, detail);
    await this.cleanup(j);
  }
  async cleanup(j) {
    if (!j.cleanup) return;
    await this.workspace.release(j.cleanup);
    delete j.cleanup;
    this.save(j, "worktree-released");
  }
  setMessage(j, o, body, kind, lesson = "") {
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
  repair(j, o, error) {
    o.failure = limited(error.message);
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
  async step(j) {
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
      await this.finish(j, "closed", {
        state: ss.closed,
      });
      return;
    }
    if (j.paused) {
      j.paused = false;
      this.save(j, "resumed");
    }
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
      this.save(j, "received", {
        target: input.target,
        version: input.version,
        data: input.data,
      });
    }
    o.runStartedAt ??= Date.now();
    const e = ss.events.find((v) => v.target === o.target);
    // A pushed candidate can change mergeability. Finish its receipt from the journal.
    const delivered =
      o.phase === "receipt" ||
      (o.phase === "publish" &&
        o.sha &&
        (ss.pr?.headRefOid === o.sha ||
          (!j.pr && (await this.workspace.remote(j, j.branch)) === o.sha)));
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
        summary: ss.i.summary,
        description: ss.i.description,
      },
      repo: j.repo,
      pr: j.pr,
      request: e,
      operatorDirection: control.notes,
      reviewFeedback: o.feedback,
      directionAlreadyHandledThrough: j.directionThrough ?? 0,
      priorWork: this.journal.events(j.key, 16),
      memory: o.memory,
      base: o.w?.base,
      head: o.w?.head,
      overlappingWorkstreams: this.journal.overlapping(j.repo, j.base, j.key),
      previousLesson: this.journal.latestLesson(j.key),
    };
    const overlaps = this.journal.overlapping(j.repo, j.base, j.key);
    const ownPaths = j.changedPaths ?? [];
    if (
      overlaps.some(
        (other) =>
          other.phase === "publish" ||
          other.phase === "receipt" ||
          other.paths.some((path) => ownPaths.includes(path)),
      )
    ) {
      this.save(j, "dependency-wait", { workstreams: overlaps.map((other) => other.key) });
      return;
    }
    if ((o.phase === "plan" || o.phase === "build") && !o.memory) {
      await this.memory.sync(this.journal);
      o.memory = await this.memory.recall(
        j.repo,
        [ss.i.summary, e?.data.comments?.at(-1)?.body, ss.i.description].filter(Boolean).join(" "),
      );
      context.memory = o.memory;
    }
    if (o.phase === "plan") {
      const runBudgetMs =
        ((this.c.runBudgetSeconds ?? 5400) +
          (j.runBudgetExtensionSeconds ?? o.runBudgetExtensionSeconds ?? 0)) *
        1000;
      if (Date.now() - (o.runStartedAt ?? Date.now()) >= runBudgetMs) {
        const elapsedMs = Date.now() - (o.runStartedAt ?? Date.now());
        j.blocked = true;
        j.blockedReason =
          "The workstream reached its configured time budget. Its checkpoint is saved; add 30 minutes for this ticket to resume, or reduce the scope.";
        j.retryThrough = this.journal.control(j.key).retryRevision;
        this.save(j, "blocked", {
          category: "run-budget",
          elapsedMs,
          budgetMs: runBudgetMs,
          checkpoint: o.phase,
        });
        return;
      }
      const loopKey =
        o.target === "ci" ? digest([e.data.failed.map((f) => f.name), e.data.comments]) : null;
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
      } else o.plan = await this.workspace.agent("plan", o.w.dir, context);
      o.loopKey = loopKey;
      o.feedback = e.data.comments.at(-1)?.body?.slice(0, 2000);
      if (o.plan.acceptanceCriteria?.length) {
        const configured = this.c.projects[j.project].checks;
        const valid = o.plan.acceptanceCriteria.every(
          (criterion, index) =>
            /^AC-\d+$/.test(criterion.id) &&
            criterion.criterion.trim() &&
            criterion.checkIds.every(
              (id) => /^CHECK-\d+$/.test(id) && Number(id.slice(6)) <= configured.length,
            ) &&
            (criterion.checkIds.length > 0 || !!criterion.manual?.trim()) &&
            (index === 0 ||
              Number(criterion.id.slice(3)) >
                Number(o.plan.acceptanceCriteria[index - 1].id.slice(3))),
        );
        if (!valid) {
          o.plan.decision = "question";
          o.plan.report +=
            "\n\nThe acceptance evidence map contains invalid criterion IDs or references to checks that are not configured. Clarify the criteria or add the missing checks.";
        }
      }
      if (o.plan.decision === "build" && !o.plan.acceptanceCriteria?.length) {
        o.plan.decision = "question";
        o.plan.report +=
          "\n\nThe plan has no acceptance criteria, so it cannot be submitted for approval. Add verifiable acceptance criteria and evidence.";
      }
      if (o.plan.decision === "build" && o.plan.questions?.length) {
        o.plan.decision = "question";
        o.plan.report +=
          "\n\nThe plan still has open decisions. Resolve them before requesting approval.";
      }
      this.save(j, "plan", o.plan);
      if (o.plan.decision !== "build") {
        if (o.target === "conflict" && o.plan.decision === "answer")
          throw Error("Conflict requires repair or a question");
        this.setMessage(j, o, o.plan.report, o.plan.decision, o.plan.lesson);
      } else {
        new Workstream(j).requestApproval(commentsFor(o.target, ss.i, ss.pr) ?? []);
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
      const replies = ["ci", "conflict"].includes(o.target) ? ss.pr.general : e.conversation;
      if (/^[a-f0-9]{16}$/i.test(o.approval)) {
        o.legacyApproval = o.approval;
        o.approval = String((j.planNumber = (j.planNumber ?? 0) + 1));
        o.approvalBaseline = replies.map((c) => String(c.id));
        this.save(j, "approval-numbered", {
          number: o.approval,
        });
      }
      const approved = o.phase === "build" || new Workstream(j).hasApproval(replies, authorised);
      if (!approved) {
        await this.note(j, o.target, o.plan.report, digest(["approval", j.key, o.approval]), ss);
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
        if (o.started) {
          const fresh = await this.workspace.checkout(j, o.sha);
          j.cleanup = o.w;
          o.w = fresh;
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
          o.plan,
          o.approval
            ? "Exact approval " + o.approval
            : "Exact reviewer approval " + (o.approval ?? "from dashboard"),
        );
        if (o.target === "conflict" && !o.sha) await this.workspace.merge(o.w);
        const result = await this.workspace.agent("implement", o.w.dir, {
          ...context,
          plan: o.plan,
          planFile: o.planFile,
          observedFailure: o.failure ?? null,
        });
        const paths = await this.workspace.changedPaths(o.w);
        j.changedPaths = paths;
        this.journal.recordChangedPaths(j.key, paths);
        if (result.decision === "question") {
          this.setMessage(j, o, result.report, "question", result.lesson);
          break;
        }
        try {
          o.sha = await this.workspace.commit(j, { ...o.w, head: o.sha ?? o.w.head }, result.title);
          o.result = result;
          o.started = false;
          transition(o, "checks");
          this.save(j, "candidate-saved");
        } catch (error) {
          this.repair(j, o, error);
        }
      } else if (o.phase === "checks") {
        try {
          o.checks = await this.workspace.checks(j, o.w, o.sha);
          transition(o, "review");
          this.save(j, "checks-passed", o.checks);
        } catch (error) {
          this.repair(j, o, error);
        }
      } else {
        const review = await this.workspace.agent("review", o.w.dir, {
          ...context,
          plan: o.plan,
          sha: o.sha,
          checks: o.checks,
          evidence: o.checks?.evidence ?? [],
          base: o.w.base,
        });
        o.review = review;
        this.save(j, "self-review", review);
        if (review.verdict === "inconclusive")
          this.setMessage(j, o, "Review needs clarification.\n\n" + review.report, "question");
        else if (review.verdict === "repair") this.repair(j, o, Error(review.report));
        else {
          transition(o, "publish");
          this.save(j, "verified", { sha: o.sha, title: o.result.title });
        }
      }
    }
    if (o.phase === "publish") {
      const permit = new Workstream(j).publication();
      if (permit.isErr()) throw Error(permit.error);
      if (!j.pr && !o.prText) {
        const known = [o.sha, o.w.head, o.w.base];
        let title;
        try {
          title = checkProse(o.result.title, "title", known);
        } catch {
          title = await this.workspace.prose(
            "title",
            o.w.dir,
            {
              draft: o.result.title,
              ticket: j.key,
            },
            known,
          );
        }
        const body = await this.workspace.prose(
          "prBody",
          o.w.dir,
          {
            ticketUrl: j.url || ss.i.url,
            summary: o.result.report,
            reason: o.plan.report,
            checks: o.checks.commands,
            risks: o.plan.risks,
            sources: o.plan.sources,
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
          (await this.workspace.remote(j, j.base)) !== o.w.base
        ) {
          await this.finish(j, "superseded-before-push");
          return;
        }
        if (remote !== (j.pr ? o.w.head : null)) {
          if (j.pr) {
            await this.finish(j, "branch-moved");
            return;
          }
          throw Error("Ticket branch already exists with an unrelated commit");
        }
        if (this.interrupted(j)) return;
        await this.workspace.push(j, o.w, o.sha);
      }
      if (this.interrupted(j, true)) return;
      if (!j.pr) j.pr = await this.pullRequests.open(j, o.prText.title, o.prText.body);
      transition(o, "receipt");
      this.save(j, "published", {
        pr: j.pr,
        sha: o.sha,
      });
    }
    if (o.phase === "receipt") {
      const now = await this.snapshot(j);
      if (now.closed || now.paused) return;
      if (this.interrupted(j, true)) return;
      if (isIssue(o.target)) await this.pullRequests.ready(j, this.c.projects[j.project].reviewers);
      const body = isIssue(o.target)
        ? [o.result.report, now.pr.url, ...o.plan.optimisations].join("\n")
        : o.result.report;
      if (
        (await this.note(
          j,
          o.target,
          body,
          digest(["receipt", j.key, o.target, o.version, o.sha]),
          now,
        )) === false
      )
        return;
      await this.workspace.completePlan(o.planFile);
      j.directionThrough = Math.max(j.directionThrough ?? 0, o.directionRevision ?? 0);
      j.seen[o.target] = o.version;
      const lesson = [
        o.plan.lesson,
        o.result.lesson,
        o.failure ? "Previously failed check or review: " + limited(o.failure, 900) : "",
      ]
        .filter(Boolean)
        .join("\n");
      if (lesson || o.priorQuestion || !isIssue(o.target)) {
        const lessonData = {
          observation: lesson || o.result.report,
          priorQuestion: o.priorQuestion,
          source: o.target,
          feedback: o.feedback,
          resolution: o.result.report,
          pr: j.pr,
          sha: o.sha,
          verification: o.checks.commands,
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
        await this.tracker.transition(j.key, workflow.review, {
          assignee: this.me,
          source: workflow.working,
        });
        j.trackerStatus = workflow.review;
        j.handedOff = true;
        j.claimed = false;
      }
      await this.finish(j, "completed-change", {
        sha: o.sha,
        pr: j.pr,
        optimisations: o.plan.optimisations,
      });
    } else if (o.phase === "message") {
      const now = await this.snapshot(j);
      if (now.closed || now.paused) return;
      if (now.events.find((v) => v.target === o.target)?.version !== o.version) {
        await this.finish(j, "superseded-before-reply");
        return;
      }
      if (this.interrupted(j)) return;
      const id = [j.key, o.target, o.version, o.kind];
      if (o.directionRevision) id.push(o.directionRevision);
      if ((await this.note(j, o.target, o.body, digest(id), now)) === false) return;
      j.directionThrough = Math.max(j.directionThrough ?? 0, o.directionRevision ?? 0);
      j.seen[o.target] = o.version;
      if (o.kind === "question") {
        const workflow = this.c.projects[j.project].jiraWorkflow;
        if (workflow && this.tracker.transition) {
          await this.tracker.transition(j.key, workflow.input, {
            assignee: this.me,
            source: workflow.working,
          });
          j.trackerStatus = workflow.input;
          j.claimed = false;
        }
        j.waiting ??= {};
        j.waiting[o.target] = o.body;
      }
      if (o.lesson)
        this.save(j, "lesson", {
          observation: o.lesson,
          source: o.target,
          version: o.version,
          status: "unverified retrospective",
        });
      await this.finish(j, o.kind, {
        body: o.body,
        optimisations: o.plan?.optimisations,
      });
      if (o.kind === "answer" && o.target !== "pr" && !j.pr) {
        j.completed = true;
        this.save(j, "work-satisfied", {
          reason: "Issue already satisfied; no code change required",
        });
      }
    }
  }
  async tick({ background = false } = {}) {
    const jobs = new Map(this.journal.jobs().map((j) => [j.key, j]));
    let discoveries = [];
    try {
      discoveries = await this.tracker.discover();
      this.discoveryError = null;
    } catch (error) {
      this.discoveryError = error.message;
      if (!jobs.size) throw error;
      console.error("Tracker discovery: " + error.message);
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
      discovered.queuePriority =
        this.journal.jobs().reduce((max, value) => Math.max(max, value.queuePriority ?? -1), -1) +
        1;
      jobs.set(discovered.key, discovered);
      this.save(discovered, "discovered");
    }
    this.queue.clear();
    const globalMode = this.journal.workMode();
    for (const j of jobs.values()) {
      if (this.active.has(j.key)) continue;
      const control = this.journal.control(j.key);
      const oldBudgetQuestion = Object.entries(j.waiting ?? {}).find(([, body]) =>
        /configured workstream time budget was reached/i.test(body),
      );
      if (oldBudgetQuestion && !j.blocked) {
        delete j.waiting[oldBudgetQuestion[0]];
        delete j.seen[oldBudgetQuestion[0]];
        j.blocked = true;
        j.blockedReason =
          "This older workstream reached its time budget and did not retain a resumable checkpoint. Add 30 minutes to resume planning, which will restart the plan.";
        j.retryThrough = control.retryRevision;
        this.save(j, "blocked", { category: "run-budget-migration", target: oldBudgetQuestion[0] });
      }
      if (j.blocked && control.retryRevision > (j.retryThrough ?? 0)) {
        const budgetRetry = /time budget was reached/i.test(j.blockedReason ?? "");
        j.blocked = false;
        j.blockedReason = undefined;
        j.errors = 0;
        j.retryAfter = 0;
        j.retryThrough = control.retryRevision;
        if (budgetRetry) {
          j.runBudgetExtensionSeconds = (j.runBudgetExtensionSeconds ?? 0) + 1800;
          if (j.op) j.op.runBudgetExtensionSeconds = (j.op.runBudgetExtensionSeconds ?? 0) + 1800;
        }
        this.save(j, "operator-retry", {
          retryRevision: control.retryRevision,
          budgetRestarted: budgetRetry && !!j.op,
        });
      }
      const doneStatus = /^(done|closed|resolved|complete[sd]?)$/i.test(j.trackerStatus ?? "");
      if (doneStatus && !j.completed) {
        j.completed = true;
        this.save(j, "tracker-completed", { status: j.trackerStatus });
      }
      if (
        j.blocked ||
        j.assignedToMe === false ||
        control.paused ||
        control.stopped ||
        globalMode !== "running" ||
        doneStatus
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
        const allowedStatuses = [
          j.claimed ? workflow.working : workflow.trigger,
          ...(waitingForInput(j) ? [workflow.input] : []),
          ...(j.handedOff ? [workflow.review] : []),
          ...(j.op?.phase === "receipt" ? [workflow.review] : []),
          ...(j.op?.phase === "message" && j.op.kind === "question" ? [workflow.input] : []),
        ];
        if (!allowedStatuses.includes(j.trackerStatus ?? "")) continue;
      } else if (!j.pr && j.trackerStatus && j.trackerStatus !== this.c.status) continue;
      if ((j.terminal && !j.cleanup) || j.retryAfter > Date.now() || this.active.has(j.key))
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
          this.flushingMemory = null;
        });
    }
  }
  dispatch() {
    while (
      !this.stopping &&
      this.journal.workMode() === "running" &&
      this.queue.size &&
      this.active.size === 0
    ) {
      const [key, job] = this.queue.entries().next().value;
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
  async runJob(j) {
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
        await this.tracker.transition(j.key, workflow.working, {
          assignee: this.me,
          source: j.trackerStatus ?? workflow.trigger,
        });
        j.claimPending = false;
        j.claimed = true;
        j.handedOff = false;
        j.trackerStatus = workflow.working;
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
      const message = limited(err.message, 3000);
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
