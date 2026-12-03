import { Octokit } from "@octokit/rest";
import { pull } from "./issue-tracker.schema.ts";
import { command } from "#/src/adapters/runtime/process.ts";
import type { WorkstreamState } from "#/src/domain/model.ts";
import type { PullRequests } from "#/src/application/ports/workflow.ts";
import { z } from "zod";

const commentFields = "id body author {login __typename} authorAssociation";
const gqlComment = z.object({
  id: z.string(),
  body: z.string(),
  author: z.object({ login: z.string(), __typename: z.string() }).nullable(),
  authorAssociation: z.string().optional(),
  diffHunk: z.string().optional(),
});
const pageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });
const gqlThread = z.object({
  id: z.string(),
  isResolved: z.boolean(),
  isOutdated: z.boolean(),
  path: z.string().nullable(),
  line: z.number().nullable(),
  comments: z.object({ nodes: z.array(gqlComment), pageInfo }),
});
const threadPage = z.object({ nodes: z.array(gqlThread), pageInfo });
const prHeadSchema = z.object({
  repository: z.object({
    pullRequest: z
      .object({
        state: z.enum(["OPEN", "CLOSED", "MERGED"]),
        headRefOid: z.string(),
        headRefName: z.string(),
        baseRefName: z.string(),
        headRepository: z.object({ nameWithOwner: z.string() }).nullable(),
        mergeable: z.enum(["MERGEABLE", "UNKNOWN", "CONFLICTING"]),
        url: z.string(),
      })
      .nullable(),
  }),
});
const apiComment = z.object({
  id: z.number(),
  body: z.string().nullable(),
  user: z.object({ login: z.string(), type: z.string() }).nullable(),
  author_association: z.string().optional(),
  state: z.string().optional(),
});
const checkRun = z.object({
  name: z.string(),
  id: z.number(),
  html_url: z.string(),
  conclusion: z.string().nullable(),
  output: z.object({ summary: z.string().nullable() }).nullable(),
});
const statusCheck = z.object({
  context: z.string(),
  id: z.number(),
  target_url: z.string().nullable(),
  state: z.string(),
  description: z.string().nullable(),
});
const existingPr = z.object({
  number: z.number(),
  head: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }).nullable() }),
});
const openedPr = z.object({ number: z.number() });
const checkResponse = z.object({ state: z.string(), draft: z.boolean(), node_id: z.string() });
const requestedReviewers = z.object({ users: z.array(z.object({ login: z.string() })) });
export class Github {
  login = "";
  host: string;
  constructor(host = "github.com") {
    this.host = host;
  }
  private client?: Octokit;

