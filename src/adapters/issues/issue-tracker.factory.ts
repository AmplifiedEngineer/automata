import type { IssueTracker } from "#/src/application/ports/issue-tracker.ts";
import type { Config } from "#/src/adapters/configuration/schema.ts";
import type { TrackerIssue } from "#/src/application/ports/issue-tracker.ts";
import { z } from "zod";
import { parse, discovered, issue } from "./issue-tracker.schema.ts";
import { text } from "#/src/adapters/configuration/schema.ts";
import { ResultAsync } from "neverthrow";
import { match } from "ts-pattern";
import { JiraTracker } from "./jira-issue-tracker.adapter.ts";
import { GithubIssues } from "./github-issue-tracker.adapter.ts";
import { Linear } from "./linear-issue-tracker.adapter.ts";
import type { Github } from "./github.adapter.ts";

interface TrackerImplementation {
  type: string;
  namespace?: string;
  currentUser(): Promise<unknown>;
  discover(): Promise<unknown>;
  statuses?(project: string): Promise<unknown>;
  issue(key: string): Promise<unknown>;
  post(key: string, body: string): Promise<unknown>;
  transition?(
    key: string,
    status: string,
    expected: { assignee: string; source: string },
  ): Promise<void>;
}

class TrackerFacade implements IssueTracker {
  readonly type: string;
  get namespace() {
    return this.adapter.namespace ?? "";
  }
  readonly transition?: IssueTracker["transition"];

  private readonly adapter: TrackerImplementation;
  constructor(adapter: TrackerImplementation) {
    this.adapter = adapter;
    this.type = adapter.type;
    if (adapter.transition) this.transition = this.transitionJira;
  }

  currentUser() {
    return this.adapter.currentUser().then((value) => parse(text, value, "tracker identity"));
  }

  discover() {
    return this.adapter.discover().then((value) => parse(discovered, value, "tracker discovery"));
  }

  statuses(project: string): Promise<string[]> {
    if (!this.adapter.statuses) return Promise.resolve([]);
    return this.adapter.statuses(project).then((value) => z.array(z.string().min(1)).parse(value));
  }

  issue(key: string): Promise<TrackerIssue> {
    return this.adapter.issue(key).then((value) => {
      const parsed = parse(issue, value, "tracker issue");
      return {
        ...parsed,
        comments: parsed.comments.map(({ id, body, actor }) => ({
          id,
          body,
          ...(actor ? { actor } : {}),
        })),
      };
    });
  }

  post(key: string, body: string) {
    return this.adapter.post(key, body).then((value) => {
      const { id } = z.object({ id: z.union([z.string(), z.number()]) }).parse(value);
      return { id };
    });
  }

  private transitionJira(
    key: string,
    status: string,
    expected: { assignee: string; source: string },
  ): Promise<void> {
    return (
      this.adapter.transition?.(key, status, expected) ??
      Promise.reject(new Error("Tracker does not support transitions"))
    );
  }
}

export function createTracker(c: Config, github: Github): IssueTracker {
  const adapter = match(c.tracker.type)
    .with("jira", () => new JiraTracker(c))
    .with("github", () => new GithubIssues(c, github))
    .with("linear", () => new Linear(c))
    .exhaustive();
  return new TrackerFacade(adapter);
}

// Keep the authentication failure in the Result channel for callers that can recover.
export function identity(tracker: IssueTracker) {
  return ResultAsync.fromPromise(tracker.currentUser(), (cause) => ({
    operation: "identify tracker user",
    provider: tracker.type,
    cause,
  }));
}
