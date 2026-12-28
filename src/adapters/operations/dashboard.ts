import { message } from "#/src/adapters/journal/message-schema.ts";
import { DatabaseSync } from "node:sqlite";
import { controlWorkstream } from "#/src/application/control.ts";
import { controlCommand, question as askRequest } from "./message-schema.ts";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";
import { ResultAsync } from "neverthrow";
import { match } from "ts-pattern";
import { z } from "zod";
import { STALE_MS } from "./daemon.ts";
import { planMarkdown } from "#/src/domain/plan-markdown.ts";
import { readSetupConfiguration, updateSetupConfiguration } from "./setup-wizard.ts";
import {
  DEPENDENCY_CLEARED_EVENT,
  DEPENDENCY_WAIT_EVENT,
} from "#/src/application/ports/workflow.ts";
import {
  CorruptDependencyError,
  notLiveBlocker,
  type Store,
} from "#/src/adapters/journal/sqlite-journal.ts";
import { key as ticketKey, TICKET_KEY_SOURCE } from "#/src/adapters/configuration/schema.ts";
import type { Config } from "#/src/adapters/configuration/schema.ts";
import type { WorkstreamState } from "#/src/domain/model.ts";
import type { ControlState } from "#/src/domain/direction.ts";
import type { IssueTracker } from "#/src/application/ports/issue-tracker.ts";

const root = fileURLToPath(new URL("../../../dist/", import.meta.url));
const allowedFile = /^\/(?:index\.html|assets\/[\w.-]+\.(?:js|css|svg))$/;
const mime = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
};
const globalModeCommand = z.strictObject({ mode: z.enum(["running", "paused", "stopped"]) });
const queueOrderCommand = z.strictObject({
  keys: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*-\d+$/)).max(500),
});
const INVALID_RELEASE_REQUEST = "Invalid release request";
const RELEASE_ROUTE = new RegExp(`^/api/tickets/(${TICKET_KEY_SOURCE})/release$`);
const RELEASE_BODY_LIMIT = 1000;
const releaseCommand = z.strictObject({
  token: z.uuid(),
  blocker: ticketKey,
});
const layoutPreferenceCommand = z
  .strictObject({
    contentWidth: z.enum(["centered", "full"]).optional(),
  })
  .refine((value) => value.contentWidth !== undefined);
