import type { Config } from "../configuration/schema.ts";
import { pull } from "./schema.ts";
import { command, digest } from "../runtime/process.ts";
import { z } from "zod";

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
  async invoke(twgArgs: string[], acliArgs: string[]) {
    try {
      const result = await command("twg", [...twgArgs, "--output", "json", "--output-summary", "none"], { timeout: 35000 });
      return { source: "twg", value: JSON.parse(result.out || "null") };
    } catch (error) {
      const unavailable = error?.code === "ENOENT";
      const unauthenticated = /AUTH_EXPIRED|not authenticated|not logged in|authentication required|auth(?:entication)? (?:has )?expired|run `?twg login|login required|no active session|unknown flag|unknown command|unrecognized subcommand|flag provided but not defined/i.test(String(error?.message));
      if (!unavailable && !unauthenticated) throw error;
      try {
        const result = await command("acli", acliArgs, { timeout: 35000 });
        return { source: "acli", value: JSON.parse(result.out || "null") };
      } catch (fallback) {
        if (fallback?.code === "ENOENT")
          throw Error("Install and authenticate TWG CLI (`twg login`) or ACLI (`acli jira auth login --web`).");
        throw fallback;
      }
    }
  }
  rows(value: unknown) {
    const schema = z.unknown();
    const parsed = schema.parse(value) as any;
    const root = parsed?.data ?? parsed?.result ?? parsed;
    const rows = Array.isArray(root) ? root : root?.issues ?? root?.items ?? root?.workitems ?? root?.comments ?? root?.values;
    if (!Array.isArray(rows)) throw Error("Jira CLI returned an unexpected issue list.");
    return rows;
  }
  async whoami() {
    let value: any;
    try {
      const result = await command("twg", ["whoami", "--output", "json", "--output-summary", "none"], { timeout: 35000 });
      value = JSON.parse(result.out || "null");
    } catch (error) {
      const unavailable = error?.code === "ENOENT";
      const unauthenticated = /AUTH_EXPIRED|not authenticated|not logged in|authentication required|auth(?:entication)? (?:has )?expired|run `?twg login|login required|no active session/i.test(String(error?.message));
      if (!unavailable && !unauthenticated && !(error instanceof SyntaxError)) throw error;
    }
    if (value) {
      const parsed = z.unknown().parse(value) as any;
      const root = parsed?.data ?? parsed?.user ?? parsed;
      const id = root?.accountId ?? root?.account_id ?? root?.user?.accountId;
      if (typeof id === "string" && id) return id;
    }
    // ACLI's auth status is text-only. Resolve the account ID through a self-assigned Jira work item.
    let raw: string;
    try {
      raw = (await command("acli", ["jira", "workitem", "search", "--jql", "assignee = currentUser() ORDER BY updated DESC", "--fields", "assignee", "--limit", "1", "--json"], { timeout: 35000 })).out;
    } catch (error) {
      if (error?.code === "ENOENT") throw Error("Install and authenticate TWG CLI (`twg login`) or ACLI (`acli jira auth login --web`).");
      throw error;
    }
    const first = this.rows(JSON.parse(raw || "null"))[0];
    const id = first?.fields?.assignee?.accountId ?? first?.assignee?.accountId;
    if (typeof id !== "string" || !id) throw Error("Could not resolve the Jira account ID. Authenticate TWG CLI or ACLI and ensure at least one Jira work item is assigned to you.");
    return id;
  }
  issueShape(issue: any, comments: any[] = []) {
    const fields = issue?.fields ?? issue;
    const status = fields?.status?.name ?? fields?.status ?? issue?.status?.name ?? issue?.status;
    const suppliedComments = comments.length ? comments : fields?.comment?.comments ?? issue?.comments ?? [];
    const commentRows = Array.isArray(suppliedComments) ? suppliedComments : suppliedComments?.comments ?? suppliedComments?.nodes ?? [];
    return {
      id: String(issue?.id ?? issue?.key ?? fields?.key ?? ""),
      key: issue?.key ?? issue?.workItemKey ?? fields?.key ?? fields?.workItemKey,
      fields: {
        summary: fields?.summary ?? issue?.summary ?? issue?.title ?? "",
        description: fields?.description ?? issue?.description ?? "",
        project: { key: fields?.project?.key ?? issue?.projectKey ?? (typeof issue?.project === "string" ? issue.project : issue?.project?.key) ?? "" },
        status: { name: typeof status === "string" ? status : "" },
        assignee: fields?.assignee ?? issue?.assignee ?? null,
        reporter: fields?.reporter ?? issue?.reporter ?? null,
        comments: commentRows,
      },
    };
  }
  async discover() {
    const jql = "project in (" + Object.keys(this.c.projects).join(",") + ") AND assignee = currentUser() ORDER BY key";
    const { value } = await this.invoke(
      ["jira", "workitem", "query", "--jql", jql, "--fields", fields.join(","), "--limit", "100"],
      ["jira", "workitem", "search", "--jql", jql, "--fields", fields.join(","), "--limit", "100", "--json"],
    );
    return this.rows(value).map((item) => this.issueShape(item));
  }
  async issue(key) {
    const { source, value } = await this.invoke(
      ["jira", "workitem", "get", key, "--full"],
      ["jira", "workitem", "view", key, "--json", "--fields", "*all"],
    );
    const raw = (Array.isArray(value?.data) ? value.data[0] : value?.data?.workitem ?? value?.data?.issue ?? value?.data ?? value?.issue ?? value) as any;
    if (!raw || typeof raw !== "object") throw Error("Jira CLI returned an unexpected work item.");
    const comments = source === "acli"
      ? this.rows(JSON.parse((await command("acli", ["jira", "workitem", "comment", "list", "--key", key, "--paginate", "--json"], { timeout: 35000 })).out || "null"))
      : [];
    const shaped = this.issueShape(raw, comments);
    const f = shaped.fields;
    const commentRows = f.comments as any[];
    return {
      key,
      summary: f.summary,
      description: typeof f.description === "string" ? f.description : plain(f.description),
      project: f.project.key,
      status: f.status.name,
      assignee: f.assignee?.accountId ?? f.assignee?.id,
      reporter: f.reporter?.accountId ?? f.reporter?.id,
      comments: commentRows.map((v) => ({
        id: String(v.id ?? v.commentId ?? ""),
        actor: v.author?.accountId ?? v.author?.id ?? v.actor?.accountId,
        body: typeof v.body === "string" ? v.body.trim() : plain(v.body).trim(),
      })),
    };
  }
  async transition(key: string, status: string, expected: { assignee: string; source: string }) {
    const issue = await this.issue(key);
    if (issue.assignee !== expected.assignee || (issue.status !== expected.source && issue.status !== status))
      throw Error("Jira ownership or status changed before transition");
    if (issue.status === status) return;
    await command("acli", ["jira", "workitem", "transition", "--jql",
      "key = " + key + " AND assignee = " + JSON.stringify(expected.assignee) +
      " AND status = " + JSON.stringify(expected.source), "--status", status, "--yes", "--json"], { timeout: 35000 });
    const updated = await this.issue(key);
    if (updated.assignee !== expected.assignee || updated.status !== status)
      throw Error("Jira did not confirm transition to " + status);
  }
  async post(key, body) {
    const { value } = await this.invoke(
      ["jira", "workitem", "comment", "create", "--issue-id", key, "--body", body],
      ["jira", "workitem", "comment", "create", "--key", key, "--body", body, "--json"],
    );
    return (value as any)?.data ?? value;
  }
}

const commentFields = "id body author {login __typename} authorAssociation";
export class Github {
  login: string;
  host: string;
  constructor(host = "github.com") { this.host = host; }
  async api(args: string[], input?: unknown) {
    const r = await command("gh", ["api", ...args], {
      input: input && JSON.stringify(input),
      env: { ...process.env, GH_HOST: this.host },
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
    ], { env: { ...process.env, GH_HOST: this.host } });
    const pr = JSON.parse(r.out);
    if (pr.state !== "OPEN") return;
    if (pr.isDraft) await command("gh", ["pr", "ready", String(job.pr), "--repo", job.repo], { env: { ...process.env, GH_HOST: this.host } });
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
