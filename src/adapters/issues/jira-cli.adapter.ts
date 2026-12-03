import type { Config } from "#/src/adapters/configuration/schema.ts";
import { command } from "#/src/adapters/runtime/process.ts";
import { z } from "zod";

export const fields = ["summary", "description", "assignee", "reporter", "status", "project"];
type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
const get = (value: unknown, key: string): unknown => object(value)[key];
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
function cliError(error: unknown): { code?: string; message: string } {
  if (error instanceof Error)
    return {
      ...("code" in error && typeof error.code === "string" ? { code: error.code } : {}),
      message: error.message,
    };
  return { message: String(error) };
}
export function plain(node: unknown): string {
  if (!node) return "";
  if (Array.isArray(node)) return node.map(plain).join("");
  const value = object(node);
  if (value.type === "text") {
    const marks = Array.isArray(value.marks) ? value.marks.map(object) : [];
    return (
      (str(value.text) ?? "") +
      marks
        .filter((m) => m.type === "link")
        .map((m) => " (" + String(get(m.attrs, "href") ?? "") + ")")
        .join("")
    );
  }
  if (value.type === "hardBreak") return "\n";
  const type = str(value.type) ?? "";
  return (
    plain(value.content) +
    (["paragraph", "heading", "listItem", "codeBlock"].includes(type) ? "\n" : "")
  );
}
export class Jira {
  c: Config;
  constructor(c: Config) {
    this.c = c;
  }
  async invoke(twgArgs: string[], acliArgs: string[]) {
    try {
      const result = await command(
        "twg",
        [...twgArgs, "--output", "json", "--output-summary", "none"],
        { timeout: 35000 },
      );
      return { source: "twg", value: JSON.parse(result.out || "null") };
    } catch (cause: unknown) {
      const error = cliError(cause);
      const unavailable = error?.code === "ENOENT";
      const unauthenticated =
        /AUTH_EXPIRED|not authenticated|not logged in|authentication required|auth(?:entication)? (?:has )?expired|run `?twg login|login required|no active session|unknown flag|unknown command|unrecognized subcommand|flag provided but not defined/i.test(
          String(error?.message),
        );
      if (!unavailable && !unauthenticated) throw error;
      try {
        const result = await command("acli", acliArgs, { timeout: 35000 });
        return { source: "acli", value: JSON.parse(result.out || "null") };
      } catch (cause: unknown) {
        const fallback = cliError(cause);
        if (fallback?.code === "ENOENT")
          throw Error(
            "Install and authenticate TWG CLI (`twg login`) or ACLI (`acli jira auth login --web`).",
          );
        throw fallback;
      }
    }
  }
  rows(value: unknown) {
    const parsed = z.unknown().parse(value);
    const top = object(parsed);
    const root = top.data ?? top.result ?? parsed;
    const record = object(root);
    const rows = Array.isArray(root)
      ? root
      : (record.issues ?? record.items ?? record.workitems ?? record.comments ?? record.values);
    if (!Array.isArray(rows)) throw Error("Jira CLI returned an unexpected issue list.");
    return rows;
  }
  async whoami() {
    let value: unknown;
    try {
      const result = await command(
        "twg",
        ["whoami", "--output", "json", "--output-summary", "none"],
        { timeout: 35000 },
      );
      value = JSON.parse(result.out || "null");
    } catch (cause: unknown) {
      const error = cliError(cause);
      const unavailable = error?.code === "ENOENT";
      const unauthenticated =
        /AUTH_EXPIRED|not authenticated|not logged in|authentication required|auth(?:entication)? (?:has )?expired|run `?twg login|login required|no active session/i.test(
          String(error?.message),
        );
      if (!unavailable && !unauthenticated && !(error instanceof SyntaxError)) throw error;
    }
    if (value) {
      const parsed = z.unknown().parse(value);
      const record = object(parsed);
      const root = object(record.data ?? record.user ?? parsed);
      const id = root.accountId ?? root.account_id ?? get(root.user, "accountId");
      if (typeof id === "string" && id) return id;
    }
    // ACLI's auth status is text-only. Resolve the account ID through a self-assigned Jira work item.
    let raw: string;
    try {
      raw = (
        await command(
          "acli",
          [
            "jira",
            "workitem",
            "search",
            "--jql",
            "assignee = currentUser() ORDER BY updated DESC",
            "--fields",
            "assignee",
            "--limit",
            "1",
            "--json",
          ],
          { timeout: 35000 },
        )
      ).out;
    } catch (cause: unknown) {
      const error = cliError(cause);
      if (error?.code === "ENOENT")
        throw Error(
          "Install and authenticate TWG CLI (`twg login`) or ACLI (`acli jira auth login --web`).",
        );
      throw error;
    }
    const first = object(this.rows(JSON.parse(raw || "null"))[0]);
    const id =
      get(get(get(first, "fields"), "assignee"), "accountId") ??
      get(get(first, "assignee"), "accountId");
    if (typeof id !== "string" || !id)
      throw Error(
        "Could not resolve the Jira account ID. Authenticate TWG CLI or ACLI and ensure at least one Jira work item is assigned to you.",
      );
    return id;
  }
  issueShape(
    input: unknown,
    comments: unknown[] = [],
  ): {
    id: string;
    key: string;
    fields: {
      summary: string;
      description: unknown;
      project: { key: string };
      status: { name: string };
      assignee: unknown;
      reporter: unknown;
      comments: Array<{ id: string; actor?: string; body: string }>;
    };
  } {
    const issue = object(input);
    const fields = object(issue.fields ?? issue);
    const statusValue = fields.status ?? issue.status;
    const status = get(statusValue, "name") ?? statusValue;
    const commentsRoot = object(fields.comment).comments ?? issue.comments ?? [];
    const suppliedComments: unknown = comments.length ? comments : commentsRoot;
    const commentsRecord = object(suppliedComments);
    const commentRows: unknown[] = Array.isArray(suppliedComments)
      ? suppliedComments
      : Array.isArray(commentsRecord.comments)
        ? commentsRecord.comments
        : Array.isArray(commentsRecord.nodes)
          ? commentsRecord.nodes
          : [];
    const normalizedComments = commentRows.map((row) => {
      const value = object(row);
      const actor =
        str(get(value.author, "accountId")) ??
        str(get(value.author, "id")) ??
        str(get(value.actor, "accountId"));
      return {
        id: String(value.id ?? value.commentId ?? ""),
        ...(actor ? { actor } : {}),
        body: typeof value.body === "string" ? value.body : plain(value.body),
      };
    });
    return {
      id: String(issue.id ?? issue.key ?? fields.key ?? ""),
      key: String(issue.key ?? issue.workItemKey ?? fields.key ?? fields.workItemKey ?? ""),
      fields: {
        summary: str(fields.summary ?? issue.summary ?? issue.title) ?? "",
        description: fields.description ?? issue.description ?? "",
        project: {
          key:
            str(
              get(fields.project, "key") ??
                issue.projectKey ??
                (typeof issue.project === "string" ? issue.project : get(issue.project, "key")),
            ) ?? "",
        },
        status: { name: typeof status === "string" ? status : "" },
        assignee: fields.assignee ?? issue.assignee ?? null,
        reporter: fields.reporter ?? issue.reporter ?? null,
        comments: normalizedComments,
      },
    };
  }
  async discover() {
    const jql =
      "project in (" +
      Object.keys(this.c.projects).join(",") +
      ") AND assignee = currentUser() ORDER BY key";
    const { value } = await this.invoke(
      ["jira", "workitem", "query", "--jql", jql, "--fields", fields.join(","), "--limit", "100"],
      [
        "jira",
        "workitem",
        "search",
        "--jql",
        jql,
        "--fields",
        fields.join(","),
        "--limit",
        "100",
        "--json",
      ],
    );
    return this.rows(value).map((item) => this.issueShape(item));
  }
  async issue(key: string) {
    const { source, value } = await this.invoke(
      ["jira", "workitem", "get", key, "--full"],
      ["jira", "workitem", "view", key, "--json", "--fields", "*all"],
    );
    const data = object(value).data;
    const dataRecord = object(data);
    const raw = Array.isArray(data)
      ? data[0]
      : (dataRecord.workitem ?? dataRecord.issue ?? data ?? object(value).issue ?? value);
    if (!raw || typeof raw !== "object") throw Error("Jira CLI returned an unexpected work item.");
    const comments =
      source === "acli"
        ? this.rows(
            JSON.parse(
              (
                await command(
                  "acli",
                  ["jira", "workitem", "comment", "list", "--key", key, "--paginate", "--json"],
                  { timeout: 35000 },
                )
              ).out || "null",
            ),
          )
        : [];
    const shaped = this.issueShape(raw, comments);
    const f = shaped.fields;
    const commentRows = f.comments;
    const assignee = object(f.assignee);
    const reporter = object(f.reporter);
    return {
      key,
      summary: f.summary,
      description: typeof f.description === "string" ? f.description : plain(f.description),
      project: f.project.key,
      status: f.status.name,
      assignee: assignee.accountId ?? assignee.id,
      reporter: reporter.accountId ?? reporter.id,
      comments: commentRows.map((row) => {
        const v = object(row);
        const author = object(v.author);
        const actor = str(author.accountId) ?? str(author.id) ?? str(get(v.actor, "accountId"));
        return {
          id: String(v.id ?? v.commentId ?? ""),
          ...(actor ? { actor } : {}),
          body: typeof v.body === "string" ? v.body.trim() : plain(v.body).trim(),
        };
      }),
    };
  }
  async transition(
    key: string,
    status: string,
    expected: { assignee: string; source: string },
  ): Promise<void> {
    const issue = await this.issue(key);
    if (
      issue.assignee !== expected.assignee ||
      (issue.status !== expected.source && issue.status !== status)
    )
      throw Error("Jira ownership or status changed before transition");
    if (issue.status === status) return;
    await command(
      "acli",
      [
        "jira",
        "workitem",
        "transition",
        "--jql",
        "key = " +
          key +
          " AND assignee = " +
          JSON.stringify(expected.assignee) +
          " AND status = " +
          JSON.stringify(expected.source),
        "--status",
        status,
        "--yes",
        "--json",
      ],
      { timeout: 35000 },
    );
    const updated = await this.issue(key);
    if (updated.assignee !== expected.assignee || updated.status !== status)
      throw Error("Jira did not confirm transition to " + status);
  }
  async post(key: string, body: string): Promise<unknown> {
    const { value } = await this.invoke(
      ["jira", "workitem", "comment", "create", "--issue-id", key, "--body", body],
      ["jira", "workitem", "comment", "create", "--key", key, "--body", body, "--json"],
    );
    return object(value).data ?? value;
  }
}
