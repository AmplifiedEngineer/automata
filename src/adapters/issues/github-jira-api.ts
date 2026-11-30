import type { Config } from "../configuration/schema.ts";
import { pull } from "./schema.ts";
import { command, digest } from "../runtime/process.ts";

export const fields = ["summary", "description", "assignee", "reporter", "status", "project"];
export function plain(node) {
  if (!node) return "";
  if (Array.isArray(node)) return node.map(plain).join("");
  if (node.type === "text")
    return (
      node.text +
      (node.marks ?? [])
        .filter((m) => m.type === "link")
        .map((m) => " (" + m.attrs.href + ")")
        .join("")
    );
  if (node.type === "hardBreak") return "\n";
  return (
    plain(node.content) +
    (["paragraph", "heading", "listItem", "codeBlock"].includes(node.type) ? "\n" : "")
  );
}
export class Jira {
  c: Config;
  constructor(c) {
    this.c = c;
  }
  async api(path: string, body?: unknown) {
    const { JIRA_EMAIL: email, JIRA_API_TOKEN: token } = process.env;
    if (!email || !token) throw Error("Set JIRA_EMAIL and JIRA_API_TOKEN");
    const res = await fetch(new URL("/rest/api/3/" + path, this.c.jiraUrl), {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(35000),
      headers: {
        Authorization: "Basic " + Buffer.from(email + ":" + token).toString("base64"),
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: body && JSON.stringify(body),
    });
    if (!res.ok) throw Error("Jira " + path.split("?")[0] + " returned " + res.status);
    return res.json();
  }
  async discover() {
    const issues = [];
    let nextPageToken;
    const status = JSON.stringify(this.c.status);
    do {
      const page = await this.api("search/jql", {
        jql:
          "project in (" +
          Object.keys(this.c.projects).join(",") +
          ") AND assignee = currentUser() AND status = " +
          status +
          " ORDER BY key",
        fields,
        maxResults: 100,
        nextPageToken,
      });
      issues.push(...page.issues);
      nextPageToken = page.nextPageToken;
    } while (nextPageToken);
    return issues;
  }
  async issue(key) {
    const issue = await this.api("issue/" + key + "?fields=" + fields.join(","));
    const comments = [];
    for (let start = 0; ;) {
      const page = await this.api(
        "issue/" + key + "/comment?startAt=" + start + "&maxResults=100&orderBy=created",
      );
      comments.push(...page.comments);
      start += page.comments.length;
      if (start >= page.total || !page.comments.length) break;
    }
    return {
      key,
      summary: issue.fields.summary,
      description: plain(issue.fields.description),
      project: issue.fields.project.key,
      status: issue.fields.status.name,
      assignee: issue.fields.assignee?.accountId,
      reporter: issue.fields.reporter?.accountId,
      comments: comments.map((v) => ({
        id: v.id,
        actor: v.author?.accountId,
        body: plain(v.body).trim(),
      })),
    };
  }
  async post(key, body) {
    return this.api("issue/" + key + "/comment", {
      body: {
        type: "doc",
        version: 1,
        content: body.split("\n").map((line) => ({
          type: "paragraph",
          content: line
            ? [
                {
                  type: "text",
                  text: line,
                },
              ]
            : [],
        })),
      },
    });
  }
}

const commentFields = "id body author {login __typename} authorAssociation";
export class Github {
  login: string;
  async api(args: string[], input?: unknown) {
    const r = await command("gh", ["api", ...args], {
      input: input && JSON.stringify(input),
    });
    return JSON.parse(r.out || "null");
  }
  async init() {
    this.login = (await this.api(["user"])).login;
  }
  async gql(query, vars) {
    const data = await this.api(["graphql", "--input", "-"], {
      query,
      variables: vars,
    });
    if (data.errors) throw Error(JSON.stringify(data.errors));
    return data.data;
  }
  async pages(endpoint: string, field?: string) {
    const all = [];
    for (let n = 1; ; n++) {
      const response = await this.api([
        endpoint + (endpoint.includes("?") ? "&" : "?") + "page=" + n,
      ]);
      const items = field ? response[field] : response;
      all.push(...items);
      if (items.length < 100) return all;
    }
  }
  async pr(job) {
    const [owner, name] = job.repo.split("/");
    const vars = {
      owner,
      name,
      n: job.pr,
    };
    const root = "repository(owner:$owner,name:$name){pullRequest(number:$n)";
    const head = await this.gql(
      "query($owner:String!,$name:String!,$n:Int!){" +
        root +
        "{state headRefOid headRefName baseRefName headRepository{nameWithOwner} mergeable url}}}",
      vars,
    );
    const pr = head.repository.pullRequest;
    if (!pr) throw Error("Pull request missing");
    if (pr.state !== "OPEN") return pull.parse(pr);
    if (
      pr.headRefName !== job.branch ||
      pr.headRepository?.nameWithOwner.toLowerCase() !== job.repo.toLowerCase() ||
      pr.baseRefName !== job.base
    )
      throw Error("PR branch or repository changed");
    const pageInfo = "pageInfo{hasNextPage endCursor}";
    const list = async (query, extract, args) => {
      let after = null;
      const items = [];
      do {
        const page = extract(
          await this.gql(query, {
            ...args,
            after,
          }),
        );
        items.push(...page.nodes);
        after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
      } while (after);
      return items;
    };
    const threads = await list(
      "query($owner:String!,$name:String!,$n:Int!,$after:String){" +
        root +
        "{reviewThreads(first:100,after:$after){nodes{id isResolved isOutdated path line comments(first:100){nodes{" +
        commentFields +
        " diffHunk} " +
        pageInfo +
        "}} " +
        pageInfo +
        "}}}}",
      (d) => d.repository.pullRequest.reviewThreads,
      vars,
    );
    for (const t of threads.filter((t) => !t.isResolved)) {
      if (t.comments.pageInfo.hasNextPage) {
        t.comments.nodes = await list(
          "query($id:ID!,$after:String){node(id:$id){...on PullRequestReviewThread{comments(first:100,after:$after){nodes{" +
            commentFields +
            " diffHunk} " +
            pageInfo +
            "}}}}",
          (d) => d.node.comments,
          {
            id: t.id,
          },
        );
      }
    }
    const [comments, reviews] = await Promise.all([
      this.pages("repos/" + job.repo + "/issues/" + job.pr + "/comments?per_page=100"),
      this.pages("repos/" + job.repo + "/pulls/" + job.pr + "/reviews?per_page=100"),
    ]);
    const normal = (v) => ({
      id: String(v.id),
      body: v.body,
      actor: v.user?.login,
      type: v.user?.type,
      association: v.author_association,
    });
    pr.general = [
      ...reviews
        .filter((r) => r.state !== "PENDING" && r.body?.trim())
        .map((r) => ({
          ...normal(r),
          id: "review-" + r.id,
          review: r.state,
        })),
      ...comments.map(normal),
    ];
    pr.threads = threads
      .filter((t) => !t.isResolved)
      .map((t) => ({
        id: t.id,
        path: t.path,
        line: t.line,
        outdated: t.isOutdated,
        hunk: t.comments.nodes[0]?.diffHunk,
        comments: t.comments.nodes.map((v) => ({
          id: v.id,
          body: v.body,
          actor: v.author?.login,
          type: v.author?.__typename,
          association: v.authorAssociation,
        })),
      }));
    return pull.parse(pr);
  }
  async failedChecks(job, sha) {
    const route = "repos/" + job.repo + "/commits/" + sha;
    const [pages, status] = await Promise.all([
      this.pages(route + "/check-runs?filter=latest&per_page=100", "check_runs"),
      this.pages(route + "/statuses?per_page=100"),
    ]);
    const failures = pages
      .filter((c) =>
        ["failure", "timed_out", "action_required", "startup_failure"].includes(c.conclusion),
      )
      .map((c) => ({
        name: c.name,
        id: c.id,
        url: c.html_url,
        detail: (c.output?.summary ?? "").slice(0, 2500),
      }));
    const seen = new Set();
    for (const s of status) {
      if (seen.has(s.context)) continue;
      seen.add(s.context);
      if (["failure", "error"].includes(s.state))
        failures.push({
          name: s.context,
          id: s.id,
          url: s.target_url,
          detail: s.description,
        });
    }
    return failures.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  }
  async existing(job) {
    const result = await this.api([
      "--method",
      "GET",
      "repos/" + job.repo + "/pulls",
      "-f",
      "state=all",
      "-f",
      "head=" + job.repo.split("/")[0] + ":" + job.branch,
      "-f",
      "base=" + job.base,
    ]);
    return result.find(
      (p) =>
        p.head.ref === job.branch &&
        p.head.repo?.full_name.toLowerCase() === job.repo.toLowerCase(),
    );
  }
  async open(job, title, body) {
    const existing = await this.existing(job);
    if (existing) return existing.number;
    const pr = await this.api(["repos/" + job.repo + "/pulls", "--input", "-"], {
      head: job.branch,
      base: job.base,
      title,
      body,
      draft: true,
    });
    return pr.number;
  }
  async ready(job, reviewers = []) {
    const r = await command("gh", [
      "pr",
      "view",
      String(job.pr),
      "--repo",
      job.repo,
      "--json",
      "isDraft,state",
    ]);
    const pr = JSON.parse(r.out);
    if (pr.state !== "OPEN") return;
    if (pr.isDraft) await command("gh", ["pr", "ready", String(job.pr), "--repo", job.repo]);
    if (reviewers.length) {
      const path = "repos/" + job.repo + "/pulls/" + job.pr;
      const [requested, submitted] = await Promise.all([
        this.api([path + "/requested_reviewers"]),
        this.pages(path + "/reviews?per_page=100"),
      ]);
      const known = new Set([
        this.login,
        ...requested.users.map((u) => u.login),
        ...submitted.map((r) => r.user?.login),
      ]);
      const missing = reviewers.filter((name) => !known.has(name));
      if (missing.length)
        await this.api([path + "/requested_reviewers", "--input", "-"], {
          reviewers: missing,
        });
    }
  }
  async reply(job, target, body) {
    if (target.startsWith("thread:")) {
      return this.gql(
        "mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}",
        {
          id: target.slice(7),
          body,
        },
      );
    }
    return this.api(["repos/" + job.repo + "/issues/" + job.pr + "/comments", "--input", "-"], {
      body,
    });
  }
}
