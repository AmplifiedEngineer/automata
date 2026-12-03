import { test } from "./support/bun-test.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/adapters/journal/sqlite-journal.ts";
import { LocalJournalMemory, ResilientMemory } from "../src/adapters/memory/resilient.ts";
import { Semaphore } from "../src/adapters/runtime/semaphore.ts";
import { needsOperatorAction, retryAfterMs, retryDelayMs } from "../src/domain/retry-policy.ts";
import { recommendSetup } from "../src/adapters/operations/setup-wizard.ts";

test("retry policy adds jitter, honours Retry-After and recognises operator blockers", () => {
  assert.equal(
    retryDelayMs(1, () => 0),
    2500,
  );
  assert.equal(
    retryDelayMs(1, () => 1),
    5000,
  );
  assert.equal(
    retryDelayMs(99, () => 1),
    900000,
  );
  assert.equal(retryAfterMs(new Error("Retry-After: 12")), 12000);
  assert.equal(retryAfterMs(new Error("Retry-After: 99999")), 900000);
  assert.equal(needsOperatorAction(new Error("spawn codex ENOENT")), true);
  assert.equal(
    needsOperatorAction(new Error("claude exited 1: Not logged in · Please run /login")),
    true,
  );
  assert.equal(
    needsOperatorAction(new Error("HTTP 403 secondary rate limit; Retry-After: 12")),
    false,
  );
  assert.equal(needsOperatorAction(new Error("socket timed out")), false);
});

test("verification semaphore bounds parallel containers and releases after failure", async () => {
  const slots = new Semaphore(1);
  let active = 0,
    maximum = 0;
  const task = async () =>
    slots.run(async () => {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    });
  await Promise.all([task(), task(), task()]);
  assert.equal(maximum, 1);
  await assert.rejects(
    slots.run(async () => {
      throw Error("failed check");
    }),
    /failed check/,
  );
  assert.equal(await slots.run(async () => "released"), "released");
});

test("setup recommends installed Jira and container tools and one available provider", () => {
  assert.deepEqual(
    recommendSetup({
      twg: "/bin/twg",
      acli: null,
      gh: "/bin/gh",
      codex: null,
      claude: "/bin/claude",
      podman: null,
      docker: "/bin/docker",
    }),
    {
      recommendedTracker: "jira",
      recommendedContainer: "docker",
      recommendedProvider: "claude",
    },
  );
  assert.equal(
    recommendSetup({
      twg: null,
      acli: null,
      gh: "/bin/gh",
      codex: null,
      claude: null,
      podman: null,
      docker: null,
    }).recommendedTracker,
    "github",
  );
});

test("local journal memory excludes unreviewed lessons and keeps Liam exports queued during outage", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ae-memory-fallback-"));
  const store = new Store(dir);
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const job = {
    key: "DEMO-1",
    project: "DEMO",
    repo: "Org/Repo",
    base: "main",
    branch: "agent/demo-1",
    seen: {},
    pr: null,
    op: null,
  };
  store.save(job, "lesson", {
    observation: "Do not use this yet",
    status: "pending human feedback",
  });
  store.save(job, "completed-change", { report: "Parser now handles empty input safely." });
  const local = new LocalJournalMemory(store);
  const primary = {
    async sync() {
      throw Error("liamd ENOENT");
    },
    async recall() {
      throw Error("liamd ENOENT");
    },
  };
  let now = 100;
  const memory = new ResilientMemory(primary, local, { now: () => now, retryBaseMs: 10 });
  t.after(() => memory.close());
  await memory.sync(store);
  const recalled = await memory.recall("org/repo", "parser empty input");
  assert.match(recalled.text, /handles empty input safely/);
  assert.doesNotMatch(recalled.text, /Do not use this yet/);
  assert.deepEqual(recalled.degraded, ["liam_unavailable", "local_journal_memory"]);
  assert.ok(store.unexported(store.memoryWatermark()).length > 0);
  assert.equal(memory.mode, "local-journal");
  primary.sync = async () => {};
  primary.recall = async () => ({ text: "Shared Liam memory", degraded: [] });
  now += 11;
  await memory.sync(store);
  assert.equal((await memory.recall("org/repo", "parser")).text, "Shared Liam memory");
  assert.equal(memory.mode, "liam");
});
