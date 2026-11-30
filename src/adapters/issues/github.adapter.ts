import { Octokit } from "@octokit/rest";
import { pull } from "./issue-tracker.schema.ts";
import { command } from "../runtime/process.ts";

const commentFields = "id body author {login __typename} authorAssociation";
export class Github {
  login: string;
  host: string;
  constructor(host = "github.com") { this.host = host; }
  private client?: Octokit;

  private sdk() {
    if (this.client) return this.client;
    const host = this.host.toLowerCase();
    const baseUrl = host === "github.com"
      ? "https://api.github.com"
      : host.endsWith(".ghe.com")
        ? "https://api." + host
        : "https://" + host + "/api/v3";
    this.client = new Octokit({
      baseUrl,
      request: {
        fetch: async (input, init) => {
          if (new URL(String(input)).origin !== new URL(baseUrl).origin) {
            throw Error("GitHub request left the configured API host");
          }
          const headers = new Headers(init?.headers);
          headers.set("authorization", "token " + await this.token());
          return fetch(input, { ...init, headers, redirect: "error", signal: init?.signal ?? AbortSignal.timeout(35000) });
        },
      },
    });
    return this.client;
  }

  private async token() {
    const result = await command("gh", ["auth", "token", "--hostname", this.host], {
      timeout: 15000,
      sensitive: true,
      allow: [0, 1],
    });
    if (result.code !== 0 || !result.out) {
      throw Error("GitHub authentication required. Run gh auth login --hostname " + this.host);
    }
    return result.out;
  }

  async api(path: string, input?: Record<string, unknown>, query?: Record<string, string>) {
    const { data } = await this.sdk().request((input ? "POST /" : "GET /") + path, {
      ...input,
      ...query,
    });
    return data;
  }
  async init() {
    this.login = (await this.api("user")).login;
  }
  async gql(query: string, vars: Record<string, unknown>): Promise<any> {
    return this.sdk().graphql(query, vars);
  }
  async pages(endpoint: string, field?: string) {
    const [path, query] = endpoint.split("?", 2);
    const rows = [];
    for await (const { data } of this.sdk().paginate.iterator("GET /" + path, Object.fromEntries(new URLSearchParams(query)))) {
      rows.push(...(Array.isArray(data) ? data : data[field]));
    }
    return rows;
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
    const result = await this.api("repos/" + job.repo + "/pulls", undefined, {
      state: "all",
      head: job.repo.split("/")[0] + ":" + job.branch,
      base: job.base,
    });
    return result.find(
      (p) =>
        p.head.ref === job.branch &&
        p.head.repo?.full_name.toLowerCase() === job.repo.toLowerCase(),
    );
  }
  async open(job, title, body) {
    const existing = await this.existing(job);
    if (existing) return existing.number;
    const pr = await this.api("repos/" + job.repo + "/pulls", {
      head: job.branch,
      base: job.base,
      title,
      body,
      draft: true,
    });
    return pr.number;
  }
  async ready(job, reviewers = []) {
    const path = "repos/" + job.repo + "/pulls/" + job.pr;
    const pr = await this.api(path);
    if (pr.state !== "open") return;
    if (pr.draft) {
      await this.gql(
        "mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{id}}}",
        { id: pr.node_id },
      );
    }
    if (reviewers.length) {
      const [requested, submitted] = await Promise.all([
        this.api(path + "/requested_reviewers"),
        this.pages(path + "/reviews?per_page=100"),
      ]);
      const known = new Set([
        this.login,
        ...requested.users.map((u) => u.login),
        ...submitted.map((r) => r.user?.login),
      ]);
      const missing = reviewers.filter((name) => !known.has(name));
      if (missing.length)
        await this.api(path + "/requested_reviewers", {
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
    return this.api("repos/" + job.repo + "/issues/" + job.pr + "/comments", {
      body,
    });
  }
}
