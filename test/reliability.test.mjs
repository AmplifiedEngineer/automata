import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CorruptDependencyError, Store } from "../src/adapters/journal/sqlite-journal.ts";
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
  store.save(job, "completed-change", {
    report: "Parser now handles empty input safely.",
  });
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
  const memory = new ResilientMemory(primary, local, {
    now: () => now,
    retryBaseMs: 10,
  });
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

const REPO = "Org/Repo";
const BASE = "main";

const ticket = (key, extra = {}) => ({
  key,
  project: "DEMO",
  repo: REPO,
  base: BASE,
  branch: `agent/${key.toLowerCase()}`,
  seen: {},
  pr: null,
  op: null,
  ...extra,
});

const operation = {
  phase: "build",
  target: "x",
  prior: null,
  version: "1",
  attempt: 0,
};

async function openStore(t, clock = () => 0) {
  const dir = await mkdtemp(join(tmpdir(), "ae-dependencies-"));
  const store = new Store(dir, clock);
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, store };
}

test("a repeated replace keeps the earlier since for a pair that stays", async (t) => {
  // Arrange
  let now = 1000;
  const { store } = await openStore(t, () => now);
  store.replaceDependencies("DEMO-2", "build", [{ blocker: "DEMO-1", paths: ["src/a.ts"] }]);
  // Act
  now = 2000;
  store.replaceDependencies("DEMO-2", "review", [
    { blocker: "DEMO-1", paths: ["src/a.ts", "src/b.ts"] },
  ]);
  // Assert
  assert.deepEqual(store.dependencies("DEMO-2"), [
    {
      blocker: "DEMO-1",
      gate: "review",
      paths: ["src/a.ts", "src/b.ts"],
      since: 1000,
    },
  ]);
});

test("a replace deletes pairs that left and stamps new pairs with the clock", async (t) => {
  // Arrange
  let now = 1000;
  const { store } = await openStore(t, () => now);
  store.replaceDependencies("DEMO-3", "build", [
    { blocker: "DEMO-1", paths: ["src/a.ts"] },
    { blocker: "DEMO-2", paths: ["src/a.ts"] },
  ]);
  // Act
  now = 3000;
  store.replaceDependencies("DEMO-3", "build", [{ blocker: "DEMO-2", paths: ["src/a.ts"] }]);
  // Assert
  assert.deepEqual(
    store.dependencies("DEMO-3").map((d) => [d.blocker, d.since]),
    [["DEMO-2", 1000]],
  );
});

test("a corrupt dependency row is rejected", async (t) => {
  // Arrange
  const { store } = await openStore(t);
  store.db
    .prepare("INSERT INTO ticket_dependencies(waiter,blocker,gate,paths,since) VALUES(?,?,?,?,?)")
    .run("DEMO-2", "DEMO-1", "build", "not json", 1);
  // Act and Assert
  assert.throws(() => store.dependencies("DEMO-2"), CorruptDependencyError);
  assert.throws(() => store.dependencies("DEMO-2"), /DEMO-2 on DEMO-1 is corrupt/);
});

test("a released blocker is not a live blocker and a second release is rejected", async (t) => {
  // Arrange
  const store = await waitingStore(t);
  store.recordOperatorCommand("DEMO-2", { kind: "release", token: "release-1", text: "DEMO-1" });
  // Act and Assert
  assert.deepEqual(store.liveDependencies("DEMO-2"), []);
  assert.throws(
    () =>
      store.recordOperatorCommand("DEMO-2", {
        kind: "release",
        token: "release-2",
        text: "DEMO-1",
      }),
    /DEMO-1 is not a live blocker of DEMO-2/,
  );
});

test("a stored job with a malformed dependency field is rejected and the error names the field", async (t) => {
  // Arrange
  const { store } = await openStore(t);
  const operation = { phase: "build", target: "codex", version: "1" };
  const malformed = [
    ["claimedPaths", { claimedPaths: "src/a.ts" }],
    ["waitingOn", { waitingOn: "DEMO-1" }],
    ["changedPaths", { changedPaths: "src/a.ts" }],
    ["commandFloor", { op: { ...operation, commandFloor: -1 } }],
    ["expectedPaths", { op: { ...operation, plan: { expectedPaths: "src/a.ts" } } }],
  ];
  for (const [field, extra] of malformed) {
    store.db
      .prepare("INSERT OR REPLACE INTO jobs(key,body) VALUES(?,?)")
      .run(
        "DEMO-1",
        JSON.stringify({ key: "DEMO-1", repo: REPO, base: BASE, branch: "b", ...extra }),
      );
    // Act and Assert
    assert.throws(() => store.job("DEMO-1"), new RegExp(field));
  }
});

