import type {
  Comment,
  IssueDiscussion,
  PullDiscussion,
  DiscussionData,
  Project,
  WorkstreamState,
} from "./model.ts";
import { digest } from "./identity.ts";
const marker = /\[ae-harness [0-9a-f]{64}\]/;
export function human(c: Comment, login: string, reviewers: string[] = []) {
  if (c.own || c.type === "Bot" || !c.actor || (c.actor === login && marker.test(c.body)))
    return false;
  return (
    c.actor === login ||
    reviewers.includes(c.actor) ||
    ["OWNER", "MEMBER", "COLLABORATOR"].includes(c.association ?? "")
  );
}
export function inputs(
  job: WorkstreamState,
  issue: IssueDiscussion,
  pr: PullDiscussion | null,
  me: string,
  login: string,
  project: Pick<Project, "reviewers" | "jiraResponders" | "issueResponders">,
) {
  const issueActors = new Set(
    [me, issue.reporter, ...(project.issueResponders ?? project.jiraResponders ?? [])].filter(
      Boolean,
    ),
  );
  const issueComments = issue.comments.filter(
    (c) => issueActors.has(c.actor) && !c.own && !(c.actor === me && marker.test(c.body)),
  );
  if (!pr)
    return [
      event(
        job.issueChannel ?? "jira",
        {
          summary: issue.summary,
          description: issue.description,
          comments: issueComments,
        },
        issue.comments.filter((c) => issueActors.has(c.actor)),
      ),
    ];
  const results: ReturnType<typeof event>[] = [];
  for (const t of pr.threads) {
    const msgs = t.comments.filter((c) => human(c, login, project.reviewers));
    if (msgs.length)
      results.push(
        event(
          "thread:" + t.id,
          {
            path: t.path,
            line: t.line,
            outdated: t.outdated,
            hunk: t.hunk,
            comments: msgs,
          },
          t.comments.filter((c) => c.actor === login || human(c, login, project.reviewers)),
        ),
      );
  }
  const general = pr.general.filter((c) => human(c, login, project.reviewers));
  if (general.length)
    results.push(
      event(
        "pr",
        {
          comments: general,
        },
        pr.general.filter((c) => c.actor === login || human(c, login, project.reviewers)),
      ),
    );
  return results;
}
export function event(target: string, data: DiscussionData, conversation: Comment[] = []) {
  return {
    target,
    data,
    conversation,
    version: digest(data),
  };
}
