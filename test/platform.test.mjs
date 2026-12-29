import { test } from "node:test";
import { get as httpGet } from "node:http";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createClient } from "@libsql/client";
import { build } from "vite";
import { configuration } from "../src/adapters/configuration/libsql-config.ts";
import { createTracker } from "../src/adapters/issues/issue-tracker.factory.ts";
import { GithubIssues } from "../src/adapters/issues/github-issue-tracker.adapter.ts";
import { Linear } from "../src/adapters/issues/linear-issue-tracker.adapter.ts";
import { ClaudeCodeCli, CodexCli } from "../src/adapters/agents/coding-agents.ts";
import { Store } from "../src/adapters/journal/sqlite-journal.ts";
import { openDashboard } from "../src/adapters/operations/dashboard.ts";
import { definitions } from "../src/adapters/operations/service.ts";
import { Liam } from "../src/adapters/memory/liam.ts";
import { parseAgentOutput } from "../src/adapters/agents/git-workspace.ts";

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), "ae-platform-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const seed = JSON.parse(await readFile(new URL("../tenant.example.json", import.meta.url), "utf8"));
test("real libSQL persists and isolates tenant settings; invalid updates preserve both tenants", async (t) => {
  const dir = await temp(t),
    boot = join(dir, "boot.json"),
    file = join(dir, "tenant.json");
  const select = (tenant) =>
    writeFile(boot, JSON.stringify({ registryUrl: "file:settings.db", tenant }));
  await select("work");
  await writeFile(file, JSON.stringify(seed));
  const a = await configuration(boot, { importFile: file });
  assert.equal(a.agentProvider, "codex");
  const separate = { ...seed, agentProvider: "claude", tracker: { type: "linear" } };
  await select("personal");
  await writeFile(file, JSON.stringify(separate));
  const b = await configuration(boot, { importFile: file });
  assert.notEqual(a.stateDir, b.stateDir);
  assert.notEqual(new Liam(a).scope("org/repo"), new Liam(b).scope("org/repo"));
  await writeFile(file, JSON.stringify({ ...seed, repairAttempts: 0 }));
  await assert.rejects(configuration(boot, { importFile: file }), /repairAttempts/);
  assert.equal((await configuration(boot)).agentProvider, "claude");
  await select("work");
  assert.equal((await configuration(boot)).tracker.type, "jira");
  const db = createClient({ url: "file:" + join(dir, "settings.db") });
  try {
    assert.equal((await db.execute("SELECT COUNT(*) AS n FROM projects")).rows[0].n, 2);
  } finally {
    db.close();
  }
});
test("legacy config seeds once, then libSQL is authoritative", async (t) => {
  const dir = await temp(t),
    file = join(dir, "config.json"),
    legacy = { ...seed, jiraUrl: seed.tracker.url };
  delete legacy.tracker;
  await writeFile(file, JSON.stringify(legacy));
  await configuration(file);
  await writeFile(file, JSON.stringify({ ...legacy, status: "Changed" }));
  assert.equal((await configuration(file)).status, "In Progress");
});
test("stored and imported settings with retired budget keys still load", async (t) => {
  const dir = await temp(t),
    boot = join(dir, "boot.json"),
    file = join(dir, "tenant.json"),
    budgets = { stageBudgetSeconds: { plan: 600 }, runBudgetSeconds: 5400 };
  await writeFile(boot, JSON.stringify({ registryUrl: "file:settings.db" }));
  await writeFile(file, JSON.stringify({ ...seed, ...budgets }));
  assert.equal("runBudgetSeconds" in (await configuration(boot, { importFile: file })), false);
  const db = createClient({ url: "file:" + join(dir, "settings.db") });
  try {
    const { projects, ...tenant } = seed;
    await db.execute({
      sql: "UPDATE tenants SET settings=?",
      args: [JSON.stringify({ ...tenant, ...budgets })],
    });
  } finally {
    db.close();
  }
  const loaded = await configuration(boot);
  assert.equal(loaded.status, seed.status);
  assert.equal("stageBudgetSeconds" in loaded, false);
});
test("GitHub Issues maps labels and multiple assignees and excludes PRs", async () => {
  const api = {
    api: async (path) =>
      path === "user"
        ? { login: "igor" }
        : {
            id: 33,
            number: 4,
            title: "Fix",
            body: null,
            html_url: "https://github.com/o/r/issues/4",
            assignees: [{ login: "other" }, { login: "igor" }],
            user: { login: "author" },
            state: "open",
            labels: [{ name: "Working" }],
          },
    pages: async (p) =>
      p.includes("/comments")
        ? []
        : [
            {
              id: 33,
              number: 4,
              title: "Fix",
              html_url: "https://github.com/o/r/issues/4",
              state: "open",
              user: { login: "author" },
              assignees: [{ login: "igor" }],
            },
            {
              id: 34,
              number: 8,
              title: "A pull request",
              html_url: "https://github.com/o/r/pull/8",
              state: "open",
              user: { login: "author" },
              assignees: [],
              pull_request: {},
            },
          ],
  };
  const tracker = createTracker(
    { tracker: { type: "github" }, projects: { CLIP: { repo: "o/r" } }, status: "Working" },
    api,
  );
  assert.equal(await tracker.currentUser(), "igor");
  assert.equal((await tracker.discover()).length, 1);
  const ticket = await tracker.issue("CLIP-4");
  assert.equal(ticket.status, "Working");
  assert.equal(ticket.assignee, "igor");
  api.pages = async () => [{ id: 9, number: 2 }];
  await assert.rejects(tracker.discover(), /"title"/);
});
test("Linear scopes discovery, paginates and posts a question using the issue UUID", async () => {
  const requests = [];
  const client = {
    viewer: Promise.resolve({ id: "me" }),
    organization: Promise.resolve({ id: "workspace" }),
    issues: async (options) => {
      requests.push(options);
      return {
        nodes: [
          {
            id: "id",
            identifier: "CLIP-" + (options.after ? 2 : 1),
            url: "https://linear.app/issue",
            title: "Fix",
          },
        ],
        pageInfo: { hasNextPage: !options.after, endCursor: "next" },
      };
    },
    issue: async () => ({ id: "uuid" }),
    createComment: async (input) => {
      requests.push(input);
      return { success: true, comment: { id: "reply" } };
    },
  };
  const a = new Linear({ projects: { CLIP: {} }, status: "In Progress" }, client);
  await a.currentUser();
  assert.equal((await a.discover()).length, 2);
  assert.equal(requests[0].filter.assignee.id.eq, "me");
  await a.post("CLIP-1", "Which case?");
  assert.equal(requests.at(-1).issueId, "uuid");
});
test("Claude Code receives scoped tools and validates structured output", async () => {
  const calls = [];
  const adapter = new ClaudeCodeCli(async (bin, args, opts) => {
    calls.push({ bin, args, opts });
    return {
      out: JSON.stringify({
        type: "result",
        subtype: "success",
        structured_output: { answer: "ok" },
      }),
    };
  });
  for (const stage of ["plan", "implement", "review", "write", "ask"]) {
    assert.deepEqual(
      await adapter.invoke({
        stage,
        cwd: "/tmp",
        schema: { type: "object" },
        prompt: "private prompt",
      }),
      { answer: "ok" },
    );
    const { args, opts } = calls.at(-1);
    assert.equal(opts.input, "private prompt");
    assert.equal(args[args.indexOf("--tools") + 1].includes("Write"), stage === "implement");
    assert.ok(!args.includes("private prompt"));
  }
  const bad = new ClaudeCodeCli(async () => ({ out: '{"type":"result","subtype":"success"}' }));
  await assert.rejects(bad.invoke({ stage: "ask", schema: {} }));
});
test("plan output accepts structured acceptance criteria from agent CLIs", () => {
  const plan = {
    decision: "build",
    report: "Implement the requested behaviour.",
    objective: "Implement the requested behaviour.",
    scope: [],
    requirements: [],
    decisions: [],
    components: [],
    expectedPaths: [],
    interfaceChanges: [],
    acceptanceCriteria: [
      { id: "AC-1", criterion: "Empty input is handled.", checkIds: ["CHECK-1"], manual: "" },
    ],
    implementationSteps: ["Update the parser."],
    verificationPlan: ["Run the parser tests."],
    dependencies: [],
    documentationUpdates: [],
    questions: [],
    risks: [],
    sources: [],
    optimisations: [],
    lesson: "",
  };
  assert.deepEqual(parseAgentOutput("plan", plan), plan);
});
test("plan output requires expectedPaths and accepts paths or an empty list", () => {
  // Arrange
  const plan = {
    decision: "build",
    report: "r",
    objective: "o",
    scope: [],
    requirements: [],
    decisions: [],
    components: [],
    expectedPaths: [],
    interfaceChanges: [],
    acceptanceCriteria: [],
    implementationSteps: [],
    verificationPlan: [],
    dependencies: [],
    documentationUpdates: [],
    questions: [],
    risks: [],
    sources: [],
    optimisations: [],
    lesson: "",
  };
  const { expectedPaths: _omitted, ...withoutField } = plan;
  // Act and Assert
  assert.throws(() => parseAgentOutput("plan", withoutField));
  assert.deepEqual(parseAgentOutput("plan", plan).expectedPaths, []);
  const withPaths = { ...plan, expectedPaths: ["src/a.ts", "src/lib/"] };
  assert.deepEqual(parseAgentOutput("plan", withPaths).expectedPaths, ["src/a.ts", "src/lib/"]);
});
test("Codex returns final-file JSON and confines writing to implementation", async (t) => {
  const tmp = await temp(t);
  const a = new CodexCli(async (bin, args, opts) => {
    assert.equal(bin, "codex");
    assert.ok(args.includes("read-only"));
    assert.equal(opts.input, "input");
    await writeFile(args[args.indexOf("-o") + 1], '{"text":"yes"}');
  });
  assert.deepEqual(await a.invoke({ stage: "write", schema: {}, cwd: tmp, tmp, prompt: "input" }), {
    text: "yes",
  });
});
test("web serves journal details offline, blocks external origins and handles Q&A errors", async (t) => {
  const dir = await temp(t),
    store = new Store(dir);
  const c = {
    tenant: "work",
    tracker: { type: "jira" },
    jiraUrl: "https://example.atlassian.net",
    maxParallelWorkstreams: 2,
    agentProvider: "codex",
    projects: { CLIP: { repo: "o/r" } },
    stateDir: dir,
    dashboardPort: 0,
  };
  const tracker = { type: "jira", namespace: "test" };
  const j = {
    key: "CLIP-1",
    repo: "o/r",
    project: "CLIP",
    assignedToMe: true,
    trackedBy: "me",
    branch: "ae/example",
    summary: "Empty input",
    waiting: { issue: "How should we handle empty input?" },
  };
  store.bindTracker({ type: "jira", namespace: "test" }, c, "me");
  store.save(j, "question", { body: "Clarification needed" });
  store.heartbeat({ active: ["CLIP-1"], queued: [], status: "running" });
  const server = await openDashboard(
    {
      store,
      c,
      tracker,
      configPath: join(dir, "config.json"),
      askTicket: async () => {
        throw Error("secret diagnostic");
      },
    },
    0,
  );
  t.after(async () => {
    await new Promise((r) => server.close(r));
    store.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port,
    path = origin + "/api/tickets/CLIP-1";
  assert.equal((await (await fetch(path)).json()).questions.length, 1);
  const rejected = await new Promise((resolve, reject) =>
    httpGet(path, { headers: { Host: "other.invalid" } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on("error", reject),
  );
  assert.equal(rejected, 403);
  const ask = (originHeader) =>
    fetch(path + "/ask", {
      method: "POST",
      headers: { origin: originHeader, "content-type": "application/json" },
      body: '{"question":"Why?"}',
    });
  assert.equal((await ask("https://outside.invalid")).status, 403);
  const r = await ask(origin);
  assert.equal(r.status, 503);
  assert.doesNotMatch(await r.text(), /secret diagnostic/);
  store.db
    .prepare("UPDATE runtime SET body=?")
    .run(JSON.stringify({ status: "running", heartbeatAt: 1 }));
  assert.equal((await (await fetch(origin + "/api/overview")).json()).daemon.status, "offline");
});
test("service definitions include restart policy, absolute commands and independent processes", () => {
  const opts = {
    exe: "/opt/bin/node",
    cwd: "/some project",
    config: "/some project/config.json",
    envFile: "/private/env",
    home: "/home/test",
    path: "/bin",
  };
  for (const platform of ["darwin", "linux"]) {
    const defs = definitions({ ...opts, platform });
    assert.equal(defs.length, 2);
    assert.ok(
      defs.every((d) => d.body.includes("/opt/bin/node") && d.body.includes("/private/env")),
    );
    assert.match(defs[0].body, /--worker-only/);
    assert.match(defs[0].body, platform === "darwin" ? /KeepAlive/ : /Restart=always/);
    assert.match(defs[1].body, /web/);
  }
});
test("commands survive a concurrent worker save and deduplicate retries through the HTTP boundary", async (t) => {
  const dir = await temp(t),
    a = new Store(dir),
    b = new Store(dir),
    c = {
      projects: { OPS: { repo: "one/two" } },
      tracker: { type: "github" },
      githubHost: "github.com",
      agentProvider: "claude",
    };
  const job = {
    key: "OPS-3",
    project: "OPS",
    repo: "one/two",
    base: "main",
    branch: "ae/ops",
    assignedToMe: true,
    trackedBy: "igor",
    pr: null,
    seen: {},
    op: null,
  };
  a.bindTracker({ type: "github", namespace: "github.com" }, c, "igor");
  a.save(job, "discovered");
  const server = await openDashboard(
    {
      store: b,
      c,
      tracker: { type: "github", namespace: "github.com" },
      configPath: join(dir, "config.json"),
      askTicket: async () => "",
    },
    0,
  );
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    a.close();
    b.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port,
    path = origin + "/api/tickets/OPS-3";
  const post = (body, from = origin) =>
    fetch(path + "/control", {
      method: "POST",
      headers: { origin: from, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const note = { kind: "request", text: "Support the old config", token: crypto.randomUUID() };
  assert.equal((await post(note, "https://outside.invalid")).status, 403);
  assert.equal((await post({ ...note, text: " " })).status, 400);
  assert.equal((await post(note)).status, 200);
  assert.equal((await post(note)).status, 200);
  assert.equal((await post({ ...note, text: "Different intent" })).status, 409);
  await post({ kind: "pause", token: crypto.randomUUID() });
  a.save(job, "checks-passed");
  assert.equal(a.control(job.key).paused, true);
  const data = await (await fetch(path)).json();
  assert.equal(data.stage, "operator-paused");
  assert.equal(data.control.notes.length, 1);
  await post({ kind: "resume", token: crypto.randomUUID() });
  assert.equal(a.control(job.key).paused, false);
});

test("ticket transcripts and provider runs survive reopening, with isolated conversations and actionable notifications", async (t) => {
  const dir = await temp(t),
    first = new Store(dir);
  first.rememberTurn("CLIP-1", "Which case?", "Empty input.");
  first.rememberTurn("CLIP-2", "Which case?", "Expired sessions.");
  const id = first.startRun("CLIP-1", "plan", "claude");
  first.endRun(id, "completed");
  first.save({ key: "CLIP-1", repo: "o/r" }, "approval-requested");
  first.close();
  const next = new Store(dir);
  t.after(() => next.close());
  assert.deepEqual(
    next.conversation("CLIP-1").map((t) => t.answer),
    ["Empty input."],
  );
  assert.equal(next.runs("CLIP-1")[0].outcome, "completed");
  assert.equal(next.runs("CLIP-2").length, 0);
  assert.equal(next.notifications()[0].kind, "approval-requested");
});
test("agent spans reach a local OTLP HTTP receiver on shutdown", async (t) => {
  const { createServer } = await import("node:http");
  const { tracing } = await import("../src/adapters/telemetry/tracing.ts");
  let received = 0;
  let receivedPath;
  const server = createServer(async (req, res) => {
    receivedPath = req.url;
    for await (const chunk of req) received += chunk.length;
    res.setHeader("content-type", "application/json");
    res.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const prev = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
  const prevBase = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  t.after(() => {
    if (prev === undefined) delete process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
    else process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = prev;
    if (prevBase === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = prevBase;
    server.close();
  });
  delete process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:" + server.address().port;
  const sampler = process.env.OTEL_TRACES_SAMPLER;
  process.env.OTEL_TRACES_SAMPLER = "always_on";
  t.after(() => {
    if (sampler === undefined) delete process.env.OTEL_TRACES_SAMPLER;
    else process.env.OTEL_TRACES_SAMPLER = sampler;
  });
  const telemetry = tracing();
  telemetry.tracer.startSpan("agent.plan").end();
  await telemetry.shutdown();
  assert.ok(received > 0);
  assert.equal(receivedPath, "/v1/traces");
});

test("queued questions resume in order and preserve attachment bytes; steering commits once", async (t) => {
  const dir = await temp(t),
    s = new Store(dir),
    ticket = "CLIP-1";
  s.save({ key: ticket, repo: "o/r" }, "discovered");
  const file = {
    name: "case.txt",
    type: "text/plain",
    base64: Buffer.from("empty body").toString("base64"),
  };
  const req = {
    kind: "request",
    token: crypto.randomUUID(),
    text: "Cover this case",
    files: [file],
  };
  s.enqueue(ticket, req);
  s.enqueue(ticket, req);
  assert.equal(s.control(ticket).notes.length, 1);
  assert.equal(
    Buffer.from(s.attachments(ticket, undefined, s.control(ticket).revision)[0].bytes).toString(),
    "empty body",
  );
  for (const text of ["first", "second"])
    s.enqueue(ticket, { kind: "ask", text, token: crypto.randomUUID(), files: [file] });
  s.close();
  const db = new Store(dir);
  const seen = [];
  const server = await openDashboard(
    {
      store: db,
      c: { stateDir: dir, dashboardPort: 0, tracker: { type: "jira" } },
      tracker: { type: "jira", namespace: "" },
      configPath: join(dir, "config.json"),
      askTicket: async (k, q, id) => {
        seen.push(q);
        assert.equal(db.attachments(k, id, 0).length, 1);
        return q + " answer";
      },
    },
    0,
  );
  try {
    for (let i = 0; i < 60 && seen.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(seen, ["first", "second"]);
    assert.deepEqual(
      db
        .conversation(ticket)
        .map((row) => row.answer)
        .sort(),
      ["first answer", "second answer"],
    );
  } finally {
    await new Promise((r) => server.close(r));
    await server.drainMessages();
    db.close();
  }
});

test("an existing worker changes role and provider between calls and separates trusted instructions from ticket data", async (t) => {
  const { Worker } = await import("../src/adapters/agents/git-workspace.ts");
  const { chmod, mkdir } = await import("node:fs/promises");
  const dir = await temp(t),
    bin = join(dir, "bin"),
    cfg = join(dir, "config.json"),
    definition = join(dir, "tenant.json");
  await mkdir(bin);
  await writeFile(
    cfg,
    JSON.stringify({ stateDir: "state", registryUrl: "file:" + join(dir, "settings.db") }),
  );
  let spec = {
    ...seed,
    githubHost: "github.com",
    stages: { plan: { provider: "codex", instructions: "Design role one." } },
  };
  const update = async () => {
    await writeFile(definition, JSON.stringify(spec));
    return configuration(cfg, { importFile: definition });
  };
  const c = { ...(await update()), stateDir: join(dir, "state"), agentExecution: "host" };
  const log = join(dir, "calls.jsonl");
  const script = `#!/usr/bin/env node
const fs=require('node:fs'),args=process.argv.slice(2);let user='';process.stdin.on('data',s=>user+=s);
process.stdin.on('end',()=>{const codex=args.includes('exec'),system=codex?args[args.indexOf('-c')+1]:args[args.indexOf('--append-system-prompt')+1];
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({codex,user,system})+'\\n');
const result={decision:'build',report:'plan',objective:'Implement requested change.',scope:[],requirements:[],decisions:[],components:[],expectedPaths:[],interfaceChanges:[],acceptanceCriteria:[],implementationSteps:[],verificationPlan:[],dependencies:[],documentationUpdates:[],questions:[],risks:[],sources:[],optimisations:[],lesson:''};
if(codex)fs.writeFileSync(args[args.indexOf('-o')+1],JSON.stringify(result));else console.log(JSON.stringify({type:'result',subtype:'success',structured_output:result}));});`;
  for (const name of ["codex", "claude"]) {
    await writeFile(join(bin, name), script);
    await chmod(join(bin, name), 0o755);
  }
  const old = process.env.PATH;
  process.env.PATH = bin + ":" + old;
  t.after(() => (process.env.PATH = old));
  const worker = new Worker(c, undefined, undefined, () => configuration(cfg));
  worker.preflight = async () => {};
  await mkdir(c.stateDir, { recursive: true });
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "gitconfig"),
    "[user]\n\tname = Test\n\temail = test@example.invalid\n",
  );
  process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig");
  const run = () =>
    worker.withProject("CLIP", () =>
      worker.agent("plan", process.cwd(), {
        ticket: "UNTRUSTED_INPUT",
        memory: { text: "previous lesson" },
      }),
    );
  await run();
  spec = { ...spec, stages: { plan: { provider: "claude", instructions: "Design role two." } } };
  await update();
  await run();
  const [a, b] = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((v) => JSON.parse(v));
  assert.equal(a.codex, true);
  assert.equal(b.codex, false);
  for (const [call, role] of [
    [a, "Design role one."],
    [b, "Design role two."],
  ]) {
    assert.ok(call.system.includes(role));
    assert.ok(call.system.includes("engineering-standards"));
    assert.ok(!call.system.includes("UNTRUSTED_INPUT"));
    assert.match(call.user, /previous lesson/);
  }
});

test("Codex doctor reports a blocked Linux sandbox before model work", async () => {
  if (process.platform !== "linux") return;
  const adapter = new CodexCli(async (_bin, args) => {
    if (args[0] === "exec") return { out: "--ephemeral --output-schema --ignore-user-config" };
    assert.deepEqual(args, ["sandbox", "linux", "/bin/true"]);
    throw Error("bwrap: loopback: Failed to create NETLINK_ROUTE socket: Operation not permitted");
  });
  await assert.rejects(adapter.check(), /Codex sandbox could not start on this host/);
});
test("the dashboard serves every file its page loads, and the page has no inline script", async (t) => {
  await build({ logLevel: "silent" });
  const dir = await temp(t),
    store = new Store(dir);
  const server = await openDashboard(
    {
      store,
      c: { ...seed, stateDir: dir },
      tracker: { type: "github", namespace: "github.com" },
      configPath: join(dir, "config.json"),
      askTicket: async () => "",
    },
    0,
  );
  t.after(async () => {
    await new Promise((r) => server.close(r));
    store.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const page = await (await fetch(origin)).text();
  assert.equal(page.match(/<script(?![^>]*\ssrc=)[^>]*>/), null);
  const files = [...page.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((match) => match[1]);
  assert.ok(files.some((file) => file.endsWith(".svg")));
  for (const file of files) assert.equal((await fetch(origin + file)).status, 200, file);
});

async function containerFixture(t, agentScript) {
  const { Worker } = await import("../src/adapters/agents/git-workspace.ts");
  const { chmod, mkdir } = await import("node:fs/promises");
  const { execFileSync } = await import("node:child_process");
  const dir = await temp(t),
    repo = join(dir, "repo"),
    task = join(dir, "task"),
    runtime = join(dir, "fake-runtime");
  const run = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  await mkdir(repo);
  await mkdir(task);
  await writeFile(
    join(dir, "gitconfig"),
    "[user]\n\tname = Test\n\temail = test@example.invalid\n[init]\n\tdefaultBranch = main\n",
  );
  const globalConfig = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig");
  t.after(() => {
    if (globalConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = globalConfig;
  });
  run("init", "--quiet");
  await writeFile(join(repo, "a.txt"), "base\n");
  run("add", "a.txt");
  run("commit", "--quiet", "-m", "base");
  // Stands in for the container runtime: the agent sees only the mounted workspace.
  await writeFile(
    runtime,
    `#!/usr/bin/env node
const fs=require('node:fs'),args=process.argv.slice(2);
const mount=args.find((a)=>a.endsWith(':/workspace:rw')).split(':/workspace')[0];
if(args[0]==='run'){${agentScript}console.log('{}');}`,
  );
  await chmod(runtime, 0o755);
  const worker = new Worker({
    container: runtime,
    agentImage: "unused",
    agentExecution: "container",
  });
  const invoke = () =>
    worker.invokeContainer("codex", {
      stage: "implement",
      cwd: repo,
      tmp: task,
      schema: {},
      prompt: "implement",
      images: [],
    });
  return { worker, repo, run, invoke };
}

test("a containerised agent repairs a merge conflict that commits as a merge", async (t) => {
  const { repo, run, invoke, worker } = await containerFixture(
    t,
    `const file=mount+'/a.txt';
if(!fs.readFileSync(file,'utf8').includes('<<<<<<<'))throw Error('agent copy has no conflict markers');
fs.writeFileSync(file,'resolved\\n');`,
  );
  run("checkout", "--quiet", "-b", "work");
  await writeFile(join(repo, "a.txt"), "work\n");
  run("commit", "--quiet", "-am", "work");
  run("checkout", "--quiet", "main");
  await writeFile(join(repo, "a.txt"), "main\n");
  run("commit", "--quiet", "-am", "main");
  run("checkout", "--quiet", "work");
  const work = {
    cache: repo,
    dir: repo,
    head: run("rev-parse", "HEAD"),
    base: "main",
    localBranch: "work",
  };
  await worker.merge(work);
  await invoke();
  await worker.commit({ branch: "work", key: "CLIP" }, work, "chore(CLIP): merge main");

  assert.equal(await readFile(join(repo, "a.txt"), "utf8"), "resolved\n");
  assert.equal(run("rev-list", "--parents", "-n", "1", "HEAD").split(" ").length, 3);
});

test("a containerised agent run applies a new untracked file without a merge", async (t) => {
  const { repo, invoke } = await containerFixture(
    t,
    `fs.writeFileSync(mount+'/new.txt','fresh\\n');`,
  );

  await invoke();

  assert.equal(await readFile(join(repo, "new.txt"), "utf8"), "fresh\n");
});

test("a containerised agent patch ending in a whitespace-only line applies exactly", async (t) => {
  const { repo, invoke } = await containerFixture(
    t,
    `fs.writeFileSync(mount+'/a.txt','base\\nx\\n   \\n');`,
  );

  await invoke();

  assert.equal(await readFile(join(repo, "a.txt"), "utf8"), "base\nx\n   \n");
});

test("a failed patch leaves the host's conflicted merge in place", async (t) => {
  const { repo, run, invoke, worker } = await containerFixture(
    t,
    `fs.writeFileSync(mount+'/a.txt','resolved\\n');fs.writeFileSync(mount+'/extra.txt','agent copy\\n');`,
  );
  run("checkout", "--quiet", "-b", "work");
  await writeFile(join(repo, "a.txt"), "work\n");
  run("commit", "--quiet", "-am", "work");
  run("checkout", "--quiet", "main");
  await writeFile(join(repo, "a.txt"), "main\n");
  run("commit", "--quiet", "-am", "main");
  run("checkout", "--quiet", "work");
  await worker.merge({ cache: repo, dir: repo, head: run("rev-parse", "HEAD"), base: "main" });
  // A file the patch adds already exists untracked on the host, so the patch cannot apply.
  await writeFile(join(repo, "extra.txt"), "host copy\n");

  await assert.rejects(invoke());

  const restored = await readFile(join(repo, "a.txt"), "utf8");
  assert.match(restored, /^<<<<<<< HEAD\nwork\n=======\nmain\n>>>>>>> /);
  assert.equal(run("rev-parse", "-q", "--verify", "MERGE_HEAD").length > 0, true);
});
const WAIT_STARTED = 1_000,
  WAIT_AGE = 60_000;
async function dependencyDashboard(t) {
  const dir = await temp(t),
    store = new Store(dir, () => WAIT_STARTED);
  const c = {
    tenant: "work",
    tracker: { type: "jira" },
    jiraUrl: "https://example.atlassian.net",
    maxParallelWorkstreams: 2,
    agentProvider: "codex",
    projects: { CLIP: { repo: "o/r" } },
    stateDir: dir,
    dashboardPort: 0,
  };
  const job = (key, extra = {}) => ({
    key,
    repo: "o/r",
    project: "CLIP",
    base: "main",
    assignedToMe: true,
    trackedBy: "me",
    branch: "ae/" + key,
    summary: key,
    op: { phase: "build", target: key, version: "1", attempt: 0 },
    ...extra,
  });
  store.bindTracker({ type: "jira", namespace: "test" }, c, "me");
  store.save(job("CLIP-1"), "plan");
  store.save(job("CLIP-2", { waitingOn: ["CLIP-1"] }), "dependency-wait", {
    stage: "build",
    blockers: [{ blocker: "CLIP-1", sharedPaths: ["src/a.ts"] }],
  });
  store.replaceDependencies("CLIP-2", "build", [{ blocker: "CLIP-1", paths: ["src/a.ts"] }]);
  store.save(job("CLIP-3"), "plan");
  const server = await openDashboard(
    {
      store,
      c,
      tracker: { type: "jira", namespace: "test" },
      configPath: join(dir, "config.json"),
      askTicket: async () => "",
      clock: () => WAIT_STARTED + WAIT_AGE,
    },
    0,
  );
  t.after(async () => {
    await new Promise((r) => server.close(r));
    store.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const release = (key, body) =>
    fetch(origin + "/api/tickets/" + key + "/release", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const ticket = async (key) => (await fetch(origin + "/api/tickets/" + key)).json();
  return { store, job, ticket, release, origin };
}
test("a ticket waiting on a dependency shows the dependency-wait stage", async (t) => {
  // Arrange
  const { ticket } = await dependencyDashboard(t);
  // Act
  const detail = await ticket("CLIP-2");
  // Assert
  assert.equal(detail.stage, "dependency-wait");
});
test("the detail lists each blocker with its stage, shared files, since and wait age", async (t) => {
  // Arrange
  const { ticket } = await dependencyDashboard(t);
  // Act
  const detail = await ticket("CLIP-2");
  // Assert
  assert.deepEqual(detail.dependencies, [
    {
      blocker: "CLIP-1",
      stage: "build",
      sharedPaths: ["src/a.ts"],
      since: WAIT_STARTED,
      waitingMs: WAIT_AGE,
      stalled: null,
    },
  ]);
  assert.ok(detail.events.some((e) => e.kind === "dependency-wait" && /CLIP-1/.test(e.detail)));
});
test("a blocker with no operation is shown as stalled so the operator can release it", async (t) => {
  // Arrange
  const { ticket, store, job } = await dependencyDashboard(t);
  store.save(job("CLIP-1", { op: null, claimedPaths: ["src/a.ts"] }), "claims");
  // Act
  const [dependency] = (await ticket("CLIP-2")).dependencies;
  // Assert
  assert.equal(dependency.stalled, "no-operation");
});
test("a blocker that is no longer an active peer is hidden from the detail but kept in the table", async (t) => {
  // Arrange
  const { ticket, store, job } = await dependencyDashboard(t);
  store.save(job("CLIP-1", { terminal: "merged" }), "closed");
  // Act
  const detail = await ticket("CLIP-2");
  // Assert
  assert.deepEqual(detail.dependencies, []);
  assert.equal(store.dependencies("CLIP-2").length, 1);
});
test("releasing a live blocker answers 200 and records the release", async (t) => {
  // Arrange
  const { release, store } = await dependencyDashboard(t);
  // Act
  const res = await release("CLIP-2", { token: crypto.randomUUID(), blocker: "CLIP-1" });
  // Assert
  assert.equal(res.status, 200);
  assert.deepEqual(store.control("CLIP-2").released, ["CLIP-1"]);
});
test("releasing a key that is not a live blocker answers 409", async (t) => {
  // Arrange
  const { release } = await dependencyDashboard(t);
  // Act
  const res = await release("CLIP-2", { token: crypto.randomUUID(), blocker: "CLIP-3" });
  // Assert
  assert.equal(res.status, 409);
});
test("releasing a blocker that left the active peers answers 409", async (t) => {
  // Arrange
  const { release, store, job } = await dependencyDashboard(t);
  store.save(job("CLIP-1", { terminal: "merged" }), "closed");
  // Act
  const res = await release("CLIP-2", { token: crypto.randomUUID(), blocker: "CLIP-1" });
  // Assert
  assert.equal(res.status, 409);
});
test("a second release of a blocker that is already released answers 409", async (t) => {
  // Arrange
  const { release } = await dependencyDashboard(t);
  assert.equal(
    (await release("CLIP-2", { token: crypto.randomUUID(), blocker: "CLIP-1" })).status,
    200,
  );
  // Act
  const res = await release("CLIP-2", { token: crypto.randomUUID(), blocker: "CLIP-1" });
  // Assert
  assert.equal(res.status, 409);
});
test("an unexpected store failure during a release answers 500 without its message", async (t) => {
  // Arrange
  const { release, store } = await dependencyDashboard(t);
  store.recordOperatorCommand = () => {
    throw Error("database is locked");
  };
  // Act
  const res = await release("CLIP-2", { token: crypto.randomUUID(), blocker: "CLIP-1" });
  // Assert
  assert.equal(res.status, 500);
  assert.doesNotMatch(await res.text(), /database is locked/);
});
test("a release retried with the same token after the edge cleared replays with 200", async (t) => {
  // Arrange
  const { release, store, job } = await dependencyDashboard(t);
  const body = { token: crypto.randomUUID(), blocker: "CLIP-1" };
  await release("CLIP-2", body);
  store.save(job("CLIP-1", { terminal: "merged" }), "closed");
  store.replaceDependencies("CLIP-2", "build", []);
  // Act
  const res = await release("CLIP-2", body);
  // Assert
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).released, ["CLIP-1"]);
});
test("a release with a bad body answers 400", async (t) => {
  // Arrange
  const { release } = await dependencyDashboard(t);
  const token = crypto.randomUUID();
  // Act
  const responses = await Promise.all([
    release("CLIP-2", "not json"),
    release("CLIP-2", { token: "nope", blocker: "CLIP-1" }),
    release("CLIP-2", { token, blocker: "CLIP-1", extra: true }),
    release("CLIP-2", { token }),
  ]);
  // Assert
  assert.deepEqual(
    responses.map((r) => r.status),
    [400, 400, 400, 400],
  );
});
test("releasing on an unknown ticket answers 404", async (t) => {
  // Arrange
  const { release } = await dependencyDashboard(t);
  // Act
  const res = await release("CLIP-99", { token: crypto.randomUUID(), blocker: "CLIP-1" });
  // Assert
  assert.equal(res.status, 404);
});
test("a release token reused for a different blocker answers 409 and keeps the first release", async (t) => {
  // Arrange
  const { release, store } = await dependencyDashboard(t);
  store.replaceDependencies("CLIP-2", "build", [
    { blocker: "CLIP-1", paths: ["src/a.ts"] },
    { blocker: "CLIP-3", paths: ["src/a.ts"] },
  ]);
  const token = crypto.randomUUID();
  await release("CLIP-2", { token, blocker: "CLIP-1" });
  // Act
  const res = await release("CLIP-2", { token, blocker: "CLIP-3" });
  // Assert
  assert.equal(res.status, 409);
  assert.deepEqual(store.control("CLIP-2").released, ["CLIP-1"]);
});
test("a release body over the size limit answers 413", async (t) => {
  // Arrange
  const { release } = await dependencyDashboard(t);
  const body = { token: crypto.randomUUID(), blocker: "CLIP-1", padding: "x".repeat(2000) };
  // Act
  const res = await release("CLIP-2", body);
  // Assert
  assert.equal(res.status, 413);
});
test("a release without the same-origin header or with a non-JSON content type answers 403", async (t) => {
  // Arrange
  const { origin, store } = await dependencyDashboard(t);
  const body = JSON.stringify({ token: crypto.randomUUID(), blocker: "CLIP-1" });
  const post = (headers) =>
    fetch(origin + "/api/tickets/CLIP-2/release", { method: "POST", headers, body });
  // Act
  const responses = await Promise.all([
    post({ "content-type": "application/json" }),
    post({ origin: "http://evil.example", "content-type": "application/json" }),
    post({ origin, "content-type": "text/plain" }),
  ]);
  // Assert
  assert.deepEqual(
    responses.map((r) => r.status),
    [403, 403, 403],
  );
  assert.deepEqual(store.control("CLIP-2").released, []);
});
test("a corrupt stored dependency fails the detail request with a message naming the waiter and the blocker", async (t) => {
  // Arrange
  const { origin, store } = await dependencyDashboard(t);
  store.db
    .prepare("UPDATE ticket_dependencies SET paths=? WHERE waiter=? AND blocker=?")
    .run("not json", "CLIP-2", "CLIP-1");
  // Act
  const res = await fetch(origin + "/api/tickets/CLIP-2");
  const text = await res.text();
  // Assert
  assert.equal(res.status, 500);
  assert.match(text, /CLIP-2/);
  assert.match(text, /CLIP-1/);
  assert.match(text, /corrupt/);
});
