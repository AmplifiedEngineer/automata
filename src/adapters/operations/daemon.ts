import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { identity } from "#/src/adapters/issues/issue-tracker.factory.ts";
import { Engine } from "#/src/application/workstreams.ts";
import { terminateCommands } from "#/src/adapters/runtime/process.ts";
import { needsOperatorAction, retryDelayMs } from "#/src/domain/retry-policy.ts";
import type { Store } from "#/src/adapters/journal/sqlite-journal.ts";
import type { Config } from "#/src/adapters/configuration/schema.ts";
import type { IssueTracker } from "#/src/application/ports/issue-tracker.ts";
import type { PullRequests, Memory } from "#/src/application/ports/workflow.ts";
import type { Worker } from "#/src/adapters/agents/git-workspace.ts";

const HEARTBEAT_MS = 5000;
export const STALE_MS = HEARTBEAT_MS * 4;
const SHUTDOWN_MS = 30000;
const REVIEW_SIGNAL_CHECK_MS = 1000;

async function waitForReviewSignal(
  store: Store,
  timeoutMs: number,
  signal: AbortSignal,
  afterRevision: number,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const revision = store.reviewSignalRevision();
    if (revision > afterRevision) return revision;
    await delay(Math.min(REVIEW_SIGNAL_CHECK_MS, deadline - Date.now()), undefined, { signal });
  }
  return Math.max(afterRevision, store.reviewSignalRevision());
}

export async function runDaemon({
  c,
  store,
  tracker,
  gh,
  worker,
  memory,
}: {
  c: Config;
  store: Store;
  tracker: IssueTracker;
  gh: PullRequests & { init(): Promise<void> };
  worker: Worker & { preflight(): Promise<void> };
  memory: Memory & { close(): void };
}) {
  const lock = new DatabaseSync(join(c.stateDir, "daemon-lock.sqlite"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    throw Error("Another daemon or polling cycle owns this state directory", { cause: error });
  }
  store.interruptOpenRuns();
  store.expireToolOutput(c.toolOutput);
  const controller = new AbortController();
  const consoleLevels = ["log", "info", "warn", "error", "debug"] as const;
  const originalConsole: Pick<Console, (typeof consoleLevels)[number]> = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };
  for (const level of consoleLevels) {
    const original = originalConsole[level];
    console[level] = (...values) => {
      const line = values
        .map((value) => {
          if (value instanceof Error) return value.stack ?? value.message;
          if (typeof value === "string") return value;
          try {
            return JSON.stringify(value);
          } catch {
            return String(value);
          }
        })
        .join(" ");
      try {
        store.appendWorkerOutput(
          new Date().toISOString() + " " + level.toUpperCase() + " " + line + "\n",
        );
      } catch {
        /* Keep console output available if the local journal is unavailable. */
      }
      original.apply(console, values);
    };
  }
  const state: {
    pid: number;
    startedAt: number;
    status: string;
    lastPoll: number | null;
    error: string | null;
    retryAt: number | null;
  } = {
    pid: process.pid,
    startedAt: Date.now(),
    status: "starting",
    lastPoll: null,
    error: null,
    retryAt: null,
  };
  let engine: Engine | undefined;
  let attempts = 0,
    reviewRevision = store.reviewSignalRevision(),
    deadline: ReturnType<typeof setTimeout> | undefined;
  const heartbeat = () =>
    store.heartbeat({
      ...state,
      active: [...(engine?.active.keys() ?? [])],
      queued: [...(engine?.queue.keys() ?? [])],
      checks: worker.checkCapacity,
    });
  console.info("Master orchestrator started", {
    pid: state.pid,
    tenant: c.tenant,
    tracker: c.tracker.type,
  });
  const stop = () => {
    if (controller.signal.aborted) return;
    state.status = "stopping";
    heartbeat();
    engine?.stopScheduling();
    controller.abort();
    deadline = setTimeout(() => {
      // Verified work and external deliveries are already journalled before publication.
      terminateCommands();
      memory.close();
      state.status = "stopped";
      heartbeat();
      process.exit(0);
    }, SHUTDOWN_MS);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  const timer = setInterval(heartbeat, HEARTBEAT_MS);
  try {
    heartbeat();
    while (!controller.signal.aborted) {
      let wait = c.intervalSeconds * 1000;
      try {
        if (!engine) {
          console.info("Preflight started");
          await worker.preflight();
          const [me] = await Promise.all([identity(tracker), gh.init()]);
          if (controller.signal.aborted) break;
          if (me.isErr()) throw me.error.cause;
          store.bindTracker(tracker, c, me.value);
          engine = new Engine(
            c,
            { journal: store, tracker, pullRequests: gh, workspace: worker, memory },
            me.value,
          );
          console.info("Preflight complete. Workstream engine is ready.");
        }
        console.info("Polling tracker and scheduling work");
        await engine.tick({ background: true });
        if (controller.signal.aborted) break;
        if (engine.discoveryError) throw Error(engine.discoveryError);
        attempts = 0;
        state.status = "running";
        state.error = null;
        state.lastPoll = Date.now();
        console.info("Poll complete", { active: engine.active.size, queued: engine.queue.size });
      } catch (error) {
        if (controller.signal.aborted) break;
        const operatorAction = needsOperatorAction(error);
        state.status = operatorAction ? "needs-attention" : "retrying";
        state.error = error instanceof Error ? error.message : String(error);
        wait = operatorAction ? 60_000 : Math.min(300000, retryDelayMs(++attempts));
        console.error(state.error);
      }
      state.retryAt = Date.now() + wait;
      heartbeat();
      try {
        reviewRevision = await waitForReviewSignal(store, wait, controller.signal, reviewRevision);
      } catch (error) {
        if (!(error instanceof Error && error.name === "AbortError")) throw error;
      }
    }
    engine?.stopScheduling();
    await engine?.drain();
    await engine?.flushingMemory;
  } finally {
    clearInterval(timer);
    clearTimeout(deadline);
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    for (const level of consoleLevels) console[level] = originalConsole[level];
    state.status = "stopped";
    state.retryAt = null;
    try {
      heartbeat();
    } finally {
      lock.close();
    }
  }
}
