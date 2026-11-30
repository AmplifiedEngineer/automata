import type { Config } from "../configuration/schema.ts";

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
