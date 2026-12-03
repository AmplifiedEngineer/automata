import type { Config } from "#/src/adapters/configuration/schema.ts";
import type { Github } from "./github.adapter.ts";
import type { DiscoveredIssue, TrackerIssue } from "#/src/application/ports/issue-tracker.ts";
import { z } from "zod";

const ghIssue = z.object({
  id: z.number(),
  number: z.number(),
  title: z.string(),
  html_url: z.string(),
  body: z.string().nullable().optional(),
  state: z.string(),
  pull_request: z.unknown().optional(),
  user: z.object({ login: z.string() }).nullable(),
  assignees: z.array(z.object({ login: z.string() })),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])).optional(),
});
const ghComment = z.object({
  id: z.number(),
  body: z.string().nullable(),
  user: z.object({ login: z.string() }).nullable(),
});

export class GithubIssues {
  c: Config;
  api: Github;
  login = "";
  namespace: string;
  type = "github";
  constructor(c: Config, api: Github) {
    this.c = c;
    this.api = api;
    this.namespace = c.githubHost;
  }
  async currentUser() {
    return (this.login = z.object({ login: z.string() }).parse(await this.api.api("user")).login);
  }
  async statuses(project: string) {
    const p = this.c.projects[project];
    if (!p) return [];
    const repo = p.issueRepo ?? p.repo;
    const labels = z
      .array(z.union([z.string(), z.object({ name: z.string() })]))
      .parse(await this.api.pages("repos/" + repo + "/labels?per_page=100"))
      .map((label) => (typeof label === "string" ? label : label.name));
    return [...new Set(["Open", "Closed", ...labels])];
  }
  location(key: string): { project: string; number: string; repo: string } {
    const split = key.lastIndexOf("-"),
      project = key.slice(0, split),
      number = key.slice(split + 1),
      p = this.c.projects[project];
    if (!p || !/^[1-9]\d*$/.test(number)) throw Error("Unknown GitHub issue");
    return { project, number, repo: p.issueRepo ?? p.repo };
  }
  url(key: string): string {
    const { repo, number } = this.location(key);
    return "https://" + this.c.githubHost + "/" + repo + "/issues/" + number;
  }
  async discover(): Promise<DiscoveredIssue[]> {
    const issues: DiscoveredIssue[] = [];
    for (const [project, p] of Object.entries(this.c.projects)) {
      const repo = p.issueRepo ?? p.repo,
        params = new URLSearchParams({
          assignee: this.login,
          state: "open",
          per_page: "100",
        });
      const rows = z
        .array(ghIssue)
        .parse(await this.api.pages("repos/" + repo + "/issues?" + params));
      for (const i of rows.filter((i) => !i.pull_request))
        issues.push({
          id: String(i.id),
          key: project + "-" + i.number,
          project,
          summary: i.title,
          url: i.html_url,
          status: i.labels?.some(
            (label) => (typeof label === "string" ? label : label.name) === this.c.status,
          )
            ? this.c.status
            : "Backlog",
        });
    }
    return issues;
  }
  async issue(key: string): Promise<TrackerIssue> {
    const { repo, number, project } = this.location(key),
      path = "repos/" + repo + "/issues/" + number;
    const [i, rows] = await Promise.all([
      this.api.api(path),
      this.api.pages(path + "/comments?per_page=100"),
    ]);
    const issue = ghIssue.parse(i);
    const comments = z.array(ghComment).parse(rows);
    if (issue.pull_request) throw Error("Expected a GitHub issue");
    return {
      key,
      project,
      summary: issue.title,
      description: issue.body ?? "",
      url: issue.html_url,
      reporter: issue.user?.login ?? null,
      assignee: issue.assignees.some((u) => u.login === this.login) ? this.login : null,
      status:
        issue.state === "open"
          ? issue.labels?.some(
              (label) => (typeof label === "string" ? label : label.name) === this.c.status,
            )
            ? this.c.status
            : "Backlog"
          : "Done",
      comments: comments.map((v) => ({
        id: String(v.id),
        actor: v.user?.login,
        body: v.body ?? "",
      })),
    };
  }
  async post(key: string, body: string): Promise<unknown> {
    const { repo, number } = this.location(key);
    return this.api.api("repos/" + repo + "/issues/" + number + "/comments", {
      body,
    });
  }
}
