import type { Config } from "../configuration/schema.ts";
import { command } from "../runtime/process.ts";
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
