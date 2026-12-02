import type { WorkstreamState, Project, Comment } from "./model.ts";
import { transition } from "./workflow-state.ts";
import { ok, err } from "neverthrow";
import { digest } from "./identity.ts";

// One ticket owns one active operation and one review branch. Its persisted snapshot
// is also the recovery format for installations predating the aggregate.
export class Workstream {
  state: WorkstreamState;
  constructor(snapshot: WorkstreamState) {
    this.state = snapshot;
  }
  static discover(
    issue: {
      id: string;
      key: string;
      summary: string;
      url: string;
      project: string;
      status?: string | null;
    },
    route: Pick<Project, "repo" | "base">,
    namespace: string,
  ) {
    return new Workstream({
      key: issue.key,
      summary: issue.summary,
      trackerStatus: issue.status ?? undefined,
      url: issue.url,
      issueChannel: "issue",
      project: issue.project,
      repo: route.repo,
      base: route.base,
      branch: "ae/" + issue.key.toLowerCase() + "-" + digest([namespace, issue.id]).slice(0, 8),
      pr: null,
      seen: {},
      op: null,
    });
  }
  permits(
    issue: { project: string; assignee?: string | null; status?: string | null },
    operator: string,
    requiredStatus: string,
  ) {
    const j = this.state;
    return (
      issue.project === j.project &&
      issue.assignee === operator &&
      (!!j.pr || issue.status === requiredStatus)
    );
  }
  begin(input: { target: string; version: string }, directionRevision = 0) {
    const j = this.state;
    if (
      j.terminal ||
      j.op ||
      (j.seen[input.target] === input.version && directionRevision <= (j.directionThrough ?? 0))
    )
      return err("The workstream cannot start this input");
    const priorQuestion = j.waiting?.[input.target];
    if (j.waiting) delete j.waiting[input.target];
    j.op = {
      phase: "plan",
      directionRevision,
      target: input.target,
      priorQuestion,
      version: input.version,
      prior: j.seen[input.target] ?? null,
      attempt: 0,
    };
    return ok(j.op);
  }
  requestApproval(comments: Comment[]) {
    const j = this.state;
    if (!j.op || j.op.phase !== "plan") throw Error("Approval requires a planned operation");
    j.op.approval = String((j.planNumber = (j.planNumber ?? 0) + 1));
    j.op.approvalBaseline = comments.map((c) => String(c.id));
    transition(j.op, "approval");
  }
  hasApproval(replies: Comment[], operator: string) {
    const op = this.state.op;
    if (op?.phase !== "approval") return false;
    return replies.some(
      (c) =>
        c.actor === operator &&
        ((c.body.trim() === "approve plan " + op.approval &&
          !(op.approvalBaseline ?? []).includes(String(c.id))) ||
          (!!op.legacyApproval && c.body.trim() === "approve plan " + op.legacyApproval)),
    );
  }
  publication() {
    const op = this.state.op;
    if (
      op?.phase !== "publish" ||
      !op.sha ||
      op.checks?.sha !== op.sha ||
      op.review?.verdict !== "pass"
    )
      return err("Publication requires passing checks and review for the candidate");
    return ok(op.sha);
  }
}
