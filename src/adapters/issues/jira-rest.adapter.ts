import { createCloudClient } from "jira.js";
import type { Config } from "#/src/adapters/configuration/schema.ts";
import { fields, plain } from "./jira-cli.adapter.ts";
import type { DiscoveredIssue, TrackerIssue } from "#/src/application/ports/issue-tracker.ts";

function required<T>(value: T | null | undefined, name: string): T {
  if (value === null || value === undefined) throw Error(`Jira response is missing ${name}`);
  return value;
}

export class JiraRest {
  private readonly client: ReturnType<typeof createCloudClient>;

  private readonly config: Config;
  constructor(config: Config, accessToken: string) {
    this.config = config;
    this.client = createCloudClient({
      auth: { type: "oauth2", accessToken, siteUrl: config.jiraUrl },
      fetch: (url, init) =>
        fetch(url, {
          ...init,
          signal: init.signal ?? AbortSignal.timeout(35000),
          redirect: "error",
        }),
    });
  }

  async whoami(): Promise<string> {
    return required(
      (await this.client.myself.getCurrentUser()).accountId,
      "current user accountId",
    );
  }

  async statuses(): Promise<string[]> {
    const rows = await this.client.workflowStatuses.getStatuses();
    return [...new Set(rows.map((status) => status.name).filter((name): name is string => !!name))];
  }

  async discover(): Promise<
    Array<{
      id: string;
      key: string;
      fields: { project: { key: string }; summary: string; status: { name: string } };
    }>
  > {
    const jql =
      "project in (" +
      Object.keys(this.config.projects).join(",") +
      ") AND assignee = currentUser() ORDER BY key";
    const issues = [];
    let nextPageToken: string | undefined;
    do {
      const page = await this.client.issueSearch.searchIssuesPost({
        jql,
        fields,
        maxResults: 100,
        nextPageToken,
      });
      issues.push(...(page.issues ?? []));
      nextPageToken = page.nextPageToken ?? undefined;
    } while (nextPageToken);
    return issues.map((item) => {
      const values = required(item.fields, "issue fields");
      const project = required(values.project, "issue project");
      const status = required(values.status, "issue status");
      return {
        id: String(item.id ?? ""),
        key: required(item.key, "issue key"),
        fields: {
          project: { key: required(project.key, "issue project key") },
          summary: required(values.summary, "issue summary"),
          status: { name: required(status.name, "issue status name") },
        },
      };
    });
  }

  async issue(key: string): Promise<TrackerIssue> {
    const item = await this.client.issues.getIssue({ issueIdOrKey: key, fields });
    const comments = [];
    let startAt = 0;
    for (;;) {
      const page = await this.client.issueComments.getComments({
        issueIdOrKey: key,
        startAt,
        maxResults: 100,
      });
      const rows = page.comments ?? [];
      for (const row of rows) {
        const body: unknown = row.body;
        comments.push({
          id: required(row.id, "comment id"),
          ...(row.author?.accountId ? { actor: row.author.accountId } : {}),
          body: typeof body === "string" ? body.trim() : plain(body).trim(),
        });
      }
      startAt += rows.length;
      if (!rows.length || startAt >= (page.total ?? startAt + rows.length)) break;
    }
    const values = required(item.fields, "issue fields");
    const project = required(values.project, "issue project");
    const status = required(values.status, "issue status");
    return {
      key,
      summary: required(values.summary, "issue summary"),
      project: required(project.key, "issue project key"),
      status: required(status.name, "issue status name"),
      assignee: values.assignee?.accountId,
      reporter: values.reporter?.accountId,
      description:
        typeof values.description === "string" ? values.description : plain(values.description),
      url: this.config.jiraUrl + "/browse/" + key,
      comments,
    };
  }

  post(key: string, body: string) {
    return this.client.issueComments.addComment({
      issueIdOrKey: key,
      body: {
        type: "doc",
        version: 1,
        content: body.split("\n").map((line) => ({
          type: "paragraph",
          content: line ? [{ type: "text", text: line }] : [],
        })),
      },
    });
  }
}
