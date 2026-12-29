import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import { command } from "../src/adapters/runtime/process.ts";
import { Engine } from "../src/application/workstreams.ts";
import { Store } from "../src/adapters/journal/sqlite-journal.ts";
import { Worker } from "../src/adapters/agents/git-workspace.ts";
import { human } from "../src/domain/discussion.ts";
import { plain } from "../src/adapters/issues/jira-cli.adapter.ts";

const git = async (cwd, ...args) =>
  (
    await command("git", args, {
      cwd,
    })
  ).out;
import { fixture } from "./support/workflow-fixture.mjs";
test("a failed executable check is debugged before publication and retained as a lesson", async (t) => {
  const f = await fixture(t);
  f.w.breakFirst = true;
  await f.tick();
  assert.equal(f.job().pr, 7);
  assert.equal(f.gh.readyCount, 3);
  assert.equal(f.w.calls.filter((v) => v === "implement").length, 2);
  assert.ok(f.events().some((e) => e.kind === "repair"));
  assert.ok(f.events().some((e) => e.kind === "lesson"));
  assert.ok(f.issue.comments[0].body.includes("Benchmark the parser"));
  f.restart();
  await f.tick();
  assert.equal(f.gh.openCount, 1);
});
test("operator-blocking failures stop automatic retries and resume from the checkpoint on retry", async (t) => {
  const f = await fixture(t);
  const agent = f.w.agent;
  let first = true;
  f.w.agent = async (...args) => {
    if (args[0] === "plan" && first) {
      first = false;
      throw Error("spawn codex ENOENT");
    }
    return agent(...args);
  };
  await f.tick();
  assert.equal(f.job().blocked, true);
  assert.match(f.job().blockedReason, /ENOENT/);
  const attempts = f.w.calls.length;
  await f.tick();
  assert.equal(f.w.calls.length, attempts);
  f.control("retry");
  await f.tick();
  assert.equal(f.job().blocked, false);
  assert.equal(f.job().pr, 7);
  assert.ok(f.events().some((e) => e.kind === "operator-retry"));
});
test("retry resumes a ticket that an earlier version blocked on its time budget", async (t) => {
  const f = await fixture(t, "exact");
  await f.tick();
  const store = new Store(f.state);
  t.after(() => store.close());
  const job = store.job(f.key);
  job.op.phase = "plan";
  job.op.runStartedAt = Date.now() - 24 * 60 * 60 * 1000;
  job.blocked = true;
  job.blockedReason = "The workstream reached its configured time budget.";
  store.save(job, "blocked");
  await f.tick();
  assert.equal(f.job().blocked, true);
  f.control("retry");
  await f.tick();
  assert.equal(f.job().blocked, false);
  assert.equal(f.job().op.phase, "approval");
});
test("inline question sleeps and resumes in the same thread; merged PR stops work", async (t) => {
  const f = await fixture(t);
  await f.tick();
  f.w.askFirst = true;
  f.reply("thread", "Change how this formats output");
  await f.tick();
  assert.match(f.thread.comments.at(-1).body, /Which value/);
  const calls = f.w.calls.length;
  await f.tick();
  assert.equal(f.w.calls.length, calls);
  f.reply("thread", "confirmed");
  await f.tick();
  assert.ok(f.thread.comments.at(-1).body.includes("Updated value."));
  assert.equal(f.general.length, 0);
  assert.equal(f.gh.openCount, 1);
  f.gh.state = "MERGED";
  await f.tick();
  assert.equal(f.job().terminal, "MERGED");
});
test("exact approval is tied to the plan and operator", async (t) => {
  const f = await fixture(t, "exact");
  await f.tick();
  const token = f.job().op.approval;
  assert.equal(f.gh.openCount, 0);
  assert.ok(token);
  f.issue.comments.push({
    id: "other",
    actor: "someone",
    body: "approve plan " + token,
  });
  await f.tick();
  assert.equal(f.gh.openCount, 0);
  f.reply("jira", "approve plan " + token);
  await f.tick();
  assert.equal(f.gh.openCount, 1);
});
test("a rejected plan approval comment is held back, not dropped", async (t) => {
  const f = await fixture(t, "exact");
  await f.tick();
  const store = new Store(f.state);
  t.after(() => store.close());
  const job = store.job(f.key);
  assert.ok(job.pendingTicketComment);
  job.rejectedTicketComment = job.pendingTicketComment.fingerprint;
  delete job.pendingTicketComment;
  store.save(job, "ticket-comment-approval", { decision: "reject" });
  await f.tick();
  assert.equal(f.job().op.phase, "approval");
  assert.equal(f.issue.comments.length, 0);
  assert.ok(!f.events().some((e) => e.kind === "ticket-comment-rejected"));
});
test("recovery after push reuses the verified SHA", async (t) => {
  const f = await fixture(t);
  f.gh.failOpen = true;
  await f.tick();
  const j = f.job();
  assert.equal(j.op.phase, "publish");
  assert.equal(await f.w.remote(j, j.branch), j.op.sha);
  const calls = f.w.calls.length;
  f.restart();
  f.clearBackoff();
  await f.tick();
  assert.equal(f.gh.openCount, 1);
  assert.equal(f.w.calls.slice(calls).filter((v) => v !== "write").length, 0);
  assert.equal(f.job().op, null);
});
test("a real overlapping Git conflict is repaired with both parents retained", async (t) => {
  const f = await fixture(t);
  await f.tick();
  const j = f.job(),
    before = await f.w.remote(j, j.branch);
  await f.moveBase();
  const base = await f.w.remote(j, j.base);
  await f.tick();
  const after = await f.w.remote(j, j.branch);
  assert.notEqual(before, after);
  assert.deepEqual((await git(f.upstream, "show", "-s", "--format=%P", after)).split(" "), [
    before,
    base,
  ]);
  assert.equal(await git(f.upstream, "show", after + ":value.txt"), "both sides correct");
  assert.equal(await f.w.remote(j, j.base), base);
});
test("reassignment during a check pauses before push", async (t) => {
  const f = await fixture(t);
  f.w.changeDuringCheck = true;
  await f.tick();
  const j = f.job();
  assert.equal(await f.w.remote(j, j.branch), null);
  assert.equal(f.gh.openCount, 0);
  await f.tick();
  assert.equal(f.job().paused, true);
});
test("edited ticket invalidates an outstanding approval", async (t) => {
  const f = await fixture(t, "exact");
  await f.tick();
  const original = f.job().op.approval;
  f.issue.description = "New requirement";
  f.reply("jira", "approve plan " + original);
  await f.tick();
  await f.tick();
  assert.notEqual(f.job().op.approval, original);
  assert.equal(f.gh.openCount, 0);
});
test("external and bot feedback is excluded; human comments from the CLI account count", () => {
  assert.equal(
    human(
      {
        actor: "stranger",
        type: "User",
        association: "NONE",
        body: "make changes",
      },
      "me",
    ),
    false,
  );
  assert.equal(
    human(
      {
        actor: "robot",
        type: "Bot",
        association: "OWNER",
        body: "ping",
      },
      "me",
    ),
    false,
  );
  assert.equal(
    human(
      {
        actor: "me",
        type: "User",
        body: "please change",
      },
      "me",
    ),
    true,
  );
  assert.match(
    plain({
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "Spec",
          marks: [
            {
              type: "link",
              attrs: {
                href: "https://example.com",
              },
            },
          ],
        },
      ],
    }),
    /Spec \(https:/,
  );
});
test("moving a diff anchor after a push does not replay a handled review", async (t) => {
  const f = await fixture(t);
  await f.tick();
  f.reply("thread", "Change the value to review correct");
  await f.tick();
  const calls = f.w.calls.length;
  f.thread.line = 83;
  await f.tick();
  assert.equal(f.w.calls.length, calls);
});
test("a delivered comment is reconciled after the provider loses its response", async (t) => {
  const f = await fixture(t);
  await f.tick();
  f.w.askFirst = true;
  f.reply("thread", "Clarify the value");
  const reply = f.gh.reply.bind(f.gh);
  let lose = true;
  f.gh.reply = async (...args) => {
    await reply(...args);
    if (lose) {
      lose = false;
      throw Error("simulated lost reply acknowledgement");
    }
  };
  await f.tick();
  f.clearBackoff();
  f.restart();
  await f.tick();
  assert.equal(f.thread.comments.filter((c) => c.actor === "me").length, 1);
  assert.ok(f.job().waiting["thread:T1"]);
});
test("failing hosted CI is routed to the PR and bounded across published attempts", async (t) => {
  const f = await fixture(t);
  await f.tick();
  f.c.projects.DEMO.watchCI = true;
  f.c.repairAttempts = 1;
  f.gh.failedChecks = async () => [
    {
      id: 1,
      name: "integration",
      detail: "remote failure",
    },
  ];
  const agent = f.w.agent;
  f.w.agent = async (stage, dir, input) => {
    const result = await agent(stage, dir, input);
    if (stage === "implement")
      await writeFile(join(dir, "ci-fix.txt"), "Fix fixture CI expectation.\n");
    return result;
  };
  await f.tick();
  assert.ok(f.general.at(-1).body.includes("Updated value."));
  await f.tick();
  assert.ok(f.general.at(-1).body.includes("same CI checks"));
  const count = f.w.calls.length;
  await f.tick();
  assert.equal(f.w.calls.length, count);
});
test("journal exposes pre-existing lessons for export to Liam", async (t) => {
  const f = await fixture(t);
  f.w.breakFirst = true;
  await f.tick();
  const db = new Store(f.state);
  t.after(() => db.close());
  assert.ok(
    db
      .unexported(db.memoryWatermark())
      .some((e) => e.repo === "example/repo" && e.kind === "lesson"),
  );
});