test("a journal file from before the dependency table still opens", async (t) => {
  // Arrange
  const dir = await mkdtemp(join(tmpdir(), "ae-old-journal-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const old = new DatabaseSync(join(dir, "harness.sqlite"));
  old.exec(`CREATE TABLE jobs (key TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE events (id INTEGER PRIMARY KEY, key TEXT, repo TEXT, kind TEXT, body TEXT, at TEXT DEFAULT CURRENT_TIMESTAMP);`);
  old.prepare("INSERT INTO jobs VALUES (?,?)").run("DEMO-1", JSON.stringify(ticket("DEMO-1")));
  old.close();
  // Act
  const store = new Store(dir);
  t.after(() => store.close());
  // Assert
  assert.equal(store.job("DEMO-1")?.key, "DEMO-1");
  assert.deepEqual(store.dependencies("DEMO-1"), []);
});

test("peers keeps a no-op ticket with an open PR and drops a stopped one", async (t) => {
  // Arrange
  const { store } = await openStore(t);
  store.save(ticket("DEMO-1", { pr: 7, queuePriority: 1 }), "opened");
  store.save(ticket("DEMO-2", { op: operation, changedPaths: ["src/a.ts"] }), "started");
  store.save(ticket("DEMO-3", { pr: 8, terminal: "stopped" }), "stopped");
  store.save(ticket("DEMO-4"), "idle");
  store.save(ticket("DEMO-5", { pr: 9, base: "other" }), "opened");
  store.save(ticket("DEMO-6", { pr: 10 }), "opened");
  // Act
  const peers = store.peers("org/repo", BASE, "DEMO-6");
  // Assert
  assert.deepEqual(peers.map((p) => p.key).sort(), ["DEMO-1", "DEMO-2"]);
  const first = peers.find((p) => p.key === "DEMO-1");
  assert.equal(first.queuePriority, 1);
  assert.equal(typeof first.firstEventId, "number");
  assert.deepEqual(peers.find((p) => p.key === "DEMO-2").changedPaths, ["src/a.ts"]);
});

test("peers keeps a ticket that only holds claimed paths and drops one the operator stopped", async (t) => {
  // Arrange
  const { store } = await openStore(t);
  store.save(ticket("DEMO-1", { claimedPaths: ["src/a.ts"] }), "claimed");
  store.save(ticket("DEMO-2", { pr: 8, claimedPaths: ["src/b.ts"] }), "opened");
  store.save(ticket("DEMO-6", { pr: 10 }), "opened");
  store.recordOperatorCommand("DEMO-2", { kind: "stop", token: "stop-token" });
  // Act
  const peers = store.peers("org/repo", BASE, "DEMO-6");
  // Assert
  assert.deepEqual(
    peers.map((p) => p.key),
    ["DEMO-1"],
  );
  assert.deepEqual(peers[0].claimedPaths, ["src/a.ts"]);
});

test("50 wait events from one ticket do not push another ticket's question out of notifications", async (t) => {
  // Arrange
  const { store } = await openStore(t);
  store.save(ticket("DEMO-1"), "question", { message: "Which database?" });
  store.replaceDependencies("DEMO-2", "build", [{ blocker: "DEMO-1", paths: ["src/a.ts"] }]);
  // Act
  for (let i = 0; i < 50; i++)
    store.save(ticket("DEMO-2"), "dependency-wait", { message: `wait ${i}` });
  const listed = store.notifications();
  // Assert
  assert.ok(listed.some((n) => n.key === "DEMO-1" && n.kind === "question"));
  assert.equal(listed.filter((n) => n.key === "DEMO-2").length, 1);
  assert.match(listed.find((n) => n.key === "DEMO-2").message, /wait 49/);
});

test("a cleared wait is not listed in notifications", async (t) => {
  // Arrange
  const { store } = await openStore(t);
  store.replaceDependencies("DEMO-2", "build", [{ blocker: "DEMO-1", paths: ["src/a.ts"] }]);
  store.save(ticket("DEMO-2"), "dependency-wait", { message: "waiting" });
  assert.equal(store.notifications().length, 1);
  // Act
  store.replaceDependencies("DEMO-2", "build", []);
  // Assert
  assert.deepEqual(store.notifications(), []);
});

const waitingStore = async (t) => {
  const { store } = await openStore(t);
  store.save(ticket("DEMO-1", { claimedPaths: ["src/a.ts"] }), "opened");
  store.save(ticket("DEMO-2"), "waiting");
  store.replaceDependencies("DEMO-2", "build", [{ blocker: "DEMO-1", paths: ["src/a.ts"] }]);
  return store;
};

test("a release of a live blocker shows in the control state", async (t) => {
  // Arrange
  const store = await waitingStore(t);
  // Act
  const state = store.recordOperatorCommand("DEMO-2", {
    kind: "release",
    token: "release-1",
    text: "DEMO-1",
  });
  // Assert
  assert.deepEqual(state.released, ["DEMO-1"]);
  assert.deepEqual(store.control("DEMO-2").notes, []);
});

test("a repeated release token with the same blocker is a no-op", async (t) => {
  // Arrange
  const store = await waitingStore(t);
  const command = { kind: "release", token: "release-1", text: "DEMO-1" };
  store.recordOperatorCommand("DEMO-2", command);
  const events = store.events("DEMO-2").length;
  // Act
  const state = store.recordOperatorCommand("DEMO-2", command);
  // Assert
  assert.deepEqual(state.released, ["DEMO-1"]);
  assert.equal(store.events("DEMO-2").length, events);
});

test("a release token reused with another blocker is rejected", async (t) => {
  // Arrange
  const store = await waitingStore(t);
  store.recordOperatorCommand("DEMO-2", { kind: "release", token: "release-1", text: "DEMO-1" });
  // Act
  const reuse = () =>
    store.recordOperatorCommand("DEMO-2", { kind: "release", token: "release-1", text: "DEMO-3" });
  // Assert
  assert.throws(reuse, /Command id already used/);
});

test("releasing a ticket that is not a live blocker is rejected", async (t) => {
  // Arrange
  const store = await waitingStore(t);
  // Act
  const release = () =>
    store.recordOperatorCommand("DEMO-2", { kind: "release", token: "release-2", text: "DEMO-9" });
  // Assert
  assert.throws(release, /not a live blocker/);
  assert.deepEqual(store.control("DEMO-2").released, []);
});

const statementsForPeers = async (t, count) => {
  const { store } = await openStore(t);
  for (let i = 1; i <= count; i++)
    store.save(ticket(`DEMO-${i}`, { op: operation, changedPaths: [`src/${i}.ts`] }), "started");
  const prepare = store.db.prepare.bind(store.db);
  let statements = 0;
  store.db.prepare = (sql) => {
    statements++;
    return prepare(sql);
  };
  const peers = store.peers(REPO, BASE, "DEMO-1");
  store.db.prepare = prepare;
  return { statements, peers };
};

test("peers reads the journal with a statement count that does not grow with the ticket count", async (t) => {
  // Arrange
  const few = await statementsForPeers(t, 5);
  // Act
  const many = await statementsForPeers(t, 50);
  // Assert
  assert.equal(few.peers.length, 4);
  assert.equal(many.peers.length, 49);
  assert.equal(many.statements, few.statements);
});

test("peers leaves out a stopped ticket and keeps the first event id of the others", async (t) => {
  // Arrange
  const { store } = await openStore(t);
  store.save(ticket("DEMO-1", { op: operation }), "started");
  store.save(ticket("DEMO-2", { op: operation }), "started");
  store.save(ticket("DEMO-3", { op: operation }), "started");
  store.recordOperatorCommand("DEMO-2", { kind: "stop", token: "stop-1" });
  // Act
  const peers = store.peers(REPO, BASE, "DEMO-1");
  // Assert
  assert.deepEqual(
    peers.map((p) => p.key),
    ["DEMO-3"],
  );
  assert.equal(peers[0].firstEventId, store.firstEventId("DEMO-3"));
});

test("a release from an earlier operation no longer counts once a new operation starts", async (t) => {
  // Arrange
  const store = await waitingStore(t);
  store.recordOperatorCommand("DEMO-2", { kind: "release", token: "release-1", text: "DEMO-1" });
  assert.deepEqual(store.control("DEMO-2").released, ["DEMO-1"]);
  const next = { ...operation, commandFloor: store.control("DEMO-2").commandRevision };
  // Act
  store.save(ticket("DEMO-2", { op: next }), "received");
  // Assert
  assert.deepEqual(store.control("DEMO-2").released, []);
  store.recordOperatorCommand("DEMO-2", { kind: "release", token: "release-2", text: "DEMO-1" });
  assert.deepEqual(store.control("DEMO-2").released, ["DEMO-1"]);
});
