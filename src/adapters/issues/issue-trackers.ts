import type { IssueTracker } from "../../application/ports/issue-tracker.ts";
import type { Github } from "./github-jira-api.ts";
import type { Config } from "../configuration/schema.ts";
import { z } from "zod";
import { parse, discovered, issue } from "./schema.ts";
import { text } from "../configuration/schema.ts";
import { ResultAsync } from "neverthrow";
import { match } from "ts-pattern";
import { Jira } from "./github-jira-api.ts";

export function createTracker(c: Config, github: Github): IssueTracker {
  const adapter = match(c.tracker.type)
    .with("jira", () => new JiraTracker(c))
    .with("github", () => new GithubIssues(c, github))
    .with("linear", () => new Linear(c))
    .exhaustive();
  return {
    get type() {
      return adapter.type;
    },
    get namespace() {
      return adapter.namespace;
    },
    currentUser: async () => parse(text, await adapter.currentUser(), "tracker identity"),
    ...(adapter instanceof JiraTracker ? { transition: adapter.transition.bind(adapter) } : {}),
    discover: async () => parse(discovered, await adapter.discover(), "tracker discovery"),
    issue: async (key) => parse(issue, await adapter.issue(key), "tracker issue"),
    post: async (key, body) => {
      const { id } = z
        .object({ id: z.union([z.string(), z.number()]) })
        .parse(await adapter.post(key, body));
      return { id };
    },
  };
}

// Preserve the operation that failed across the integration boundary.
export function identity(tracker: IssueTracker) {
  return ResultAsync.fromPromise(tracker.currentUser(), (cause) => ({
    operation: "identify tracker user",
    provider: tracker.type,
    cause,
  }));
}

class JiraTracker {
  api: Jira;
  namespace: string;
  type = "jira";
  constructor(c) {
    this.api = new Jira(c);
    this.namespace = c.jiraUrl;
  }
  async currentUser() {
    return this.api.whoami();
  }
  async discover() {
    return (await this.api.discover()).map((i) => ({
      id: i.id,
      key: i.key,
      project: i.fields.project.key,
      summary: i.fields.summary,
      url: this.url(i.key),
      status: i.fields.status.name,
    }));
  }
  async transition(key: string, status: string, expected: { assignee: string; source: string }) {
    await this.api.transition(key, status, expected);
  }
  url(key) {
    return this.namespace + "/browse/" + key;
  }
  async issue(key) {
    return { ...(await this.api.issue(key)), url: this.url(key) };
  }
  async post(key, body) {
    return this.api.post(key, body);
  }
}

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
    return (this.login = (await this.api.api(["user"])).login);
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
          status: i.labels.some((l) => l.name === this.c.status) ? this.c.status : "Backlog",
        });
    }
    return issues;
  }
  async issue(key) {
    const { repo, number, project } = this.location(key),
      path = "repos/" + repo + "/issues/" + number;
    const [i, rows] = await Promise.all([
      this.api.api([path]),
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
      status: i.state === "open" ? (i.labels.some((l) => l.name === this.c.status) ? this.c.status : "Backlog") : "Done",
      comments: rows.map((v) => ({ id: String(v.id), actor: v.user.login, body: v.body })),
    };
  }
  async post(key, body) {
    const { repo, number } = this.location(key);
    return this.api.api(["repos/" + repo + "/issues/" + number + "/comments", "--input", "-"], {
      body,
    });
  }
}

export class Linear {
  c: Config;
  namespace: string;
  user: string;
  type = "linear";
  constructor(c) {
    this.c = c;
  }
  async gql(query, variables = {}) {
    if (!process.env.LINEAR_API_KEY) throw Error("Set LINEAR_API_KEY");
    const res = await fetch("https://api.linear.app/graphql", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(35000),
      headers: { Authorization: process.env.LINEAR_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw Error("Linear returned HTTP " + res.status);
    const payload = await res.json();
    if (payload.errors?.length) throw Error("Linear: " + payload.errors[0].message);
    return payload.data;
  }
  async currentUser() {
    const { viewer } = await this.gql("{viewer{id organization{id}}}");
    this.namespace = "linear/" + viewer.organization.id;
    return (this.user = viewer.id);
  }
  async discover() {
    const issues = [];
    let after = null;
    do {
      const { issues: page } = await this.gql(
        "query($filter:IssueFilter!,$after:String){issues(first:100,after:$after,filter:$filter){nodes{id identifier title url state{name} team{key}} pageInfo{hasNextPage endCursor}}}",
        {
          after,
          filter: {
            assignee: { id: { eq: this.user } },
            team: { key: { in: Object.keys(this.c.projects) } },
          },
        },
      );
      issues.push(
        ...page.nodes.map((i) => ({
          id: i.id,
          key: i.identifier,
          summary: i.title,
          url: i.url,
          project: i.team.key,
          status: i.state?.name,
        })),
      );
      after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (after);
    return issues;
  }
  async issue(key) {
    let after = null,
      i;
    const comments = [];
    do {
      ({ issue: i } = await this.gql(
        "query($key:String!,$after:String){issue(id:$key){id identifier title description url team{key} state{name} assignee{id} creator{id} comments(first:100,after:$after){nodes{id body user{id}} pageInfo{hasNextPage endCursor}}}}",
        { key, after },
      ));
      comments.push(
        ...i.comments.nodes.map((v) => ({ id: v.id, actor: v.user?.id, body: v.body })),
      );
      after = i.comments.pageInfo.hasNextPage ? i.comments.pageInfo.endCursor : null;
    } while (after);
    return {
      key,
      project: i.team.key,
      summary: i.title,
      description: i.description ?? "",
      status: i.state.name,
      url: i.url,
      assignee: i.assignee?.id,
      reporter: i.creator?.id,
      comments,
    };
  }
  async post(key, body) {
    const { issue } = await this.gql("query($key:String!){issue(id:$key){id}}", { key });
    const { commentCreate } = await this.gql(
      "mutation($input:CommentCreateInput!){commentCreate(input:$input){success comment{id}}}",
      { input: { issueId: issue.id, body } },
    );
    if (!commentCreate.success) throw Error("Linear could not create the comment");
    return commentCreate.comment;
  }
}
