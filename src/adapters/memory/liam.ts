import { z } from "zod";
import { rpc } from "./schema.ts";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { Database as DatabaseSync } from "bun:sqlite";
import { join } from "node:path";
import { digest } from "#/src/adapters/runtime/process.ts";
import type { Config } from "#/src/adapters/configuration/schema.ts";
import type { Store } from "#/src/adapters/journal/sqlite-journal.ts";

const MCP_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const RPC_TIMEOUT_MS = 12000;
const MAX_CONTEXT = 16000;

export function repoScope(repo: string): string {
  // Escape underscores too so repo.name and repo_2ename remain distinct.
  const name = repo
    .toLowerCase()
    .replace(/[^a-z0-9/-]/g, (character) => "_" + character.charCodeAt(0).toString(16));
  return "ae/" + (name.length <= 197 ? name : digest(repo.toLowerCase()));
}

export class Liam {
  tenant: string;
  bin: string;
  stateDir: string;
  nextId: number;
  ready: Promise<void> | undefined;
  exporting: Promise<void> | undefined;
  child: ReturnType<typeof spawn> | null;
  pending: Map<string | number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>;
  constructor(config: Config) {
    this.tenant = config.tenant ?? "default";
    this.bin = config.liamBinary ?? "liamd";
    this.stateDir = config.stateDir;
    this.nextId = 0;
    this.pending = new Map();
    this.ready = undefined;
    this.exporting = undefined;
    this.child = null;
  }
  async connect() {
    if (this.ready) return this.ready;
    const env = Object.fromEntries(
      ["HOME", "PATH", "LANG", "LC_ALL", "TMPDIR", "LIAM_CONFIG", "XDG_CONFIG_HOME"]
        .filter((name) => process.env[name])
        .map((name) => [name, process.env[name]]),
    );
    const child = spawn(this.bin, ["proxy"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    let diagnostic = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (s) => {
      diagnostic = (diagnostic + s).slice(-1000);
    });
    const fail = (error: Error) => {
      if (this.child !== child) return;
      this.child = null;
      this.ready = undefined;
      for (const waiter of this.pending.values()) waiter.reject(error);
      this.pending.clear();
      child.kill();
    };
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.on("close", () => fail(Error("Liam proxy closed. " + diagnostic)));
    const lines = createInterface({
      input: child.stdout,
    });
    lines.on("line", (line) => {
      try {
        const msg = rpc.parse(JSON.parse(line));
        if (msg.id == null) return; // MCP notifications
        if (msg.method) {
          const reply =
            msg.method === "ping"
              ? {
                  result: {},
                }
              : {
                  error: {
                    code: -32601,
                    message: "Unsupported client method",
                  },
                };
          child.stdin.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              ...reply,
            }) + "\n",
          );
          return;
        }
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        this.pending.delete(msg.id);
        if (msg.error) waiter.reject(Error("Liam: " + msg.error.message));
        else waiter.resolve(msg.result);
      } catch (error) {
        fail(error instanceof Error ? error : Error(String(error)));
      }
    });
    this.ready = (async () => {
      const init = z.object({ protocolVersion: z.string() }).parse(
        await this.rpc("initialize", {
          protocolVersion: MCP_VERSIONS[0],
          capabilities: {},
          clientInfo: {
            name: "ae-automata",
            version: "0.4.0",
          },
        }),
      );
      if (!MCP_VERSIONS.includes(init.protocolVersion))
        throw Error("Unsupported Liam MCP protocol version");
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }) + "\n",
      );
      let cursor;
      const tools = [];
      do {
        const page = z
          .object({
            tools: z.array(
              z.object({
                name: z.string(),
                inputSchema: z.object({ properties: z.record(z.string(), z.unknown()).optional() }),
              }),
            ),
            nextCursor: z.string().optional(),
          })
          .parse(
            await this.rpc(
              "tools/list",
              cursor
                ? {
                    cursor,
                  }
                : {},
            ),
          );
        tools.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor);
      for (const [name, fields] of Object.entries({
        remember: ["kind", "label", "content", "scope", "subject"],
        recall: ["query", "scope", "k"],
      })) {
        const spec = tools.find((t) => t.name === name)?.inputSchema?.properties;
        if (!spec || fields.some((field) => !(field in spec)))
          throw Error(
            "Liam lacks the required " + name + " schema. Install the documented revision.",
          );
      }
    })().catch((error) => {
      fail(error);
      throw error;
    });
    return this.ready;
  }
  rpc(method: string, params: unknown): Promise<unknown> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(Error("Liam timed out during " + method));
        this.child?.kill();
      }, RPC_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timeout);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timeout);
          reject(e);
        },
      });
      const activeChild = this.child;
      if (!activeChild) {
        clearTimeout(timeout);
        reject(Error("Liam proxy is not connected"));
        return;
      }
      if (!activeChild.stdin) {
        clearTimeout(timeout);
        reject(Error("Liam proxy input is unavailable"));
        return;
      }
      activeChild.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          params,
        }) + "\n",
      );
    });
  }
  async call(name: string, args: Record<string, unknown>) {
    await this.connect();
    const result = z
      .object({
        isError: z.boolean().optional(),
        content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
        structuredContent: z.object({ degraded: z.array(z.string()).optional() }).optional(),
      })
      .parse(
        await this.rpc("tools/call", {
          name,
          arguments: args,
        }),
      );
    const text = (result.content ?? [])
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("\n");
    if (result.isError) throw Error("Liam " + name + " failed: " + text.slice(0, 500));
    return {
      text: text.slice(0, MAX_CONTEXT),
      degraded: result.structuredContent?.degraded ?? [],
    };
  }
  scope(repo: string): string {
    return this.tenant === "default"
      ? repoScope(repo)
      : "tenant/" + this.tenant + "/" + digest(repo.toLowerCase());
  }
  async recall(repo: string, query: string) {
    return this.call("recall", {
      scope: this.scope(repo),
      query: query.replaceAll("\0", " ").trim().slice(0, 4000) || repo,
      k: 8,
    });
  }
  async sync(store: Store): Promise<void> {
    if (!this.exporting)
      this.exporting = this.export(store).finally(() => {
        this.exporting = undefined;
      });
    await this.exporting;
  }
  async export(store: Store): Promise<void> {
    // A CLI Q&A session and the daemon may run simultaneously. Only one drains the same journal.
    const lock = new DatabaseSync(join(this.stateDir, "liam-export-lock.sqlite"));
    try {
      try {
        lock.exec("BEGIN EXCLUSIVE");
      } catch (error) {
        if (error instanceof Error && "errcode" in error && error.errcode === 5) return;
        throw error;
      }
      const ceiling = store.memoryWatermark();
      for (;;) {
        const events = z
          .array(
            z.strictObject({
              id: z.number(),
              key: z.string(),
              repo: z.string(),
              kind: z.string(),
              body: z.string(),
              at: z.string(),
            }),
          )
          .parse(store.unexported(ceiling));
        if (!events.length) break;
        for (const e of events) {
          const detail = JSON.parse(String(e.body));
          if (e.kind === "lesson" && detail.status === "pending human feedback") {
            // Keep unreviewed retrospectives local until a human confirms or corrects them.
            store.markExported(e.id);
            continue;
          }
          const label = e.key + " " + e.kind;
          await this.call("remember", {
            scope: this.scope(e.repo),
            kind:
              e.kind === "plan"
                ? "decision"
                : e.kind === "lesson" || e.kind === "completed-change"
                  ? "fact"
                  : "episode",
            label,
            valid_from: Date.parse(e.at.replace(" ", "T") + "Z"),
            subject: "ae/" + store.memoryOrigin + "/" + e.id,
            content:
              label + " (journal event " + e.id + ", " + e.at + " UTC)\n" + e.body.slice(0, 6000),
          });
          store.markExported(e.id);
        }
      }
    } finally {
      lock.close();
    }
  }
  close() {
    this.child?.kill();
  }
}