  private sdk() {
    if (this.client) return this.client;
    const host = this.host.toLowerCase();
    const baseUrl =
      host === "github.com"
        ? "https://api.github.com"
        : host.endsWith(".ghe.com")
          ? "https://api." + host
          : "https://" + host + "/api/v3";
    this.client = new Octokit({
      baseUrl,
      request: {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          if (new URL(String(input)).origin !== new URL(baseUrl).origin) {
            throw Error("GitHub request left the configured API host");
          }
          const headers = new Headers(init?.headers);
          headers.set("authorization", "token " + (await this.token()));
          return fetch(input, {
            ...init,
            headers,
            redirect: "error",
            signal: init?.signal ?? AbortSignal.timeout(35000),
          });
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

  async api(
    path: string,
    input?: Record<string, unknown>,
    query?: Record<string, string>,
  ): Promise<unknown> {
    const { data } = await this.sdk().request((input ? "POST /" : "GET /") + path, {
      ...input,
      ...query,
    });
    return data;
  }
  async init(): Promise<void> {
    this.login = z.object({ login: z.string() }).parse(await this.api("user")).login;
  }
  async gql(query: string, vars: Record<string, unknown>): Promise<unknown> {
    return this.sdk().graphql(query, vars);
  }
  async pages(endpoint: string, field?: string): Promise<unknown[]> {
    const [path, query] = endpoint.split("?", 2);
    const rows = [];
    for await (const { data } of this.sdk().paginate.iterator(
      "GET /" + path,
      Object.fromEntries(new URLSearchParams(query)),
    )) {
      const record = z.looseObject({}).parse(data);
      const values: unknown = Array.isArray(data) ? data : field ? record[field] : undefined;
      if (!Array.isArray(values)) throw Error("GitHub returned an invalid page");
      rows.push(...values);
    }
    return rows;
  }
  async pr(job: WorkstreamState): Promise<Awaited<ReturnType<PullRequests["pr"]>>> {
    const [owner, name] = job.repo.split("/");
    const vars = {
      owner,
      name,
      n: job.pr,
    };
    const root = "repository(owner:$owner,name:$name){pullRequest(number:$n)";
    const head = prHeadSchema.parse(
      await this.gql(
        "query($owner:String!,$name:String!,$n:Int!){" +
          root +
          "{state headRefOid headRefName baseRefName headRepository{nameWithOwner} mergeable url}}}",
        vars,
      ),
    );
    const pr = head.repository.pullRequest;
    if (!pr) throw Error("Pull request missing");
    if (pr.state !== "OPEN") return pull.parse(pr);
    const openPr = pull.parse({ ...pr, general: [], threads: [] });
    if (
      pr.headRefName !== job.branch ||
      pr.headRepository?.nameWithOwner.toLowerCase() !== job.repo.toLowerCase() ||
      pr.baseRefName !== job.base
    )
      throw Error("PR branch or repository changed");
    const pageInfoQuery = "pageInfo{hasNextPage endCursor}";
    const list = async <T>(
      query: string,
      extract: (data: unknown) => { nodes: T[]; pageInfo: z.infer<typeof pageInfo> },
      args: Record<string, unknown>,
    ): Promise<T[]> => {
      let after: string | null = null;
      const items = [];
      do {
        const page: { nodes: T[]; pageInfo: z.infer<typeof pageInfo> } = extract(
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
    const threads = await list<z.infer<typeof gqlThread>>(
      "query($owner:String!,$name:String!,$n:Int!,$after:String){" +
        root +
        "{reviewThreads(first:100,after:$after){nodes{id isResolved isOutdated path line comments(first:100){nodes{" +
        commentFields +
        " diffHunk} " +
        pageInfoQuery +
        "}} " +
        pageInfoQuery +
        "}}}}",
      (data) =>
        z
          .object({
            repository: z.object({ pullRequest: z.object({ reviewThreads: threadPage }) }),
          })
          .parse(data).repository.pullRequest.reviewThreads,
      vars,
    );
    for (const t of threads.filter((t) => !t.isResolved)) {
      if (t.comments.pageInfo.hasNextPage) {
        t.comments.nodes = await list(
          "query($id:ID!,$after:String){node(id:$id){...on PullRequestReviewThread{comments(first:100,after:$after){nodes{" +
            commentFields +
            " diffHunk} " +
            pageInfoQuery +
            "}}}}",
          (data) =>
            z
              .object({
                node: z.object({ comments: z.object({ nodes: z.array(gqlComment), pageInfo }) }),
              })
              .parse(data).node.comments,
          {
            id: t.id,
          },
        );
      }
    }
    const [commentsRaw, reviewsRaw] = await Promise.all([
      this.pages("repos/" + job.repo + "/issues/" + job.pr + "/comments?per_page=100"),
      this.pages("repos/" + job.repo + "/pulls/" + job.pr + "/reviews?per_page=100"),
    ]);
    const comments = z.array(apiComment).parse(commentsRaw);
    const reviews = z.array(apiComment).parse(reviewsRaw);
    const normal = (v: z.infer<typeof apiComment>) => ({
      id: String(v.id),
      body: v.body ?? "",
      actor: v.user?.login,
      type: v.user?.type,
      association: v.author_association,
    });
    const discussion = {
      ...openPr,
      general: [
        ...reviews
          .filter((r) => r.state !== "PENDING" && r.body?.trim())
          .map((r) => ({
            ...normal(r),
            id: "review-" + r.id,
            review: r.state,
          })),
        ...comments.map(normal),
      ],
      threads: threads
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
        })),
    };
    return pull.parse(discussion);
  }
  async failedChecks(job: WorkstreamState, sha: string): Promise<Array<{ name: string }>> {
    const route = "repos/" + job.repo + "/commits/" + sha;
    const [pages, status] = await Promise.all([
      this.pages(route + "/check-runs?filter=latest&per_page=100", "check_runs"),
      this.pages(route + "/statuses?per_page=100"),
    ]);
    const checkRuns = z.array(checkRun).parse(pages);
    const statuses = z.array(statusCheck).parse(status);
    const failures: Array<{ name: string; id: number; url: string | null; detail: string | null }> =
      checkRuns
        .filter((check) =>
          ["failure", "timed_out", "action_required", "startup_failure"].includes(
            check.conclusion ?? "",
          ),
        )
        .map((check) => ({
          name: check.name,
          id: check.id,
          url: check.html_url,
          detail: (check.output?.summary ?? "").slice(0, 2500),
        }));
    const seen = new Set();
    for (const s of statuses) {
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
  async existing(job: WorkstreamState): Promise<z.infer<typeof existingPr> | undefined> {
    const result = z.array(existingPr).parse(
      await this.api("repos/" + job.repo + "/pulls", undefined, {
        state: "all",
        head: job.repo.split("/")[0] + ":" + job.branch,
        base: job.base,
      }),
    );
    return result.find(
      (p) =>
        p.head.ref === job.branch &&
        p.head.repo?.full_name.toLowerCase() === job.repo.toLowerCase(),
    );
  }
  async open(job: WorkstreamState, title: string, body: string): Promise<number> {
    const existing = await this.existing(job);
    if (existing) return existing.number;
    const pr = openedPr.parse(
      await this.api("repos/" + job.repo + "/pulls", {
        head: job.branch,
        base: job.base,
        title,
        body,
        draft: true,
      }),
    );
    return pr.number;
  }
  async ready(job: WorkstreamState, reviewers: string[] = []): Promise<void> {
    const path = "repos/" + job.repo + "/pulls/" + job.pr;
    const pr = checkResponse.parse(await this.api(path));
    if (pr.state !== "open") return;
    if (pr.draft) {
      await this.gql(
        "mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{id}}}",
        { id: pr.node_id },
      );
    }
    if (reviewers.length) {
      const [requestedRaw, submittedRaw] = await Promise.all([
        this.api(path + "/requested_reviewers"),
        this.pages(path + "/reviews?per_page=100"),
      ]);
      const requested = requestedReviewers.parse(requestedRaw);
      const submitted = z.array(apiComment).parse(submittedRaw);
      const known = new Set([
        this.login,
        ...requested.users.map((user) => user.login),
        ...submitted.flatMap((review) => (review.user ? [review.user.login] : [])),
      ]);
      const missing = reviewers.filter((name) => !known.has(name));
      if (missing.length)
        await this.api(path + "/requested_reviewers", {
          reviewers: missing,
        });
    }
  }
  async reply(job: WorkstreamState, target: string, body: string): Promise<unknown> {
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
