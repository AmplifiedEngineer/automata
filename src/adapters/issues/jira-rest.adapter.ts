import { createCloudClient } from "jira.js";
import type { Config } from "../configuration/schema.ts";
import { fields, plain } from "./jira-cli.adapter.ts";

export class JiraRest {
  private readonly client: ReturnType<typeof createCloudClient>;

  constructor(private readonly config: Config, accessToken: string) {
    this.client = createCloudClient({
      auth: { type: "oauth2", accessToken, siteUrl: config.jiraUrl },
      fetch: (url, init) => fetch(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(35000),
        redirect: "error",
      }),
    });
  }

  async whoami() {
    return (await this.client.myself.getCurrentUser()).accountId;
  }

  async discover() {
    const jql = "project in (" + Object.keys(this.config.projects).join(",") +
      ") AND assignee = currentUser() ORDER BY key";
    const issues = [];
    let nextPageToken: string | undefined;
    do {
      const page = await this.client.issueSearch.searchIssuesPost({
        jql, fields, maxResults: 100, nextPageToken,
      });
      issues.push(...(page.issues ?? []));
      nextPageToken = page.nextPageToken;
    } while (nextPageToken);
    return issues;
  }

  async issue(key: string) {
    const item = await this.client.issues.getIssue({ issueIdOrKey: key, fields });
    const comments = [];
    let startAt = 0;
    for (;;) {
      const page = await this.client.issueComments.getComments({
        issueIdOrKey: key, startAt, maxResults: 100,
      });
      const rows = page.comments ?? [];
      for (const row of rows) {
        const body: unknown = row.body;
        comments.push({
          id: row.id,
          actor: row.author?.accountId,
          body: typeof body === "string" ? body.trim() : plain(body).trim(),
        });
      }
      startAt += rows.length;
      if (!rows.length || startAt >= page.total) break;
    }
    const values = item.fields;
    return {
      key,
      summary: values.summary,
      project: values.project.key,
      status: values.status.name,
      assignee: values.assignee?.accountId,
      reporter: values.reporter?.accountId,
      description: typeof values.description === "string" ? values.description : plain(values.description),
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