test(
  "newly assigned tickets use independent worktrees while a build is running",
  {
    timeout: 10000,
  },
  async (t) => {
    const f = await fixture(t);
    const tickets = new Map();
    const add = (n) =>
      tickets.set("DEMO-" + n, {
        ...structuredClone(f.issue),
        key: "DEMO-" + n,
        comments: [],
      });
    add(1);
    f.c.maxParallelWorkstreams = 2;
    f.jira.discover = async () =>
      [...tickets.keys()].map((key) => ({
        key,
        id: key,
        project: "DEMO",
        summary: "Fix value",
        url: "https://example.invalid/issue/1",
        status: f.c.status,
      }));
    f.jira.issue = async (key) => structuredClone(tickets.get(key));
    f.jira.post = async (key, body) => {
      const comments = tickets.get(key).comments;
      const comment = { id: String(comments.length + 1), actor: "me", body };
      if (!body.includes("To approve this plan")) comments.push(comment);
      return { id: comment.id };
    };
    f.gh.open = async (job) => Number(job.key.split("-")[1]);
    const firstStarted = Promise.withResolvers(),
      secondStarted = Promise.withResolvers(),
      unblock = Promise.withResolvers();
    const dirs = new Map(),
      caches = new Set();
    let inFlight = 0,
      peak = 0;
    const agent = f.w.agent;
    f.w.agent = async (stage, dir, data) => {
      if (stage !== "implement") return agent(stage, dir, data);
      f.w.calls.push("implement");
      const key = data.ticket.key;
      assert.ok(!dirs.has(key), "same ticket ran twice");
      dirs.set(key, dir);
      caches.add(await git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"));
      inFlight++;
      peak = Math.max(peak, inFlight);
      if (key === "DEMO-1") {
        firstStarted.resolve();
        await unblock.promise;
      }
      if (key !== "DEMO-1") {
        secondStarted.resolve();
        await unblock.promise;
      }
      await writeFile(join(dir, "value.txt"), key + " correct\n");
      inFlight--;
      return {
        decision: "changed",
        report: "Corrected the parser.",
        title: "fix(" + key + "): correct parser",
        lesson: "",
      };
    };
    try {
      await f.tick({ background: true });
      await firstStarted.promise;
      f.w.calls = f.w.calls.filter((stage) => stage !== "implement");
      add(2);
      await f.tick({ background: true });
      await secondStarted.promise;
      await f.tick({
        background: true,
      });
      assert.equal(dirs.size, 2);
      assert.equal(new Set(dirs.values()).size, 2);
      assert.equal(caches.size, 1);
      assert.equal(
        (await git([...caches][0], "worktree", "list", "--porcelain")).match(
          /^branch refs\/heads\/work\//gm,
        ).length,
        2,
      );
    } finally {
      unblock.resolve();
      await f.engine.drain();
      for (let attempt = 0; attempt < 3; attempt += 1) await f.tick();
    }
    assert.equal(peak, 2);
    assert.equal(dirs.size, 2);
    // Neither plan listed paths, so the clash is found at review and the newer ticket waits.
    assert.deepEqual(f.job("DEMO-2").waitingOn, ["DEMO-1"]);
    assert.ok(f.job("DEMO-1").pr);
    assert.equal(f.job("DEMO-2").pr, null);
    f.setPullRequestState("DEMO-1", "MERGED");
    await f.tick();
    await f.tick();
    assert.equal(f.job("DEMO-2").waitingOn, undefined);
    const db = new Store(f.state);
    try {
      for (const job of db.jobs()) {
        assert.ok(job.pr);
        assert.equal(
          await git(f.upstream, "show", job.branch + ":value.txt"),
          job.key + " correct",
        );
      }
    } finally {
      db.close();
    }
  },
);

test("rewrites an embedded hash before posting and sends plain text without markers", async (t) => {
  const f = await fixture(t),
    agent = f.w.agent;
  const sha = await git(f.source, "rev-parse", "HEAD");
  f.w.agent = async (stage, dir, data) => {
    if (stage === "write" && !data.correction)
      return {
        text: "Fixed in " + sha.slice(0, 8) + ".",
      };
    return agent(stage, dir, data);
  };
  await f.tick();
  f.reply("thread", "Fix the parser.");
  await f.tick();
  assert.equal(f.thread.comments.at(-1).body, "Updated value.");
  for (const body of [
    f.gh.openedText.title,
    f.gh.openedText.body,
    ...f.issue.comments.map((c) => c.body),
    f.thread.comments.at(-1).body,
  ]) {
    assert.doesNotMatch(body, /\b[a-f\d]{7,64}\b|ae-harness|<!--/i);
  }
  assert.ok(f.events().some((e) => e.kind === "published" && JSON.parse(e.body).sha));
});

test("memory returned by Liam reaches planning and implementation", async (t) => {
  const f = await fixture(t),
    agent = f.w.agent;
  const queried = [],
    seen = [];
  f.memory.recall = async (repo, query) => {
    queried.push([repo, query]);
    return {
      text: "Exercise empty input.",
      degraded: [],
    };
  };
  f.w.agent = async (stage, dir, input) => {
    if (stage === "plan" || stage === "implement") seen.push(input.memory.text);
    return agent(stage, dir, input);
  };
  await f.tick();
  assert.equal(queried[0][0], "example/repo");
  assert.deepEqual(seen, ["Exercise empty input.", "Exercise empty input."]);
});

test("legacy clone operations can finish and release their own directory", async (t) => {
  const f = await fixture(t);
  const dir = join(f.state, "work-old");
  await git(f.state, "clone", f.upstream, dir);
  await git(dir, "switch", "-c", "ae/old");
  const head = await git(dir, "rev-parse", "HEAD");
  await writeFile(join(dir, "old.txt"), "legacy");
  await f.w.commit(
    {
      key: "DEMO-1",
      branch: "ae/old",
    },
    {
      dir,
      head,
      base: head,
    },
    "fix(DEMO-1): finish pending change",
  );
  await f.w.release({
    dir,
  });
  await assert.rejects(readFile(join(dir, "old.txt")), {
    code: "ENOENT",
  });
});
test("steering an idle PR without reviewer comments creates one follow-up on that PR", async (t) => {
  const f = await fixture(t);
  await f.tick();
  f.control("request", "Handle a second value.");
  const original = f.w.agent;
  let calls = 0;
  f.w.agent = async (stage, dir, data) => {
    const result = await original(stage, dir, data);
    if (stage === "implement") {
      calls++;
      assert.equal(data.operatorDirection.at(-1).body, "Handle a second value.");
      await writeFile(join(dir, "second.txt"), "second value\n");
    }
    return result;
  };
  await f.tick();
  await f.tick();
  assert.equal(calls, 1);
  assert.equal(f.gh.openCount, 1);
  assert.equal(f.general.at(-1).body, "Updated value.");
  assert.ok(f.job().directionThrough > 0);
});

test("a crash right after a review wait is refreshed never leaves a stale candidate", async (t) => {
  // Arrange
  const f = await fixture(t, "standing", { queue: true });
  f.addTicket({ key: "DEMO-1", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  f.addTicket({ key: "DEMO-2", files: ["src/a.ts"], expectedPaths: [] });
  await f.tick();
  assert.equal(f.job("DEMO-2").op.phase, "review");
  assert.ok(f.job("DEMO-2").waitingOn?.length);
  await f.moveBase();
  f.setPullRequestState("DEMO-1", "MERGED");
  const journal = f.engine.journal,
    save = journal.save.bind(journal);
  journal.save = (job, kind, detail) => {
    const result = save(job, kind, detail);
    if (kind === "dependency-cleared") throw Error("simulated crash after the refresh was saved");
    return result;
  };
  // Act
  await f.tick().catch(() => {});
  journal.save = save;
  const stored = f.job("DEMO-2");
  // Assert
  assert.equal(stored.op.sha, undefined);
  assert.equal(stored.op.phase, "build");
  stored.retryAfter = 0;
  f.engine.journal.save(stored, "test-clock");
  await f.tick();
  await f.tick();
  assert.ok(f.job("DEMO-2").pr);
  assert.ok(!f.events("DEMO-2").some((e) => /Verified candidate changed/.test(e.body ?? "")));
});

test("an operation records the command history it starts after", async (t) => {
  // Arrange
  const f = await fixture(t);
  await f.tick();
  f.control("start");
  const expected = f.engine.journal.control(f.key).commandRevision;
  f.reply("thread", "Fix the parser.");
  const journal = f.engine.journal,
    save = journal.save.bind(journal),
    floors = [];
  journal.save = (job, kind, detail) => {
    if (kind === "received") floors.push(job.op.commandFloor);
    return save(job, kind, detail);
  };
  // Act
  await f.tick();
  // Assert
  assert.ok(expected > 0);
  assert.deepEqual(floors, [expected]);
});

test("a renamed file claims both its old and its new path", async (t) => {
  // Arrange
  const f = await fixture(t);
  const dir = await mkdtemp(join(tmpdir(), "ae-rename-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await git(dir, "init", "-b", "main");
  await writeFile(join(dir, "old.txt"), "one\ntwo\nthree\nfour\nfive\n");
  await git(dir, "add", "old.txt");
  await git(dir, "commit", "-m", "add");
  const base = await git(dir, "rev-parse", "HEAD");
  await git(dir, "mv", "old.txt", "new.txt");
  await git(dir, "commit", "-m", "rename");
  const sha = await git(dir, "rev-parse", "HEAD");
  // Act
  const paths = await f.w.changedPaths({ dir, base }, sha);
  // Assert
  assert.deepEqual(paths.sort(), ["new.txt", "old.txt"]);
});

test("the stored dependency rows follow the shared paths while the blockers stay the same", async (t) => {
  // Arrange
  const f = await fixture(t);
  const journal = f.engine.journal;
  const op = (expectedPaths) => ({
    phase: "build",
    target: "x",
    version: "1",
    prior: null,
    attempt: 0,
    plan: { expectedPaths },
  });
  const job = (key, extra) => ({
    key,
    project: "DEMO",
    repo: "example/repo",
    base: "main",
    branch: `agent/${key.toLowerCase()}`,
    seen: {},
    pr: null,
    ...extra,
  });
  journal.save(job("DEMO-1", { op: op([]), changedPaths: ["src/a.ts"] }), "started");
  const waiter = job("DEMO-2", { op: op(["src/a.ts"]) });
  journal.save(waiter, "started");
  assert.equal(await f.engine.gate(waiter, waiter.op, "build"), "blocked");
  assert.deepEqual(
    journal.dependencies("DEMO-2").map((d) => d.paths),
    [["src/a.ts"]],
  );
  journal.save(job("DEMO-1", { op: op([]), changedPaths: ["src/a.ts", "src/b.ts"] }), "changed");
  waiter.op = op(["src/a.ts", "src/b.ts"]);
  // Act
  const outcome = await f.engine.gate(waiter, waiter.op, "build");
  // Assert
  assert.equal(outcome, "blocked");
  assert.deepEqual(
    journal.dependencies("DEMO-2").map((d) => d.paths),
    [["src/a.ts", "src/b.ts"]],
  );
});

test("prior work leaves out the bookkeeping events the agent has no use for", async (t) => {
  // Arrange
  const f = await fixture(t);
  await f.tick();
  const job = f.job(f.key);
  const hidden = [
    "dependency-wait",
    "dependency-cleared",
    "claims-released",
    "rebuild-on-new-base",
  ];
  for (const kind of hidden) f.engine.journal.save(job, kind);
  f.engine.journal.save(job, "test-visible");
  // Act
  const kinds = f.engine.priorWork(job).map((entry) => entry.kind);
  // Assert
  assert.ok(kinds.includes("test-visible"));
  assert.deepEqual(
    kinds.filter((kind) => hidden.includes(kind)),
    [],
  );
});

test("stopping a waiting ticket clears its wait and its dependency rows", async (t) => {
  // Arrange
  const f = await fixture(t, "standing", { queue: true });
  f.addTicket({ key: "DEMO-1", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  f.addTicket({ key: "DEMO-2", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  const waiting = f.job("DEMO-2");
  assert.deepEqual(waiting.waitingOn, ["DEMO-1"]);
  assert.equal(f.engine.journal.dependencies("DEMO-2").length, 1);
  // Act
  f.controlFor("DEMO-2", "stop");
  await f.tick();
  // Assert
  const stopped = f.job("DEMO-2");
  assert.equal(stopped.waitingOn, undefined);
  assert.equal(stopped.claimedPaths, undefined);
  assert.deepEqual(f.engine.journal.dependencies("DEMO-2"), []);
  assert.equal(f.events("DEMO-2").filter((e) => e.kind === "dependency-cleared").length, 1);
});

test("stopping a ticket that holds claims but waits on nobody releases the claims", async (t) => {
  // Arrange
  const f = await fixture(t, "standing", { queue: true });
  f.addTicket({ key: "DEMO-1", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  const holding = f.job("DEMO-1");
  assert.ok(holding.claimedPaths?.length);
  assert.equal(holding.waitingOn, undefined);
  // Act
  f.controlFor("DEMO-1", "stop");
  await f.tick();
  // Assert
  assert.equal(f.job("DEMO-1").claimedPaths, undefined);
  assert.equal(f.events("DEMO-1").filter((e) => e.kind === "claims-released").length, 1);
});

test("stopping a ticket whose edges outlived its waitingOn clears the edges", async (t) => {
  // Arrange
  const f = await fixture(t, "standing", { queue: true });
  f.addTicket({ key: "DEMO-1", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  f.addTicket({ key: "DEMO-2", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  assert.equal(f.engine.journal.dependencies("DEMO-2").length, 1);
  const interrupted = f.job("DEMO-2");
  delete interrupted.waitingOn;
  f.engine.journal.save(interrupted, "test-clock");
  // Act
  f.controlFor("DEMO-2", "stop");
  await f.tick();
  // Assert
  assert.deepEqual(f.engine.journal.dependencies("DEMO-2"), []);
});

test("a checkout that fails during a refresh keeps the wait and the next tick refreshes", async (t) => {
  // Arrange
  const f = await fixture(t, "standing", { queue: true });
  f.addTicket({ key: "DEMO-1", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  f.addTicket({ key: "DEMO-2", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  assert.deepEqual(f.job("DEMO-2").waitingOn, ["DEMO-1"]);
  await f.moveBase();
  f.setPullRequestState("DEMO-1", "MERGED");
  const checkout = f.w.checkout.bind(f.w);
  let failures = 1;
  f.w.checkout = async (...args) => {
    if (failures-- > 0) throw Error("simulated checkout failure");
    return checkout(...args);
  };
  // Act
  await f.tick();
  // Assert
  const kept = f.job("DEMO-2");
  assert.deepEqual(kept.waitingOn, ["DEMO-1"]);
  assert.ok(kept.op);
  assert.ok(!kept.terminal);
  assert.equal(f.w.runs.filter((r) => r.stage === "implement" && r.key === "DEMO-2").length, 0);
  // Act again
  kept.retryAfter = 0;
  f.engine.journal.save(kept, "test-clock");
  await f.tick();
  await f.tick();
  // Assert the refresh happened
  const [run] = f.w.runs.filter((r) => r.stage === "implement" && r.key === "DEMO-2");
  assert.equal(run.base, f.movedBase);
  assert.ok(f.job("DEMO-2").pr);
});

test("a blocker whose pull request head is missing surfaces the adapter parse error and the waiter stays held", async (t) => {
  // Arrange
  const f = await fixture(t, "standing", { queue: true });
  f.addTicket({ key: "DEMO-1", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  f.addTicket({ key: "DEMO-2", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  assert.deepEqual(f.job("DEMO-2").waitingOn, ["DEMO-1"]);
  await git(f.upstream, "branch", "-D", f.job("DEMO-1").branch);
  const waiter = f.job("DEMO-2");
  waiter.retryAfter = 0;
  f.engine.journal.save(waiter, "test-clock");
  // Act
  await f.tick();
  // Assert
  const failure = f.events("DEMO-2").find((e) => e.kind === "error");
  assert.match(failure?.body ?? "", /expected string/i);
  assert.deepEqual(f.job("DEMO-2").waitingOn, ["DEMO-1"]);
  assert.ok(!f.job("DEMO-2").pr);
});

test("a corrupt stored dependency fails the gate instead of letting the ticket proceed", async (t) => {
  // Arrange
  const f = await fixture(t, "standing", { queue: true });
  f.addTicket({ key: "DEMO-1", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  f.addTicket({ key: "DEMO-2", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  assert.deepEqual(f.job("DEMO-2").waitingOn, ["DEMO-1"]);
  f.engine.journal.db
    .prepare("UPDATE ticket_dependencies SET paths=? WHERE waiter=?")
    .run("not json", "DEMO-2");
  const waiter = f.job("DEMO-2");
  waiter.retryAfter = 0;
  f.engine.journal.save(waiter, "test-clock");
  // Act
  await f.tick();
  // Assert
  const failure = f.events("DEMO-2").find((e) => e.kind === "error");
  assert.match(failure?.body ?? "", /DEMO-2 on DEMO-1 is corrupt/);
  assert.equal(f.w.runs.filter((r) => r.stage === "implement" && r.key === "DEMO-2").length, 0);
  assert.ok(!f.job("DEMO-2").pr);
});

test("edges left behind by an interrupted wait are cleared when the ticket proceeds", async (t) => {
  // Arrange
  const f = await fixture(t, "standing", { queue: true });
  f.addTicket({ key: "DEMO-1", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  f.addTicket({ key: "DEMO-2", files: ["src/a.ts"], expectedPaths: ["src/a.ts"] });
  await f.tick();
  assert.equal(f.engine.journal.dependencies("DEMO-2").length, 1);
  const interrupted = f.job("DEMO-2");
  delete interrupted.waitingOn;
  f.engine.journal.save(interrupted, "test-clock");
  f.controlFor("DEMO-1", "stop");
  // Act
  await f.tick();
  // Assert
  assert.deepEqual(f.engine.journal.dependencies("DEMO-2"), []);
});
