import type { Message } from "./message-schema.ts";
import { createHash } from "node:crypto";
import { z } from "zod";
import { key as ticketKey, repo as repository } from "#/src/adapters/configuration/schema.ts";
import type { WorkstreamState } from "#/src/domain/model.ts";
import type { OperatorCommand, ControlState } from "#/src/domain/direction.ts";
import type { IssueTracker } from "#/src/application/ports/issue-tracker.ts";
import type {
  DependencyEdge,
  DependencyGate,
  Peer,
  StoredDependency,
} from "#/src/application/ports/workflow.ts";
import { DEPENDENCY_WAIT_EVENT } from "#/src/application/ports/workflow.ts";
import { isReleased } from "#/src/domain/dependency.ts";
import {
  SHORT_OUTPUT_DAYS,
  TARGET_LIMIT,
  storedOutput,
  type TokenUsage,
  type ToolOutputMode,
} from "#/src/domain/agent-event.ts";
import { maskSecrets } from "#/src/domain/mask-secrets.ts";
import { timedPhase } from "#/src/domain/timed-phase.ts";
import type { Config } from "#/src/adapters/configuration/schema.ts";
type JournalEvent = { id: number; at: string; body: string; kind: string };
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

import { randomUUID } from "node:crypto";
function notificationMessage(value: unknown, depth = 0): string | null {
  if (depth > 4 || value == null) return null;
  if (typeof value === "string") {
    const text = value.replace(/\s+/g, " ").trim();
    if (!text) return null;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object") {
        const nested = notificationMessage(parsed, depth + 1);
        return nested ?? "Open to view error details";
      }
    } catch {
      // Keep ordinary error text as-is.
    }
    return text.length > 180 ? text.slice(0, 177) + "…" : text;
  }
  if (Array.isArray(value)) return notificationMessage(value[0], depth + 1);
  if (typeof value === "object") {
    const details = value as Record<string, unknown>;
    for (const key of ["message", "error", "detail", "reason", "failure"]) {
      const message = notificationMessage(details[key], depth + 1);
      if (message) return message;
    }
  }
  return null;
}

function safeNotificationDetails(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !/token|secret|password|api.?key/i.test(key))
      .map(([key, item]) => {
        if (typeof item !== "string") return [key, item];
        try {
          return [key, JSON.parse(item)];
        } catch {
          return [key, item];
        }
      }),
  );
}

const direction = z.array(
  z.object({ id: z.coerce.number().int(), kind: z.enum(["context", "request"]), body: z.string() }),
);
const releasedKeys = z.array(ticketKey);
const snapshot = z.looseObject({
  key: ticketKey,
  repo: repository,
  project: z.string().optional(),
  base: z.string().optional(),
  branch: z.string().optional(),
  pr: z.number().int().positive().nullish(),
  seen: z.record(z.string(), z.string()).default({}),
  claimedPaths: z.array(z.string()).optional(),
  changedPaths: z.array(z.string()).optional(),
  waitingOn: z.array(z.string()).optional(),
  op: z
    .looseObject({
      commandFloor: z.number().int().nonnegative().optional(),
      plan: z.looseObject({ expectedPaths: z.array(z.string()).optional() }).optional(),
      phase: z.enum([
        "plan",
        "approval",
        "build",
        "checks",
        "review",
        "publish",
        "receipt",
        "message",
      ]),
      target: z.string(),
      prior: z.string().nullable().default(null),
      version: z.string(),
      attempt: z.number().int().nonnegative().default(0),
    })
    .nullable()
    .default(null),
});
export const notLiveBlocker = (blocker: string, ticket: string) =>
  `${blocker} is not a live blocker of ${ticket}`;
const NOTIFICATION_LIMIT = 40;
const DAY_MS = 24 * 60 * 60 * 1000;
// A question can run in the dashboard's own process while the worker restarts.
const LONGEST_QUESTION_MS = 30 * 60 * 1000;
const RUN_COLUMNS = {
  manifest: "TEXT",
  output: "TEXT",
  attempt: "INTEGER",
  recorded: "INTEGER NOT NULL DEFAULT 0",
  input_tokens: "INTEGER",
  cached_tokens: "INTEGER",
  output_tokens: "INTEGER",
};
const QUEUE_NOTIFICATION_KINDS = [
  "question",
  "approval-requested",
  "completed-change",
  "error",
  "blocked",
];
const dependencyGates = ["build", "review"] as const satisfies readonly DependencyGate[];

