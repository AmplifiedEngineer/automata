import type { Config } from "../configuration/schema.ts";
import type { Github } from "./github.adapter.ts";

export class GithubIssues {
  c: Config;
  api: Github;
  login: string;
  namespace: string;
  type = "github";
  constructor(c, api) {
    this.c = c;
    this.api = api;
    this.namespace = c.githubHost;
  }
  async currentUser() {
    return (this.login = (await this.api.api("user")).login);
  }
  location(key) {
    const split = key.lastIndexOf("-"),
      project = key.slice(0, split),
      number = key.slice(split + 1),
      p = this.c.projects[project];
    if (!p || !/^[1-9]\d*$/.test(number)) throw Error("Unknown GitHub issue");
    return { project, number, repo: p.issueRepo ?? p.repo };
  }
  url(key) {
    const { repo, number } = this.location(key);
    return "https://" + this.c.githubHost + "/" + repo + "/issues/" + number;
  }
  async discover() {
    const issues = [];
    for (const [project, p] of Object.entries(this.c.projects)) {
      const repo = p.issueRepo ?? p.repo,
        params = new URLSearchParams({
          assignee: this.login,
          state: "open",
          per_page: "100",
        });
      const rows = await this.api.pages("repos/" + repo + "/issues?" + params);
      for (const i of rows.filter((i) => !i.pull_request))
        issues.push({
          id: String(i.id),
          key: project + "-" + i.number,
          project,
          summary: i.title,
          url: i.html_url,
          status: i.labels?.some((label) => (typeof label === "string" ? label : label.name) === this.c.status) ? this.c.status : "Backlog",
        });
    }
    return issues;
  }
  async issue(key) {
    const { repo, number, project } = this.location(key),
      path = "repos/" + repo + "/issues/" + number;
    const [i, rows] = await Promise.all([
      this.api.api(path),
      this.api.pages(path + "/comments?per_page=100"),
    ]);
    if (i.pull_request) throw Error("Expected a GitHub issue");
    return {
      key,
      project,
      summary: i.title,
      description: i.body ?? "",
      url: i.html_url,
      reporter: i.user.login,
      assignee: i.assignees.some((u) => u.login === this.login) ? this.login : null,
      status: i.state === "open" ? (i.labels?.some((label) => (typeof label === "string" ? label : label.name) === this.c.status) ? this.c.status : "Backlog") : "Done",
      comments: rows.map((v) => ({ id: String(v.id), actor: v.user.login, body: v.body })),
    };
  }
  async post(key, body) {
    const { repo, number } = this.location(key);
    return this.api.api("repos/" + repo + "/issues/" + number + "/comments", {
      body,
    });
  }
}
