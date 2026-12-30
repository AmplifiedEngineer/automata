import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/adapters/journal/sqlite-journal.ts";
import { settings } from "../src/adapters/configuration/schema.ts";

const START = Date.UTC(2026, 0, 1);
const DAY = 24 * 60 * 60 * 1000;
const state = (over = {}) => ({
  key: "DEMO-1",
  repo: "example/repo",
  seen: {},
  pr: null,
  op: { phase: "plan", target: "issue", version: "1", prior: null, attempt: 0 },
  ...over,
});

async function journal(t) {
  const dir = await mkdtemp(join(tmpdir(), "ae-run-journal-"));
  const time = { now: START };
  const store = new Store(dir, () => time.now);
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, store, time };
}
const steps = (store, run) =>
  store.db
    .prepare(
      "SELECT text,call,tool,target,started,ended,failed,output FROM run_steps WHERE run_id=? ORDER BY id",
    )
    .all(run)
    .map((row) => ({ ...row }));

test("a journal from before this change opens and reads old runs as not recorded", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ae-old-journal-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const old = new DatabaseSync(join(dir, "harness.sqlite"));
  old.exec(`CREATE TABLE agent_runs(id INTEGER PRIMARY KEY,ticket TEXT NOT NULL,stage TEXT NOT NULL,provider TEXT NOT NULL,started INTEGER NOT NULL,ended INTEGER,outcome TEXT,manifest TEXT,output TEXT);
    INSERT INTO agent_runs(ticket,stage,provider,started,ended,outcome) VALUES('DEMO-1','plan','codex',1,2,'completed');`);
  old.close();
  const store = new Store(dir);
  t.after(() => store.close());
  const row = store.db.prepare("SELECT recorded,input_tokens,attempt FROM agent_runs").get();
  assert.deepEqual({ ...row }, { recorded: 0, input_tokens: null, attempt: null });
  assert.equal(store.runs("DEMO-1").length, 1);
});

test("a run keeps text and tool calls in order, with its tokens and attempt", async (t) => {
  const { store, time } = await journal(t);
  store.save(state({ op: { ...state().op, phase: "build", attempt: 2 } }), "repair");
  const run = store.startRun("DEMO-1", "implement", "codex");
  store.markRunRecorded(run);
  store.recordRunText(run, "I'll run the tests.");
  store.startToolCall(run, { call: "a", tool: "Shell", target: "npm test" });
  time.now += 1500;
  store.endToolCall(run, { call: "a", failed: true, output: "1 failed" }, "short");
  store.endToolCall(
    run,
    { call: "b", failed: false, output: "", tool: "Web", target: "node docs" },
    "short",
  );
  store.recordUsage(run, { input: 10, cached: 5, output: 2 });
  store.recordUsage(run, { input: 1, cached: 0, output: 1 });

  const [text, shell, web] = steps(store, run);
  assert.equal(text.text, "I'll run the tests.");
  assert.deepEqual(
    [shell.tool, shell.target, shell.ended - shell.started, shell.failed, shell.output],
    ["Shell", "npm test", 1500, 1, "1 failed"],
  );
  assert.deepEqual([web.tool, web.target, web.failed], ["Web", "node docs", 0]);
  const row = store.db
    .prepare("SELECT attempt,recorded,input_tokens,cached_tokens,output_tokens FROM agent_runs")
    .get();
  assert.deepEqual(Object.values(row), [2, 1, 11, 5, 3]);
  assert.equal(store.runs("DEMO-1")[0].stream, "I'll run the tests.");
});

test("the end of an unknown call without a tool name is ignored", async (t) => {
  const { store } = await journal(t);
  const run = store.startRun("DEMO-1", "plan", "claude");
  store.endToolCall(run, { call: "missing", failed: false, output: "x" }, "short");
  assert.deepEqual(steps(store, run), []);
});

test("no stored step holds a secret", async (t) => {
  const { store } = await journal(t);
  const secret = ["gh", "p_", "a1B2".repeat(9)].join("");
  const run = store.startRun("DEMO-1", "plan", "claude");
  store.recordRunText(run, "The token is " + secret);
  store.startToolCall(run, { call: "a", tool: "Shell", target: "curl -H " + secret });
  store.endToolCall(run, { call: "a", failed: false, output: secret }, "full");
  assert.ok(!JSON.stringify(steps(store, run)).includes(secret));
});

for (const [mode, kept] of [
  ["short", null],
  ["full", "ok"],
])
  test(`${mode} mode after 31 days ${kept ? "keeps" : "deletes"} the output and keeps the call`, async (t) => {
    const { store, time } = await journal(t);
    const run = store.startRun("DEMO-1", "plan", "codex");
    store.startToolCall(run, { call: "a", tool: "Shell", target: "ls" });
    store.endToolCall(run, { call: "a", failed: false, output: "ok" }, mode);
    time.now += 29 * DAY;
    store.expireToolOutput(mode);
    assert.equal(steps(store, run)[0].output, "ok");
    time.now += 2 * DAY;
    store.expireToolOutput(mode);
    assert.deepEqual([steps(store, run)[0].output, steps(store, run)[0].target], [kept, "ls"]);
  });

test("a save adds one phase row for each change of phase", async (t) => {
  const { store, time } = await journal(t);
  store.save(state(), "plan");
  time.now += 1000;
  store.save(state(), "note");
  store.save(state({ op: { ...state().op, phase: "approval" } }), "approval-requested");
  assert.deepEqual(store.phaseChanges("DEMO-1"), [
    { phase: "plan", at: START },
    { phase: "approval", at: START + 1000 },
  ]);
});

test("a failed save leaves no phase row", async (t) => {
  const { store } = await journal(t);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => store.save(state(), "plan", cyclic));
  assert.deepEqual(store.phaseChanges("DEMO-1"), []);
});

test("a restart closes the runs a stopped worker left open", async (t) => {
  const { store, time } = await journal(t);
  store.startRun("DEMO-1", "implement", "codex");
  time.now += 60_000;
  store.startRun("DEMO-1", "ask", "codex");
  store.interruptOpenRuns();
  assert.deepEqual(
    store.runs("DEMO-1").map((run) => [run.stage, run.outcome]),
    [
      ["ask", null],
      ["implement", "interrupted"],
    ],
  );
});

test("tool output is short unless the operator chooses full", () => {
  const base = { tracker: { type: "github" }, status: "Todo" };
  assert.equal(settings.parse(base).toolOutput, "short");
  assert.equal(settings.parse({ ...base, toolOutput: "full" }).toolOutput, "full");
  const bad = settings.safeParse({ ...base, toolOutput: "all" });
  assert.deepEqual(bad.error.issues[0].path, ["toolOutput"]);
});