const storedPaths = z.string().transform((text, ctx) => {
  try {
    return z.array(z.string()).parse(JSON.parse(text));
  } catch {
    ctx.addIssue({
      code: "custom",
      message: "paths is not a JSON array of strings",
    });
    return z.NEVER;
  }
});
const dependencyRow = z.object({
  blocker: ticketKey,
  gate: z.enum(dependencyGates),
  paths: storedPaths,
  since: z.number().int(),
});
function storedTarget(target: string): string {
  return maskSecrets(target).slice(0, TARGET_LIMIT);
}
function restore(body: unknown): WorkstreamState {
  return snapshot.parse(JSON.parse(z.string().parse(body))) as WorkstreamState;
}
/** A stored dependency row failed validation; the message names the waiter and the blocker. */
export class CorruptDependencyError extends Error {}
/** An operator command clashes with the ticket's current state. The dashboard answers 409. */
export class OperatorConflictError extends Error {}
export class Store {
  db: DatabaseSync;
  memoryOrigin: string;
  private readonly clock: () => number;
  constructor(dir: string, clock: () => number = Date.now) {
    this.clock = clock;
    this.db = new DatabaseSync(join(dir, "harness.sqlite"));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS tracker_binding (id INTEGER PRIMARY KEY CHECK(id=1), identity TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS commands (id INTEGER PRIMARY KEY, ticket TEXT NOT NULL, token TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(ticket,token));
      CREATE INDEX IF NOT EXISTS commands_by_ticket ON commands(ticket,id);
      CREATE TABLE IF NOT EXISTS inbox(id INTEGER PRIMARY KEY,ticket TEXT NOT NULL,token TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL,status TEXT NOT NULL,fingerprint TEXT NOT NULL,reply TEXT,at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(ticket,token));
      CREATE TABLE IF NOT EXISTS uploads(id INTEGER PRIMARY KEY,message INTEGER NOT NULL,name TEXT NOT NULL,type TEXT NOT NULL,bytes BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS uploads_by_message ON uploads(message);
      CREATE TABLE IF NOT EXISTS chat(id INTEGER PRIMARY KEY,ticket TEXT NOT NULL,question TEXT NOT NULL,answer TEXT NOT NULL,at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE INDEX IF NOT EXISTS chat_by_ticket ON chat(ticket,id);
      CREATE TABLE IF NOT EXISTS agent_runs(id INTEGER PRIMARY KEY,ticket TEXT NOT NULL,stage TEXT NOT NULL,provider TEXT NOT NULL,started INTEGER NOT NULL,ended INTEGER,outcome TEXT,manifest TEXT,output TEXT);
      CREATE TABLE IF NOT EXISTS agent_streams(run_id INTEGER PRIMARY KEY REFERENCES agent_runs(id) ON DELETE CASCADE, text TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS runs_by_ticket ON agent_runs(ticket,id);
      CREATE TABLE IF NOT EXISTS run_steps(id INTEGER PRIMARY KEY,run_id INTEGER NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,text TEXT,call TEXT,tool TEXT,target TEXT,started INTEGER NOT NULL,ended INTEGER,failed INTEGER,output TEXT);
      CREATE INDEX IF NOT EXISTS steps_by_run ON run_steps(run_id,id);
      CREATE INDEX IF NOT EXISTS steps_with_output ON run_steps(ended) WHERE output IS NOT NULL;
      CREATE TABLE IF NOT EXISTS phase_changes(id INTEGER PRIMARY KEY,ticket TEXT NOT NULL,phase TEXT NOT NULL,at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS phases_by_ticket ON phase_changes(ticket,id);
      CREATE INDEX IF NOT EXISTS phases_by_time ON phase_changes(at);
      CREATE TABLE IF NOT EXISTS runtime (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS worker_output (id INTEGER PRIMARY KEY CHECK(id=1), text TEXT NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS work_control (id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL DEFAULT 'running');
      CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT OR IGNORE INTO work_control(id,mode) VALUES(1,'running');
      CREATE TABLE IF NOT EXISTS jobs (key TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, key TEXT, repo TEXT, kind TEXT, body TEXT, at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE IF NOT EXISTS liam_export (singleton INTEGER PRIMARY KEY CHECK(singleton=1), origin TEXT NOT NULL, last_id INTEGER NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS distinct_lesson ON events(key,kind,body) WHERE kind='lesson';
      CREATE INDEX IF NOT EXISTS events_by_ticket ON events(key,id);
      CREATE TABLE IF NOT EXISTS ticket_dependencies (waiter TEXT NOT NULL, blocker TEXT NOT NULL, gate TEXT NOT NULL, paths TEXT NOT NULL, since INTEGER NOT NULL, PRIMARY KEY (waiter, blocker));
      CREATE INDEX IF NOT EXISTS events_by_kind ON events(key,kind,id);
      CREATE INDEX IF NOT EXISTS events_by_kind_key ON events(kind,key,id);
      DROP TRIGGER IF EXISTS index_event;`);
    this.db.prepare("DELETE FROM preferences WHERE key='dashboard.drawerSide'").run();
    const runColumns = this.db
      .prepare("PRAGMA table_info(agent_runs)")
      .all()
      .map((c) => z.string().parse(c.name));
    for (const [column, definition] of Object.entries(RUN_COLUMNS))
      if (!runColumns.includes(column))
        this.db.exec(`ALTER TABLE agent_runs ADD COLUMN ${column} ${definition}`);
    this.db.prepare("INSERT OR IGNORE INTO liam_export VALUES (1,?,0)").run(randomUUID());
    const originRow = this.db.prepare("SELECT origin FROM liam_export").get();
    this.memoryOrigin = z.string().parse(originRow?.origin);
  }
  bindTracker(tracker: IssueTracker, c: Config, operator?: string) {
    const identity = JSON.stringify([tracker.type, tracker.namespace]);
    const previous = this.db.prepare("SELECT identity FROM tracker_binding").get();
    if (
      !previous &&
      tracker.type !== "jira" &&
      this.db.prepare("SELECT key FROM jobs LIMIT 1").get()
    )
      throw Error("Use a separate stateDir for this tracker; existing work belongs to Jira");
    this.db.prepare("INSERT OR IGNORE INTO tracker_binding VALUES(1,?)").run(identity);
    const bindingRow = this.db.prepare("SELECT identity FROM tracker_binding").get();
    const binding = z.array(z.string()).parse(JSON.parse(z.string().parse(bindingRow?.identity)));
    if (JSON.stringify(binding.slice(0, 2)) !== identity)
      throw Error("Use a separate stateDir for this tracker");
    if (operator)
      this.db
        .prepare("UPDATE tracker_binding SET identity=? WHERE id=1")
        .run(JSON.stringify([tracker.type, tracker.namespace, operator]));
    if (tracker.type === "github")
      for (const j of this.jobs()) {
        const p = c.projects[j.project];
        if (
          p &&
          j.url &&
          !j.url
            .toLowerCase()
            .startsWith(
              ("https://" + c.githubHost + "/" + (p.issueRepo ?? p.repo)).toLowerCase() +
                "/issues/",
            )
        )
          throw Error("Issue repository changed for " + j.key);
      }
  }
  trackerUser(): string | null {
    const row = this.db.prepare("SELECT identity FROM tracker_binding WHERE id=1").get();
    if (!row) return null;
    const parsed = z.array(z.string()).safeParse(JSON.parse(String(row.identity)));
    return parsed.success ? (parsed.data[2] ?? null) : null;
  }
  control(key: string): ControlState {
    const state = this.db
      .prepare(
        "SELECT kind FROM commands WHERE ticket=? AND kind IN ('start','pause','resume','stop') ORDER BY id DESC LIMIT 1",
      )
      .get(key);
    const notes = this.db
      .prepare(
        "SELECT id,kind,body FROM commands WHERE ticket=? AND kind IN ('context','request') ORDER BY id",
      )
      .all(key);
    const retry = this.db
      .prepare("SELECT id FROM commands WHERE ticket=? AND kind='retry' ORDER BY id DESC LIMIT 1")
      .get(key);
    const commandFloor = this.job(key)?.op?.commandFloor ?? 0;
    const released = this.db
      .prepare("SELECT body FROM commands WHERE ticket=? AND kind='release' AND id>? ORDER BY id")
      .all(key, commandFloor)
      .map((row) => row.body);
    const latest = this.db.prepare("SELECT MAX(id) AS id FROM commands WHERE ticket=?").get(key);
    return {
      paused: state?.kind === "pause" || state?.kind === "stop",
      stopped: state?.kind === "stop",
      revision: Number(notes.at(-1)?.id ?? 0),
      retryRevision: Number(retry?.id ?? 0),
      commandRevision: Number(latest?.id ?? 0),
      notes: direction.parse(notes),
      released: [...new Set(releasedKeys.parse(released))],
    };
  }
  workMode(): "running" | "paused" | "stopped" {
    return z
      .enum(["running", "paused", "stopped"])
      .parse(this.db.prepare("SELECT mode FROM work_control WHERE id=1").get()?.mode);
  }
  preference(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM preferences WHERE key=?").get(key);
    return row ? String(row.value) : null;
  }
  setPreference(key: string, value: string) {
    this.db
      .prepare(
        "INSERT INTO preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(key, value);
    return value;
  }
  setWorkMode(mode: "running" | "paused" | "stopped") {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (mode === "running") {
        const operator = this.trackerUser();
        for (const job of this.jobs()) {
          if (job.assignedToMe !== true || job.trackedBy !== operator) continue;
          const control = this.control(job.key);
          if (control.paused || control.stopped)
            this.recordOperatorCommand(job.key, { kind: "start", token: randomUUID() }, true);
        }
      }
      this.db.prepare("UPDATE work_control SET mode=? WHERE id=1").run(mode);
      this.db
        .prepare("INSERT INTO events(key,repo,kind,body) VALUES(NULL,'','global-control',?)")
        .run(JSON.stringify({ mode }));
      this.db.exec("COMMIT");
      return mode;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  reorderQueue(keys: string[]) {
    if (new Set(keys).size !== keys.length) throw Error("Queue order contains duplicate tickets");
    const update = this.db.prepare("UPDATE jobs SET body=? WHERE key=?");
    const trackerUser = this.trackerUser();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      keys.forEach((key, index) => {
        const job = this.job(key);
        if (!job || job.assignedToMe !== true || job.trackedBy !== trackerUser)
          throw Error("Unknown or unassigned ticket: " + key);
        job.queuePriority = index;
        job.queueState = "todo";
        update.run(JSON.stringify(job), key);
      });
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  removeFromQueue(key: string) {
    const job = this.job(key);
    if (!job || job.assignedToMe !== true || job.trackedBy !== this.trackerUser())
      throw Error("Unknown or unassigned ticket: " + key);
    delete job.queuePriority;
    job.queueState = "backlog";
    this.db.prepare("UPDATE jobs SET body=? WHERE key=?").run(JSON.stringify(job), key);
  }
  /** True when this exact command was already recorded, so a retry can replay its stored result. */
  hasRecordedCommand(key: string, kind: string, token: string, text: string): boolean {
    const row = this.db
      .prepare("SELECT kind,body FROM commands WHERE ticket=? AND token=?")
      .get(key, token);
    return row?.kind === kind && row.body === text;
  }
  recordOperatorCommand(key: string, input: OperatorCommand, nested = false) {
    const { kind, token } = input;
    const text = "text" in input ? input.text : "";
    if (!nested) this.db.exec("BEGIN IMMEDIATE");
    try {
      const job = this.job(key);
      if (!job) throw Error("Unknown ticket");
      const previous = this.db
        .prepare("SELECT kind,body FROM commands WHERE ticket=? AND token=?")
        .get(key, token);
      if (previous && (previous.kind !== kind || previous.body !== text))
        throw new OperatorConflictError("Command id already used");
      if (!previous) {
        if (job.terminal) throw new OperatorConflictError("Workstream is closed");
        if (kind === "release" && !this.liveDependencies(key).some((d) => d.blocker === text))
          throw new OperatorConflictError(notLiveBlocker(text, key));
        this.db
          .prepare("INSERT INTO commands(ticket,token,kind,body) VALUES(?,?,?,?)")
          .run(key, token, kind, text);
        this.db
          .prepare("INSERT INTO events(key,repo,kind,body) VALUES(?,?,?,?)")
          .run(key, job.repo, "operator-" + kind, JSON.stringify({ text }));
      }
      const state = this.control(key);
      if (!nested) this.db.exec("COMMIT");
      return state;
    } catch (error) {
      if (!nested) this.db.exec("ROLLBACK");
      throw error;
    }
  }
  enqueue(ticket: string, m: Message) {
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([m.kind, m.text, m.files]))
      .digest("hex");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (!this.job(ticket)) throw Error("Unknown ticket");
      const old = this.db
        .prepare("SELECT id,fingerprint FROM inbox WHERE ticket=? AND token=?")
        .get(ticket, m.token);
      if (old && old.fingerprint !== fingerprint) throw Error("Message ID already used");
      if (!old) {
        const id = this.db
          .prepare(
            "INSERT INTO inbox(ticket,token,kind,text,status,fingerprint) VALUES(?,?,?,?,?,?)",
          )
          .run(
            ticket,
            m.token,
            m.kind,
            m.text,
            m.kind === "ask" ? "queued" : "recorded",
            fingerprint,
          ).lastInsertRowid;
        for (const f of m.files)
          this.db
            .prepare("INSERT INTO uploads(message,name,type,bytes) VALUES(?,?,?,?)")
            .run(id, f.name, f.type, Buffer.from(f.base64, "base64"));
        if (m.kind !== "ask") {
          const text = m.text || "See attached files.";
          const input: OperatorCommand = ["start", "pause", "resume", "stop", "retry"].includes(
            m.kind,
          )
            ? { kind: m.kind as "start" | "pause" | "resume" | "stop" | "retry", token: m.token }
            : { kind: m.kind as "context" | "request", token: m.token, text };
          this.recordOperatorCommand(ticket, input, true);
        }
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  messages(ticket: string) {
    return this.db
      .prepare(
        "SELECT id,kind,text,status,reply,at FROM inbox WHERE ticket=? ORDER BY id DESC LIMIT 100",
      )
      .all(ticket)
      .reverse()
      .map((row) => ({
        ...row,
        files: this.db
          .prepare(
            "SELECT name,type,length(bytes) AS size FROM uploads WHERE message=? ORDER BY id",
          )
          .all(row.id),
      }));
  }
  attachments(ticket: string, questionId: number | undefined, revision: number) {
    return this.db
      .prepare(`SELECT u.id,u.name,u.type,u.bytes FROM uploads u JOIN inbox i ON i.id=u.message
      LEFT JOIN commands c ON c.ticket=i.ticket AND c.token=i.token
      WHERE i.ticket=? AND (i.id=? OR (c.kind IN ('context','request') AND c.id<=?)) ORDER BY u.id`)
      .all(ticket, questionId ?? 0, revision);
  }
  nextQuestion() {
    const row = this.db
      .prepare(
        "SELECT id,ticket,text FROM inbox WHERE kind='ask' AND status IN ('queued','processing') ORDER BY id LIMIT 1",
      )
      .get();
    return row
      ? z.strictObject({ id: z.number().int(), ticket: z.string(), text: z.string() }).parse(row)
      : undefined;
  }
  finishQuestion(id: number, answer: string, ok: boolean) {
    this.db
      .prepare("UPDATE inbox SET status=?,reply=? WHERE id=?")
      .run(ok ? "answered" : "failed", answer, id);
  }
  rememberTurn(ticket: string, question: string, answer: string) {
    this.db
      .prepare("INSERT INTO chat(ticket,question,answer) VALUES(?,?,?)")
      .run(ticket, question, answer);
  }
  conversation(ticket: string, limit = 100) {
    return this.db
      .prepare(
        "SELECT * FROM (SELECT id,at,question,answer FROM chat WHERE ticket=? UNION ALL SELECT -id,at,text AS question,reply AS answer FROM inbox WHERE ticket=? AND status='answered') ORDER BY at DESC,abs(id) DESC LIMIT ?",
      )
      .all(ticket, ticket, limit)
      .reverse();
  }
  startRun(ticket: string, stage: string, provider: string, manifest?: unknown) {
    return Number(
      this.db
        .prepare(
          "INSERT INTO agent_runs(ticket,stage,provider,started,manifest,attempt) VALUES(?,?,?,?,?,?)",
        )
        .run(
          ticket,
          stage,
          provider,
          this.clock(),
          manifest ? JSON.stringify(manifest) : null,
          this.job(ticket)?.op?.attempt ?? 0,
        ).lastInsertRowid,
    );
  }
  endRun(id: number, outcome: string, output?: unknown) {
    this.db
      .prepare("UPDATE agent_runs SET ended=?,outcome=?,output=? WHERE id=?")
      .run(this.clock(), outcome, output === undefined ? null : JSON.stringify(output), id);
  }
  /** Closes runs left open by a worker that stopped. Only the owner of the daemon lock may call this. */
  interruptOpenRuns() {
    const now = this.clock();
    this.db
      .prepare(
        "UPDATE agent_runs SET ended=?,outcome='interrupted' WHERE ended IS NULL AND (stage<>'ask' OR started<?)",
      )
      .run(now, now - LONGEST_QUESTION_MS);
  }
  /** Marks a run whose CLI reports its steps, so that no tool calls means none were made. */
  markRunRecorded(id: number) {
    this.db.prepare("UPDATE agent_runs SET recorded=1 WHERE id=?").run(id);
  }
  recordRunText(id: number, text: string) {
    this.db
      .prepare("INSERT INTO run_steps(run_id,text,started) VALUES(?,?,?)")
      .run(id, maskSecrets(text), this.clock());
  }
  startToolCall(id: number, step: { call: string; tool: string; target: string }) {
    this.db
      .prepare("INSERT INTO run_steps(run_id,call,tool,target,started) VALUES(?,?,?,?,?)")
      .run(id, step.call, step.tool, storedTarget(step.target), this.clock());
  }
  /** Ends a call. A call that was never reported as started is stored when its tool is known. */
  endToolCall(
    id: number,
    step: { call: string; failed: boolean; output: string; tool?: string; target?: string },
    mode: ToolOutputMode,
  ) {
    const now = this.clock();
    const output = storedOutput(maskSecrets(step.output), mode);
    const target = step.target === undefined ? null : storedTarget(step.target);
    const updated = this.db
      .prepare(
        "UPDATE run_steps SET ended=?,failed=?,output=?,target=coalesce(?,target) WHERE id=(SELECT id FROM run_steps WHERE run_id=? AND call=? AND ended IS NULL ORDER BY id DESC LIMIT 1)",
      )
      .run(now, Number(step.failed), output, target, id, step.call);
    if (updated.changes || step.tool === undefined) return;
    this.db
      .prepare(
        "INSERT INTO run_steps(run_id,call,tool,target,started,ended,failed,output) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(id, step.call, step.tool, target ?? "", now, now, Number(step.failed), output);
  }
  recordUsage(id: number, usage: TokenUsage) {
    this.db
      .prepare(
        "UPDATE agent_runs SET input_tokens=coalesce(input_tokens,0)+?,cached_tokens=coalesce(cached_tokens,0)+?,output_tokens=coalesce(output_tokens,0)+? WHERE id=?",
      )
      .run(usage.input, usage.cached, usage.output, id);
  }
  /** Deletes old tool output and keeps the calls. Full mode keeps all output. */
  expireToolOutput(mode: ToolOutputMode) {
    if (mode === "full") return;
    this.db
      .prepare("UPDATE run_steps SET output=NULL WHERE output IS NOT NULL AND ended<?")
      .run(this.clock() - SHORT_OUTPUT_DAYS * DAY_MS);
  }
  phaseChanges(ticket: string): { phase: string; at: number }[] {
    return this.db
      .prepare("SELECT phase,at FROM phase_changes WHERE ticket=? ORDER BY id")
      .all(ticket)
      .map((row) => ({ phase: String(row.phase), at: Number(row.at) }));
  }
  private recordPhase(job: WorkstreamState) {
    const phase = timedPhase(job);
    const last = this.db
      .prepare("SELECT phase FROM phase_changes WHERE ticket=? ORDER BY id DESC LIMIT 1")
      .get(job.key);
    if (last?.phase === phase) return;
    this.db
      .prepare("INSERT INTO phase_changes(ticket,phase,at) VALUES(?,?,?)")
      .run(job.key, phase, this.clock());
  }
  appendRunOutput(id: number, chunk: string) {
    this.db
      .prepare(
        "INSERT INTO agent_streams(run_id,text,updated) VALUES(?,?,?) ON CONFLICT(run_id) DO UPDATE SET text=substr(agent_streams.text || excluded.text,-200000),updated=excluded.updated",
      )
      .run(id, chunk, Date.now());
  }
  runs(ticket: string) {
    return this.db
      .prepare(
        "SELECT r.id,r.stage,r.provider,r.started,r.ended,r.outcome,r.manifest,r.output,coalesce(s.text,(SELECT substr(group_concat(text,char(10,10)),-200000) FROM (SELECT text FROM run_steps WHERE run_id=r.id AND text IS NOT NULL ORDER BY id))) AS stream,coalesce(s.updated,(SELECT max(started) FROM run_steps WHERE run_id=r.id)) AS stream_updated FROM agent_runs r LEFT JOIN agent_streams s ON s.run_id=r.id WHERE r.ticket=? ORDER BY r.id DESC LIMIT 100",
      )
      .all(ticket)
      .map((row) => {
        const manifest = row.manifest == null ? null : JSON.parse(String(row.manifest));
        return {
          ...row,
          output: row.output == null ? null : JSON.parse(String(row.output)),
          stream: row.stream == null ? "" : String(row.stream),
          streamUpdated: row.stream_updated == null ? null : Number(row.stream_updated),
          skillTrace: { skills: manifest?.skills ?? [], guides: manifest?.guides ?? [] },
        };
      });
  }
  peers(repo: string, base: string, except: string): Peer[] {
    const stopped = this.stoppedTickets();
    const candidates = this.jobs().filter(
      (j) =>
        j.key !== except &&
        j.repo.toLowerCase() === repo.toLowerCase() &&
        j.base === base &&
        !j.terminal &&
        !stopped.has(j.key) &&
        (!!j.op || !!j.pr || !!j.claimedPaths?.length),
    );
    const firstEvents = this.firstEventIds(candidates.map((j) => j.key));
    return candidates.map((j) => ({
      key: j.key,
      pr: j.pr,
      queuePriority: j.queuePriority,
      firstEventId: firstEvents.get(j.key),
      expectedPaths: j.op?.plan?.expectedPaths ?? [],
      claimedPaths: j.claimedPaths ?? [],
      changedPaths: j.changedPaths ?? [],
    }));
  }
  private stoppedTickets(): Set<string> {
    const rows = this.db
      .prepare(
        `SELECT ticket, kind FROM commands WHERE id IN (
           SELECT MAX(id) FROM commands WHERE kind IN ('start','pause','resume','stop') GROUP BY ticket)`,
      )
      .all();
    return new Set(rows.filter((row) => row.kind === "stop").map((row) => String(row.ticket)));
  }
  private firstEventIds(keys: string[]): Map<string, number> {
    const rows = this.db
      .prepare(
        "SELECT key, MIN(id) AS id FROM events " +
          "WHERE key IN (SELECT value FROM json_each(?)) GROUP BY key",
      )
      .all(JSON.stringify(keys));
    return new Map(rows.map((row) => [String(row.key), Number(row.id)]));
  }
  firstEventId(ticket: string): number | undefined {
    const row = this.db.prepare("SELECT MIN(id) AS id FROM events WHERE key=?").get(ticket);
    return typeof row?.id === "number" ? row.id : undefined;
  }
  /**
   * Stored dependencies whose blocker is still a peer and has not been released. This is the
   * operator's definition of a live blocker, shared by the ticket detail, the release route
   * and the release guard.
   */
  liveDependencies(ticket: string): StoredDependency[] {
    const job = this.job(ticket);
    if (!job) return [];
    const peers = new Set(this.peers(job.repo, job.base, ticket).map((peer) => peer.key));
    const released = this.control(ticket).released;
    return this.dependencies(ticket).filter(
      (dependency) => peers.has(dependency.blocker) && !isReleased(dependency.blocker, released),
    );
  }
  hasDependencies(waiter: string): boolean {
    const row = this.db
      .prepare("SELECT 1 FROM ticket_dependencies WHERE waiter=? LIMIT 1")
      .get(waiter);
    return row !== undefined;
  }
  replaceDependencies(waiter: string, gate: DependencyGate, edges: DependencyEdge[]) {
    const upsert = this.db.prepare(
      `INSERT INTO ticket_dependencies(waiter,blocker,gate,paths,since) VALUES(?,?,?,?,?)
       ON CONFLICT(waiter,blocker) DO UPDATE SET gate=excluded.gate, paths=excluded.paths`,
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const now = this.clock();
      for (const edge of edges)
        upsert.run(waiter, edge.blocker, gate, JSON.stringify(edge.paths), now);
      const kept = edges.map((edge) => edge.blocker);
      const marks = kept.map(() => "?").join(",");
      this.db
        .prepare(`DELETE FROM ticket_dependencies WHERE waiter=? AND blocker NOT IN (${marks})`)
        .run(waiter, ...kept);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  dependencies(ticket: string): StoredDependency[] {
    const rows: unknown[] = this.db
      .prepare(
        "SELECT blocker,gate,paths,since FROM ticket_dependencies WHERE waiter=? ORDER BY since, blocker",
      )
      .all(ticket);
    return rows.map((row) => {
      const parsed = dependencyRow.safeParse(row);
      if (!parsed.success) {
        const blocker = z.object({ blocker: z.string() }).safeParse(row);
        throw new CorruptDependencyError(
          `Stored dependency of ${ticket} on ${blocker.success ? blocker.data.blocker : "an unknown ticket"} is corrupt: ${parsed.error.message}`,
        );
      }
      return parsed.data;
    });
  }
  latestLesson(ticket: string) {
    const row = this.db
      .prepare(
        "SELECT id,body FROM events WHERE key=? AND kind IN ('lesson','correction') ORDER BY id DESC LIMIT 1",
      )
      .get(ticket);
    return row ? { id: Number(row.id), ...JSON.parse(String(row.body)) } : null;
  }
  recordChangedPaths(ticket: string, paths: string[]) {
    const job = this.job(ticket);
    if (!job) return;
    job.changedPaths = [...new Set(paths)];
    this.db.prepare("UPDATE jobs SET body=? WHERE key=?").run(JSON.stringify(job), ticket);
  }
  recordOutcome(ticket: string, kind: "lesson" | "correction", data: unknown) {
    const job = this.job(ticket);
    this.db
      .prepare("INSERT INTO events(key,repo,kind,body) VALUES(?,?,?,?)")
      .run(ticket, job?.repo ?? "", kind, JSON.stringify(data));
  }
  notifications() {
    const kinds = QUEUE_NOTIFICATION_KINDS.map((k) => `'${k}'`).join(",");
    // One wait entry per ticket, and only while the ticket still waits, so a
    // chatty waiter cannot push other tickets' notifications out of the limit.
    const sql = `SELECT id,key,kind,at,body FROM (
        SELECT id,key,kind,at,body FROM events WHERE kind IN (${kinds}) ORDER BY id DESC LIMIT ?
      ) UNION ALL SELECT id,key,kind,at,body FROM events
        WHERE kind=? AND id IN (SELECT MAX(id) FROM events WHERE kind=? GROUP BY key)
          AND key IN (SELECT waiter FROM ticket_dependencies)
      ORDER BY id DESC LIMIT ?`;
    return this.db
      .prepare(sql)
      .all(NOTIFICATION_LIMIT, DEPENDENCY_WAIT_EVENT, DEPENDENCY_WAIT_EVENT, NOTIFICATION_LIMIT)
      .map((row) => {
        const body = JSON.parse(String(row.body));
        const rawMessage = body.message ?? body.failure ?? body.text ?? null;
        const message = notificationMessage(rawMessage);
        return {
          id: row.id,
          key: row.key,
          kind: row.kind,
          at: row.at,
          message,
          details: safeNotificationDetails(body),
        };
      });
  }
  heartbeat(state: { pid: number; startedAt: number; status: string; [key: string]: unknown }) {
    this.db
      .prepare("INSERT OR REPLACE INTO runtime VALUES (1,?)")
      .run(JSON.stringify({ ...state, heartbeatAt: Date.now() }));
  }
  runtime() {
    const row = this.db.prepare("SELECT body FROM runtime WHERE id=1").get();
    return row ? JSON.parse(String(row.body)) : null;
  }
  appendWorkerOutput(line: string) {
    this.db
      .prepare(
        "INSERT INTO worker_output(id,text,updated) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET text=substr(worker_output.text || excluded.text,-200000),updated=excluded.updated",
      )
      .run(line, Date.now());
  }
  workerOutput() {
    const row = this.db.prepare("SELECT text,updated FROM worker_output WHERE id=1").get();
    return row
      ? { text: String(row.text), updated: Number(row.updated) }
      : { text: "", updated: null };
  }
  job(key: string): WorkstreamState | null {
    const row = this.db.prepare("SELECT body FROM jobs WHERE key=?").get(key);
    return row ? restore(row.body) : null;
  }
  latestEvents(key: string, kind: string, n = 1) {
    return this.db
      .prepare("SELECT id,at,kind,body FROM events WHERE key=? AND kind=? ORDER BY id DESC LIMIT ?")
      .all(key, kind, n);
  }
  memoryWatermark(): number {
    return z
      .number()
      .parse(this.db.prepare("SELECT coalesce(max(id),0) AS n FROM events").get()?.n);
  }
  reviewSignalRevision() {
    return Number(
      this.db
        .prepare(
          "SELECT coalesce(max(id),0) AS revision FROM events WHERE kind IN ('dashboard-review','ticket-comment-approval')",
        )
        .get()?.revision,
    );
  }
  unexported(ceiling: number) {
    return this.db
      .prepare(`SELECT id,key,repo,kind,body,at FROM events
      WHERE id > (SELECT last_id FROM liam_export) AND id <= ?
      AND kind IN ('plan','repair','question','answer','lesson','completed-change','self-review')
      ORDER BY id LIMIT 32`)
      .all(ceiling);
  }
  markExported(id: number) {
    this.db.prepare("UPDATE liam_export SET last_id=max(last_id,?)").run(id);
  }
  jobs(): WorkstreamState[] {
    return this.db
      .prepare("SELECT body FROM jobs ORDER BY key")
      .all()
      .map((row) => restore(row.body))
      .sort(
        (a, b) =>
          (a.queuePriority ?? Number.MAX_SAFE_INTEGER) -
            (b.queuePriority ?? Number.MAX_SAFE_INTEGER) || a.key.localeCompare(b.key),
      );
  }
  save(job: WorkstreamState, kind: string, data: unknown = {}) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT OR REPLACE INTO jobs VALUES (?,?)").run(job.key, JSON.stringify(job));
      this.db
        .prepare("INSERT OR IGNORE INTO events(key,repo,kind,body) VALUES (?,?,?,?)")
        .run(job.key, job.repo, kind, JSON.stringify(data));
      this.recordPhase(job);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  recordCommand(ticket: string, detail: unknown) {
    const job = this.job(ticket);
    this.db
      .prepare("INSERT INTO events(key,repo,kind,body) VALUES(?,?,?,?)")
      .run(ticket, job?.repo ?? "", "command", JSON.stringify(detail));
  }
  events(key: string, n = 60): JournalEvent[] {
    const rows: unknown = this.db
      .prepare("SELECT id,at,kind,body FROM events WHERE key=? ORDER BY id DESC LIMIT ?")
      .all(key, n);
    return z
      .array(z.object({ id: z.number(), at: z.string(), body: z.string(), kind: z.string() }))
      .parse(rows)
      .reverse();
  }
  memoryEvents(repo: string, n = 200) {
    const rows: unknown = this.db
      .prepare(
        "SELECT id,key,kind,at,body FROM events WHERE lower(repo)=lower(?) AND kind IN ('plan','repair','question','answer','lesson','completed-change','self-review','correction') ORDER BY id DESC LIMIT ?",
      )
      .all(repo, n);
    return z
      .array(
        z.object({
          id: z.number(),
          key: z.string(),
          kind: z.string(),
          at: z.string(),
          body: z.string(),
        }),
      )
      .parse(rows)
      .reverse();
  }
  close() {
    this.db.close();
  }
}
