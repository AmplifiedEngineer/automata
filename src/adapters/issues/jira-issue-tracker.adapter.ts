import type { Config } from "#/src/adapters/configuration/schema.ts";
import { Jira } from "./jira-cli.adapter.ts";
import type { DiscoveredIssue, TrackerIssue } from "#/src/application/ports/issue-tracker.ts";
import { issue as issueSchema, parse } from "./issue-tracker.schema.ts";

import { JiraRest } from "./jira-rest.adapter.ts";

export class JiraTracker {
  api: Jira | JiraRest;
  private readonly cli: Jira;
  namespace: string;
  type = "jira";
  constructor(c: Config) {
    this.cli = new Jira(c);
    const accessToken = process.env.JIRA_OAUTH_ACCESS_TOKEN?.trim();
    this.api = accessToken ? new JiraRest(c, accessToken) : this.cli;
    this.namespace = c.jiraUrl ?? "";
  }
  async currentUser() {
    return this.api.whoami();
  }
  async discover(): Promise<DiscoveredIssue[]> {
    return (await this.api.discover()).map((i) => ({
      id: i.id,
      key: i.key,
      project: i.fields.project.key,
      summary: i.fields.summary,
      url: this.url(i.key),
      status: i.fields.status.name,
    }));
  }
  async statuses(): Promise<string[]> {
    if (this.api instanceof JiraRest) return this.api.statuses();
    const issues = await this.api.discover();
    const configured = Object.values(this.cli.c.projects).flatMap((project) =>
      project.jiraWorkflow
        ? [
            project.jiraWorkflow.trigger,
            project.jiraWorkflow.working,
            project.jiraWorkflow.input,
            project.jiraWorkflow.review,
          ]
        : [],
    );
    return [...new Set([...issues.map((issue) => issue.fields.status.name), ...configured])].filter(
      Boolean,
    );
  }
  async transition(
    key: string,
    status: string,
    expected: { assignee: string; source: string },
  ): Promise<void> {
    await this.cli.transition(key, status, expected);
  }
  url(key: string): string {
    return this.namespace + "/browse/" + key;
  }
  async issue(key: string): Promise<TrackerIssue> {
    const parsed = parse(
      issueSchema,
      { ...(await this.api.issue(key)), url: this.url(key) },
      "Jira issue",
    );
    return {
      ...parsed,
      comments: parsed.comments.map(({ id, body, actor }) => ({
        id,
        body,
        ...(actor ? { actor } : {}),
      })),
    };
  }
  async post(key: string, body: string): Promise<unknown> {
    return this.api.post(key, body);
  }
}
