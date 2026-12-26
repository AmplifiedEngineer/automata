import { LinearClient, type LinearDocument, type WorkflowState } from "@linear/sdk";
import type { Config } from "#/src/adapters/configuration/schema.ts";

function linearFetch(url: string, init: RequestInit) {
  return fetch(url, {
    ...init,
    redirect: "error",
    signal: init.signal ?? AbortSignal.timeout(35000),
  });
}

export class Linear {
  readonly type = "linear";
  namespace = "";
  private user = "";

  private readonly config: Config;
  private client?: LinearClient;
  constructor(config: Config, client?: LinearClient) {
    this.config = config;
    this.client = client;
  }

  private sdk() {
    if (this.client) return this.client;
    const apiKey = process.env.LINEAR_API_KEY?.trim();
    if (!apiKey) throw Error("Set LINEAR_API_KEY");
    const options = { apiKey, fetch: linearFetch };
    this.client = new LinearClient(options);
    return this.client;
  }

  async currentUser() {
    const client = this.sdk();
    const [viewer, organization] = await Promise.all([client.viewer, client.organization]);
    this.namespace = "linear/" + organization.id;
    this.user = viewer.id;
    return this.user;
  }

  async statuses(project: string) {
    const teams = await this.sdk().teams({ first: 100 });
    const team = teams.nodes.find((candidate) => candidate.key === project);
    if (!team) return [];
    const connection = await team.states({ first: 100 });
    return [...new Set(connection.nodes.map((state) => state.name))];
  }

  async discover() {
    const client = this.sdk();
    const filter: LinearDocument.IssueFilter = {
      assignee: { id: { eq: this.user ?? (await this.currentUser()) } },
      team: { key: { in: Object.keys(this.config.projects) } },
    };
    const states = new Map<string, WorkflowState>();
    const issues = [];
    let after: string | undefined;
    do {
      const page = await client.issues({ filter, after, first: 100 });
      for (const issue of page.nodes) {
        let state = issue.stateId ? states.get(issue.stateId) : undefined;
        if (!state) {
          state = await issue.state;
          if (state && issue.stateId) states.set(issue.stateId, state);
        }
        issues.push({
          id: issue.id,
          key: issue.identifier,
          project: issue.identifier.slice(0, issue.identifier.lastIndexOf("-")),
          summary: issue.title,
          url: issue.url,
          status: state?.name ?? undefined,
        });
      }
      after = page.pageInfo.hasNextPage ? (page.pageInfo.endCursor ?? undefined) : undefined;
    } while (after);
    return issues;
  }

  async issue(key: string) {
    const issue = await this.sdk().issue(key);
    const state = await issue.state;
    const comments = [];
    let after: string | undefined;
    do {
      const page = await issue.comments({ after, first: 100 });
      for (const comment of page.nodes) {
        comments.push({
          id: comment.id,
          ...(comment.userId ? { actor: comment.userId } : {}),
          body: comment.body,
        });
      }
      after = page.pageInfo.hasNextPage ? (page.pageInfo.endCursor ?? undefined) : undefined;
    } while (after);
    return {
      key,
      project: issue.identifier.slice(0, issue.identifier.lastIndexOf("-")),
      summary: issue.title,
      description: issue.description ?? "",
      status: state?.name ?? null,
      url: issue.url,
      assignee: issue.assigneeId ?? undefined,
      reporter: issue.creatorId ?? undefined,
      comments,
    };
  }

  async post(key: string, body: string) {
    const client = this.sdk();
    const issue = await client.issue(key);
    const result = await client.createComment({ issueId: issue.id, body });
    if (!result.success) throw Error("Linear could not create the comment");
    return result.comment;
  }
}