function brief(
  j: WorkstreamState,
  config: Config,
  operatorControl: ControlState,
  runtime: { queued: string[]; active: string[] } = { queued: [], active: [] },
) {
  const waiting = Object.keys(j.waiting ?? {}).length;
  const stage = match(j)
    .when(
      (v) => !!v.handedOff,
      () => "review",
    )
    .when(
      (v) => !!v.terminal,
      () => "closed",
    )
    .when(
      (v) => !!v.completed,
      () => "done",
    )
    .when(
      (v) => !!v.blocked,
      () => "blocked",
    )
    .when(
      () => operatorControl.stopped,
      () => "stopped",
    )
    .when(
      () => operatorControl.paused,
      () => "operator-paused",
    )
    .when(
      (v) => !!v.errors,
      () => "retrying",
    )
    .when(
      (v) => !!v.paused,
      () => "paused",
    )
    .when(
      (v) => !!v.waitingOn?.length,
      () => "dependency-wait",
    )
    .when(
      (v) => v.op?.phase === "approval" || waiting > 0,
      () => "waiting",
    )
    .when(
      (v) => !!v.op,
      () => j.op?.phase ?? "queued",
    )
    .when(
      (v) => !!v.pr,
      () => "review",
    )
    .when(
      (v) => runtime.queued?.includes(v.key),
      () => "queued",
    )
    .when(
      (v) => runtime.active?.includes(v.key) || v.claimed,
      () => "running",
    )
    .otherwise(() => "queued");
  return {
    key: j.key,
    summary: j.summary ?? j.key,
    repo: j.repo,
    stage,
    trackerStatus: j.trackerStatus ?? null,
    inBacklog: j.queueState === "backlog" && !j.op && !j.pr,
    checkpoint: j.op?.phase ?? null,
    assignedToMe: j.assignedToMe !== false,
    queuePriority: j.queuePriority ?? null,
    paused: operatorControl.paused,
    stopped: operatorControl.stopped,
    issueUrl:
      j.url ?? (config.tracker?.type === "jira" ? config.jiraUrl + "/browse/" + j.key : null),
    pr: j.pr
      ? { number: j.pr, url: "https://" + config.githubHost + "/" + j.repo + "/pull/" + j.pr }
      : null,
  };
}
// Blockers that still hold a live claim on this ticket's repository and base.
function liveDependencies(store: Store, j: WorkstreamState) {
  const active = new Set(store.peers(j.repo, j.base, j.key).map((peer) => peer.key));
  return store.dependencies(j.key).filter((d) => active.has(d.blocker));
}
function stalledReason(blocker: WorkstreamState | null) {
  if (!blocker?.op) return "no-operation";
  return blocker.assignedToMe === false ? "unassigned" : null;
}
function dependencyViews(store: Store, j: WorkstreamState, c: Config, now: number) {
  return liveDependencies(store, j).map((d) => {
    const blocker = store.job(d.blocker);
    return {
      blocker: d.blocker,
      stage: blocker ? brief(blocker, c, store.control(d.blocker), health(store)).stage : null,
      sharedPaths: d.paths,
      since: d.since,
      waitingMs: Math.max(0, now - d.since),
      stalled: stalledReason(blocker),
    };
  });
}
function health(store: Store) {
  const r = store.runtime();
  if (!r) return { status: "offline", active: [], queued: [] };
  return r.status !== "stopped" && Date.now() - r.heartbeatAt > STALE_MS
    ? { ...r, status: "offline", active: [], queued: [] }
    : r;
}
const dependencyWaitEvent = z.object({
  blockers: z.array(z.object({ blocker: z.string(), sharedPaths: z.array(z.string()) })),
});
function dependencyWaitText(data: unknown) {
  const parsed = dependencyWaitEvent.safeParse(data);
  if (!parsed.success) return "Waiting on another ticket";
  return parsed.data.blockers
    .map((b) => `Waiting on ${b.blocker} for ${b.sharedPaths.join(", ")}`)
    .join("\n");
}
function detail(store: Store, j: WorkstreamState, c: Config, now: number) {
  const events = store
    .events(j.key, 80)
    .reverse()
    .map((e) => {
      const d = z.record(z.string(), z.unknown()).parse(JSON.parse(e.body));
      const detailsByKind: Record<string, unknown> = {
        error: d.message,
        blocked: d.message,
        repair: d.failure,
        question: d.body,
        answer: d.body,
        "self-review": d.report,
        plan: d.report,
        lesson: d.observation,
        command: d.command,
        [DEPENDENCY_WAIT_EVENT]: dependencyWaitText(d),
        [DEPENDENCY_CLEARED_EVENT]: "No longer waiting on another ticket",
      };
      return {
        id: e.id,
        at: e.at.replace(" ", "T") + "Z",
        kind: e.kind,
        command: e.kind === "command" ? (d.command ?? "Command") : null,
        exitCode: e.kind === "command" ? (d.exitCode ?? null) : null,
        stdout: e.kind === "command" ? (d.stdout ?? "") : null,
        stderr: e.kind === "command" ? (d.stderr ?? "") : null,
        cwd: e.kind === "command" ? (d.cwd ?? null) : null,
        detail: detailsByKind[e.kind] ?? d.text ?? null,
      };
    });
  const control = store.control(j.key);
  return {
    ...brief(j, c, control, health(store)),
    conversation: store.conversation(j.key).filter((t) => Number(t.id) > 0),
    messages: store.messages(j.key),
    agentRuns: store.runs(j.key),
    acceptanceEvidence: j.op?.checks?.evidence ?? [],
    changedPaths: j.changedPaths ?? [],
    latestLesson: store.latestLesson(j.key),
    dependencies: dependencyViews(store, j, c, now),
    control,
    checkpoint: j.op?.phase ?? null,
    provider: c.projects[j.project]?.agentProvider ?? c.agentProvider,
    branch: j.branch,
    worktree: j.op?.w?.dir ?? null,
    questions: Object.values(j.waiting ?? {}),
    approval: j.op?.phase === "approval" ? j.op.plan?.report : null,
    dashboardReview: j.op?.dashboardReview ?? null,
    pendingTicketComment: j.pendingTicketComment ?? null,
    pendingTrackerUpdates: j.pendingTrackerUpdates ?? [],
    planMarkdown: j.op?.plan ? planMarkdown(j.key, j.op.plan, "draft") : null,
    retryAt: j.errors ? j.retryAfter : null,
    blockedReason: j.blockedReason ?? null,
    events,
  };
}
export async function openDashboard(
  {
    store,
    c,
    tracker,
    askTicket,
    configPath,
    clock = Date.now,
  }: {
    store: Store;
    c: Config;
    tracker: IssueTracker;
    askTicket: (ticket: string, question: string, messageId?: number) => Promise<string>;
    configPath: string;
    clock?: () => number;
  },
  port: number = c.dashboardPort,
) {
  let busy = false,
    closed = false,
    draining: Promise<void> | undefined;
  function pump() {
    if (closed || draining || !store.nextQuestion()) return;
    draining = (async () => {
      const lock = new DatabaseSync(join(c.stateDir, "conversation-lock.sqlite"));
      try {
        try {
          lock.exec("BEGIN EXCLUSIVE");
        } catch {
          return;
        }
        while (!closed) {
          const m = store.nextQuestion();
          if (!m) break;
          store.db.prepare("UPDATE inbox SET status='processing' WHERE id=?").run(m.id);
          try {
            const answer = await askTicket(
              m.ticket,
              m.text || "Explain the attached files.",
              Number(m.id),
            );
            store.finishQuestion(m.id, answer, true);
          } catch {
            store.finishQuestion(
              m.id,
              "Could not answer. Check the provider and Liam, then send again.",
              false,
            );
          }
        }
      } finally {
        lock.close();
      }
    })()
      .catch((e) => console.error(e.message))
      .finally(() => {
        draining = undefined;
      });
  }
  const server = createServer(async (req, res) => {
    const send = (code: number, data: unknown, type = "application/json") => {
      res.writeHead(code, {
        "content-type": type + "; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy":
          "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
      });
      const responseBody =
        type === "application/json"
          ? JSON.stringify(data)
          : z.union([z.string(), z.instanceof(Uint8Array)]).parse(data);
      res.end(responseBody);
    };
    try {
      const host = req.headers.host;
      const address = server.address();
      if (!address || typeof address === "string")
        return send(503, { error: "Dashboard is not listening" });
      const p = address.port;
      if (typeof host !== "string" || !["127.0.0.1:" + p, "localhost:" + p].includes(host))
        return send(403, { error: "Local access only" });
      const url = new URL(req.url ?? "/", "http://" + host);
      if (req.method === "GET" && url.pathname === "/api/overview") {
        const trackerUser = store.trackerUser();
        return send(200, {
          notifications: store.notifications(),
          daemon: health(store),
          tenant: c.tenant,
          capacity: 1,
          checkCapacity: c.maxConcurrentChecks,
          tracker: c.tracker.type,
          activeStatus: c.status,
          globalMode: store.workMode(),
          preferences: {
            contentWidth: store.preference("dashboard.contentWidth") ?? "centered",
          },
          jobs: store
            .jobs()
            .filter((j) => !!trackerUser && j.assignedToMe === true && j.trackedBy === trackerUser)
            .map((j) => brief(j, c, store.control(j.key), health(store))),
        });
      }
      if (req.method === "GET" && url.pathname === "/api/worker-output")
        return send(200, { ...store.workerOutput(), status: health(store).status });
      if (req.method === "GET" && url.pathname === "/api/configuration")
        return send(200, await readSetupConfiguration(configPath));
      if (req.method === "GET" && url.pathname === "/api/configuration/statuses") {
        const project = url.searchParams.get("project") ?? "";
        if (!c.projects[project]) return send(400, { error: "Unknown project" });
        try {
          return send(200, { statuses: (await tracker.statuses?.(project)) ?? [] });
        } catch {
          return send(502, { error: "Could not load statuses from the configured tracker" });
        }
      }
      if (req.method === "POST" && url.pathname === "/api/configuration") {
        if (
          req.headers.origin !== "http://" + host ||
          req.headers["content-type"]?.split(";")[0] !== "application/json"
        )
          return send(403, { error: "Same-origin JSON required" });
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 16000) return send(413, { error: "Configuration is too large" });
        }
        try {
          const updated = await updateSetupConfiguration(configPath, JSON.parse(body));
          return send(200, { saved: true, updated, restartRequired: true });
        } catch (error) {
          return send(400, {
            error: error instanceof Error ? error.message : "Invalid configuration",
          });
        }
      }
      if (req.method === "POST" && url.pathname === "/api/queue/remove") {
        if (
          req.headers.origin !== "http://" + host ||
          req.headers["content-type"]?.split(";")[0] !== "application/json"
        )
          return send(403, { error: "Same-origin JSON required" });
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 1000) return send(413, { error: "Request is too large" });
        }
        try {
          const { key } = z
            .strictObject({ key: z.string().regex(/^[A-Z][A-Z0-9_]*-\d+$/) })
            .parse(JSON.parse(body));
          store.removeFromQueue(key);
          return send(200, { saved: true });
        } catch (error) {
          return send(400, {
            error: error instanceof Error ? error.message : "Invalid queue removal",
          });
        }
      }
      if (
        req.method === "POST" &&
        ["/api/workstreams/control", "/api/queue/reorder", "/api/preferences/layout"].includes(
          url.pathname,
        )
      ) {
        if (
          req.headers.origin !== "http://" + host ||
          req.headers["content-type"]?.split(";")[0] !== "application/json"
        )
          return send(403, { error: "Same-origin JSON required" });
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 64_000) return send(413, { error: "Request is too large" });
        }
        if (url.pathname === "/api/preferences/layout") {
          try {
            const input = layoutPreferenceCommand.parse(JSON.parse(body));
            return send(200, {
              ...(input.contentWidth
                ? {
                    contentWidth: store.setPreference("dashboard.contentWidth", input.contentWidth),
                  }
                : {}),
            });
          } catch {
            return send(400, { error: "Invalid layout preference" });
          }
        }
        if (url.pathname === "/api/workstreams/control") {
          try {
            const input = globalModeCommand.parse(JSON.parse(body));
            return send(200, { mode: store.setWorkMode(input.mode) });
          } catch {
            return send(400, { error: "Invalid workstream mode" });
          }
        }
        try {
          const input = queueOrderCommand.parse(JSON.parse(body));
          store.reorderQueue(input.keys);
          return send(200, { saved: true });
        } catch (error) {
          return send(400, {
            error: error instanceof Error ? error.message : "Invalid queue order",
          });
        }
      }
      const reviewRoute = url.pathname.match(
        /^\/api\/tickets\/([A-Z][A-Z0-9_]*-\d+)\/plan-review$/,
      );
      if (req.method === "POST" && reviewRoute) {
        const j = store.job(reviewRoute[1]);
        if (!j || j.assignedToMe !== true || j.trackedBy !== store.trackerUser())
          return send(404, { error: "Unknown ticket" });
        if (
          req.headers.origin !== "http://" + host ||
          req.headers["content-type"]?.split(";")[0] !== "application/json"
        )
          return send(403, { error: "Same-origin JSON required" });
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 5000) return send(413, { error: "Review comment is too long" });
        }
        let input;
        try {
          input = z
            .strictObject({
              action: z.enum(["approve", "request-changes", "reject"]),
              comment: z.string().max(4000).optional(),
            })
            .parse(JSON.parse(body));
        } catch {
          return send(400, { error: "Invalid plan review" });
        }
        if (j.op?.phase !== "approval" || !j.op.plan)
          return send(409, { error: "This ticket has no plan awaiting review" });
        if (j.op.dashboardReview)
          return send(409, { error: "A plan review decision is already queued" });
        if (input.action !== "approve" && !input.comment?.trim())
          return send(400, { error: "Add a comment for this decision" });
        j.op.dashboardReview = { action: input.action, comment: input.comment?.trim() };
        store.save(j, "dashboard-review", {
          action: input.action,
          comment: input.comment?.trim() ?? "",
        });
        return send(200, { saved: true });
      }
      const commentApprovalRoute = url.pathname.match(
        /^\/api\/tickets\/([A-Z][A-Z0-9_]*-\d+)\/comment-approval$/,
      );
      const trackerUpdateApprovalRoute = url.pathname.match(
        /^\/api\/tickets\/([A-Z][A-Z0-9_]*-\d+)\/tracker-update-approval$/,
      );
      if (req.method === "POST" && trackerUpdateApprovalRoute) {
        const j = store.job(trackerUpdateApprovalRoute[1]);
        if (!j || j.assignedToMe !== true || j.trackedBy !== store.trackerUser())
          return send(404, { error: "Unknown ticket" });
        if (
          req.headers.origin !== "http://" + host ||
          req.headers["content-type"]?.split(";")[0] !== "application/json"
        )
          return send(403, { error: "Same-origin JSON required" });
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 1000) return send(413, { error: "Approval request is too large" });
        }
        let input;
        try {
          input = z
            .strictObject({ id: z.uuid(), decision: z.enum(["approve", "reject"]) })
            .parse(JSON.parse(body));
        } catch {
          return send(400, { error: "Invalid tracker update decision" });
        }
        const pending = j.pendingTrackerUpdates?.find((update) => update.id === input.id);
        if (!pending) return send(409, { error: "This tracker update is no longer pending" });
        if (input.decision === "approve") {
          if (!tracker.transition)
            return send(409, { error: "Tracker status updates are unsupported" });
          try {
            const current = await tracker.issue(j.key);
            await tracker.transition(j.key, pending.status, {
              assignee: store.trackerUser() ?? "",
              source: current.status ?? pending.source,
            });
            j.trackerStatus = pending.status;
          } catch (error) {
            return send(409, {
              error: error instanceof Error ? error.message : "Tracker rejected the status update",
            });
          }
        }
        j.pendingTrackerUpdates = (j.pendingTrackerUpdates ?? []).filter(
          (update) => update.id !== input.id,
        );
        store.save(j, "tracker-update-approval", { id: input.id, decision: input.decision });
        return send(200, { saved: true });
      }
      if (req.method === "POST" && commentApprovalRoute) {
        const j = store.job(commentApprovalRoute[1]);
        if (!j || j.assignedToMe !== true || j.trackedBy !== store.trackerUser())
          return send(404, { error: "Unknown ticket" });
        if (
          req.headers.origin !== "http://" + host ||
          req.headers["content-type"]?.split(";")[0] !== "application/json"
        )
          return send(403, { error: "Same-origin JSON required" });
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 1000) return send(413, { error: "Approval request is too large" });
        }
        let input;
        try {
          input = z
            .strictObject({ id: z.uuid(), decision: z.enum(["approve", "reject"]) })
            .parse(JSON.parse(body));
        } catch {
          return send(400, { error: "Invalid ticket comment decision" });
        }
        const pending = j.pendingTicketComment;
        if (!pending || pending.action !== "Post comment to ticket" || pending.id !== input.id)
          return send(409, { error: "This ticket comment is no longer awaiting approval" });
        if (input.decision === "approve") j.approvedTicketComment = pending.id;
        else {
          j.rejectedTicketComment = pending.fingerprint;
          delete j.pendingTicketComment;
          delete j.approvedTicketComment;
        }
        store.save(j, "ticket-comment-approval", { decision: input.decision, id: input.id });
        return send(200, { saved: true });
      }
      const releaseRoute = url.pathname.match(RELEASE_ROUTE);
      if (req.method === "POST" && releaseRoute) {
        const j = store.job(releaseRoute[1]);
        if (!j || j.assignedToMe !== true || j.trackedBy !== store.trackerUser())
          return send(404, { error: "Unknown ticket" });
        if (
          req.headers.origin !== "http://" + host ||
          req.headers["content-type"]?.split(";")[0] !== "application/json"
        )
          return send(403, { error: "Same-origin JSON required" });
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > RELEASE_BODY_LIMIT)
            return send(413, { error: "Release request is too large" });
        }
        let json: unknown;
        try {
          json = JSON.parse(body);
        } catch {
          return send(400, { error: INVALID_RELEASE_REQUEST });
        }
        const input = releaseCommand.safeParse(json);
        if (!input.success) return send(400, { error: INVALID_RELEASE_REQUEST });
        const { token, blocker } = input.data;
        const replay = store.hasRecordedCommand(j.key, "release", token, blocker);
        if (!replay && !liveDependencies(store, j).some((d) => d.blocker === blocker))
          return send(400, { error: notLiveBlocker(blocker, j.key) });
        try {
          return send(
            200,
            controlWorkstream(store, j.key, { kind: "release", token, text: blocker }),
          );
        } catch (error) {
          return send(409, {
            error: error instanceof Error ? error.message : "Release failed",
          });
        }
      }
      const route = url.pathname.match(
        /^\/api\/tickets\/([A-Z][A-Z0-9_]*-\d+)(\/(?:ask|control|messages|lessons\/correction))?$/,
      );
      if (route) {
        const j = store.job(route[1]);
        if (!j || j.assignedToMe !== true || j.trackedBy !== store.trackerUser())
          return send(404, { error: "Unknown ticket" });
        if (req.method === "GET" && !route[2]) {
          try {
            return send(200, detail(store, j, c, clock()));
          } catch (error) {
            if (!(error instanceof CorruptDependencyError)) throw error;
            console.error(error.message);
            return send(500, { error: error.message });
          }
        }
        if (req.method === "POST" && route[2]) {
          if (
            req.headers.origin !== "http://" + host ||
            req.headers["content-type"]?.split(";")[0] !== "application/json"
          )
            return send(403, { error: "Same-origin JSON required" });
          let body = "";
          for await (const chunk of req) {
            body += chunk;
            if (body.length > (route[2] === "/messages" ? 12 * 1024 * 1024 : 12000))
              return send(413, { error: "Question is too long" });
          }
          if (route[2] === "/messages") {
            let m;
            try {
              m = message.parse(JSON.parse(body));
            } catch {
              return send(400, { error: "Invalid message or attachment limit exceeded" });
            }
            try {
              store.enqueue(j.key, m);
            } catch (e) {
              return send(409, {
                error: e instanceof Error ? e.message : "Message could not be queued",
              });
            }
            setImmediate(pump);
            return send(202, { token: m.token });
          }
          if (route[2] === "/control") {
            let input;
            try {
              input = controlCommand.parse(JSON.parse(body));
            } catch {
              return send(400, { error: "Invalid workstream command" });
            }
            try {
              return send(200, controlWorkstream(store, j.key, input));
            } catch (error) {
              return send(409, {
                error: error instanceof Error ? error.message : "Workstream command failed",
              });
            }
          }
          if (route[2] === "/lessons/correction") {
            let correction;
            try {
              correction = z.string().trim().min(1).max(4000).parse(JSON.parse(body).correction);
            } catch {
              return send(400, { error: "Enter a correction of up to 4000 characters" });
            }
            store.recordOutcome(j.key, "correction", {
              correction,
              corrects: store.latestLesson(j.key)?.id ?? null,
              source: "operator",
              status: "corrected",
            });
            return send(201, { saved: true });
          }
          let question;
          try {
            question = askRequest.parse(JSON.parse(body)).question;
          } catch {
            return send(400, { error: "Expected a question of 1 to 4000 characters" });
          }
          if (typeof question !== "string" || !question.trim() || question.length > 4000)
            return send(400, { error: "Enter a question of up to 4000 characters" });
          if (busy) return send(429, { error: "Another question is being answered" });
          busy = true;
          try {
            const reply = await ResultAsync.fromPromise(
              askTicket(j.key, question.trim()),
              () =>
                "Q&A is unavailable. Check the configured provider login, bundled skill files and Liam service.",
            );
            return reply.match(
              (answer) => send(200, { answer }),
              (error) => send(503, { error }),
            );
          } finally {
            busy = false;
          }
        }
        return send(405, { error: "Method not allowed" });
      }
      const path = url.pathname === "/" ? "/index.html" : url.pathname;
      if (req.method !== "GET" || !allowedFile.test(path)) return send(404, { error: "Not found" });
      try {
        const extension = z.enum([".js", ".css", ".html", ".svg"]).parse(extname(path));
        return send(200, await readFile(join(root, path)), mime[extension]);
      } catch {
        return send(404, { error: "Dashboard assets are missing. Run npm run build." });
      }
    } catch (error) {
      if (!res.headersSent) send(500, { error: "Dashboard request failed" });
      console.error(error instanceof Error ? error.message : "Unknown dashboard error");
    }
  });
  server.requestTimeout = 30000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const timer = setInterval(pump, 1500);
  server.once("close", () => {
    closed = true;
    clearInterval(timer);
  });
  return Object.assign(server, {
    drainMessages: async () => {
      await draining;
    },
  });
}
