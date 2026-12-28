import { Given, When, Then, After, setDefaultTimeout } from "@cucumber/cucumber";
import assert from "node:assert/strict";
import { fixture } from "../../support/workflow-fixture.mjs";

setDefaultTimeout(20000);
Given("an assigned issue is in progress", async function () {
  this.cleanups = [];
  this.f = await fixture({ after: (fn) => this.cleanups.push(fn) });
});
After(async function () {
  for (const fn of (this.cleanups ?? []).reverse()) await fn();
});
When("the daemon processes the issue", async function () {
  await this.f.tick();
});
Then("one pull request is ready for human review", function () {
  assert.equal(this.f.gh.openCount, 1);
  // Receipt retries while a ticket comment awaits approval; marking ready is idempotent.
  assert.ok(this.f.gh.readyCount >= 1);
});
Then("the ticket contains a link to the pull request", function () {
  assert.match(this.f.issue.comments.at(-1).body, /https:\/\/example.invalid\/pr\/7/);
});
Given("the issue has a pull request ready for review", async function () {
  await this.f.tick();
  assert.equal(this.f.job().pr, 7);
});
Given("a reviewer asks for an ambiguous change", function () {
  this.f.w.askFirst = true;
  this.f.reply("thread", "Which value should we return?");
});
Then("the reviewer receives a question in the original thread", function () {
  assert.match(this.f.thread.comments.at(-1).body, /Which value/);
  assert.equal(this.f.general.length, 0);
});
When("the reviewer clarifies the expected behaviour", function () {
  this.f.reply("thread", "confirmed");
});
Then("the correction appears in the same pull request and thread", function () {
  assert.equal(this.f.gh.openCount, 1);
  assert.equal(this.f.thread.comments.at(-1).body, "Updated value.");
  assert.equal(this.f.general.length, 0);
});
Given("another engineer takes ownership during testing", function () {
  this.f.w.changeDuringCheck = true;
});
Then("no branch is published and no pull request is opened", async function () {
  const j = this.f.job();
  assert.equal(await this.f.w.remote(j, j.branch), null);
  assert.equal(this.f.gh.openCount, 0);
});
Given("publication is interrupted after pushing the branch", function () {
  this.f.gh.failOpen = true;
});
When("the daemon restarts and retries", async function () {
  this.f.restart();
  this.f.clearBackoff();
  await this.f.tick();
});
Then("the implementation has run only once", function () {
  assert.equal(this.f.w.calls.filter((c) => c === "implement").length, 1);
});
Given("the operator pauses the workstream during its checks", function () {
  const f = this.f,
    checks = f.w.checks;
  f.w.checks = async (...args) => {
    const result = await checks(...args);
    f.control("pause");
    return result;
  };
});
Then("the review checkpoint is durable and the pull request is unpublished", function () {
  assert.equal(this.f.job().op.phase, "review");
  assert.equal(this.f.gh.openCount, 0);
});
When("the operator resumes the workstream", function () {
  this.f.control("resume");
});
Given("the operator adds context and a side request during verification", function () {
  const f = this.f,
    checks = f.w.checks,
    agent = f.w.agent;
  this.received = new Map();
  f.w.checks = async (...args) => {
    const result = await checks(...args);
    f.control("context", "Legacy clients need this behaviour");
    f.control("request", "Document the empty case");
    f.w.checks = checks;
    return result;
  };
  f.w.agent = async (stage, dir, data) => {
    if (data.operatorDirection?.length)
      this.received.set(
        stage,
        data.operatorDirection.map((n) => n.body),
      );
    return agent(stage, dir, data);
  };
});
Then("the revised plan and implementation both receive the saved direction", function () {
  for (const stage of ["plan", "implement"])
    assert.deepEqual(this.received.get(stage), [
      "Legacy clients need this behaviour",
      "Document the empty case",
    ]);
});
Given("the operator will reject the ticket comment", function () {
  this.f.rejectTicketComments();
});
Then("the ticket is not left waiting in receipt", function () {
  const j = this.f.job();
  assert.equal(j.op, null);
  assert.equal(j.pendingTicketComment, undefined);
});
Then("no comment is posted to the ticket", function () {
  assert.equal(this.f.issue.comments.length, 0);
});
Then("the rejection is recorded for the dashboard", function () {
  assert.ok(this.f.events().some((e) => e.kind === "ticket-comment-rejected"));
});

const MOVED_BASE_MISSING = "the base has not moved in this scenario";
const DEPENDENCY_WAIT_EVENT = "dependency-wait";
const SUPERSEDED_OR_BASE_CHANGED = ["superseded", "superseded-before-push", "base-changed"];
const NAMES_SEPARATOR = /\s*,\s*/;
const names = (text) => text.split(NAMES_SEPARATOR).filter(Boolean);
const implementRuns = (f, key) => f.w.runs.filter((r) => r.stage === "implement" && r.key === key);
const eventsOf = (f, key, kind) => f.events(key).filter((e) => e.kind === kind);

Given("the queue allows two parallel workstreams", async function () {
  this.f = await fixture({ after: (fn) => this.cleanups.push(fn) }, "standing", { queue: true });
});
Given("the queue allows two parallel workstreams and the Jira workflow", async function () {
  this.f = await fixture({ after: (fn) => this.cleanups.push(fn) }, "standing", {
    queue: true,
    jiraWorkflow: true,
  });
});
Given("the receipt comment is left awaiting approval", function () {
  this.f.leaveReceiptCommentsPending();
});
When(
  /^(DEMO-\d+) is assigned, expecting (nothing|"[^"]*") and changing "([^"]*)"$/,
  function (key, expected, changed) {
    this.f.addTicket({
      key,
      files: names(changed),
      expectedPaths: expected === "nothing" ? [] : names(expected.slice(1, -1)),
    });
  },
);
Given("the implementation of {word} asks {string}", function (key, question) {
  this.f.tickets.get(key).question = question;
});
Given("the implementation of {word} waits until {word} has committed", function (key, blocker) {
  const f = this.f,
    release = f.holdImplement(key, `the checks of ${blocker} to finish`),
    checks = f.w.checks;
  // Checks run after the candidate commit, so the blocker's paths are known by then.
  // The latch opens even when the checks fail, so the held ticket is never left waiting.
  f.w.checks = async (j, ...rest) => {
    try {
      return await checks(j, ...rest);
    } finally {
      if (j.key === blocker) release();
    }
  };
});
Given("the direction of {word} changes during its checks", function (key) {
  const f = this.f,
    checks = f.w.checks;
  f.w.checks = async (j, ...rest) => {
    const result = await checks(j, ...rest);
    if (j.key === key) {
      f.controlFor(key, "context", "Use the other module");
      f.w.checks = checks;
    }
    return result;
  };
});
Given("the base moves and the implementation of {word} fails once", function (key) {
  const f = this.f,
    agent = f.w.agent;
  f.w.agent = async (stage, dir, data) => {
    if (stage === "implement" && data.ticket.key === key) {
      f.w.agent = agent;
      await f.moveBase();
      throw Error("simulated agent crash");
    }
    return agent(stage, dir, data);
  };
});
When("{word} is answered", function (key) {
  const ticket = this.f.tickets.get(key);
  ticket.question = undefined;
  ticket.issue.comments.push({ id: "answer", actor: "me", body: "The api module owns it." });
});
When("the daemon restarts", function () {
  this.f.restart();
});
When("the pull request of {word} is merged", function (key) {
  this.f.setPullRequestState(key, "MERGED");
});
When("the pull request of {word} is closed without merging", function (key) {
  this.f.setPullRequestState(key, "CLOSED");
});
When("the pull request of {word} can no longer be read", function (key) {
  this.f.makePullRequestUnreadable(key);
});
When("the operator pauses {word}", function (key) {
  this.f.controlFor(key, "pause");
});
When("the operator stops {word}", function (key) {
  this.f.controlFor(key, "stop");
});
When("the base branch moves", async function () {
  await this.f.moveBase();
});
When("the operator releases {word} from {word}", function (key, blocker) {
  this.f.controlFor(key, "release", blocker);
});
When("the queue puts {word} before {word}", function (first, second) {
  this.f.reorderQueue([first, second]);
});
When("hosted checks fail for {word}", function (key) {
  this.f.c.projects.DEMO.watchCI = true;
  this.f.gh.failing.add(key);
});

Then("{word} has opened a pull request", function (key) {
  assert.ok(this.f.gh.opened.includes(key), `${key} never opened a pull request`);
  assert.ok(this.f.job(key).pr, `${key} has no pull request recorded`);
});
Then("{word} was finished as {string}", function (key, kind) {
  const kinds = this.f.events(key).map((e) => e.kind);
  assert.ok(kinds.includes(kind), `${key} was not finished as ${kind}: ${kinds.join(", ")}`);
});
Then("{word} has no pull request", function (key) {
  assert.equal(this.f.gh.opened.includes(key), false, `${key} opened a pull request`);
  assert.ok(!this.f.job(key).pr, `${key} has a pull request recorded`);
});
Then("{word} still has its pull request open", function (key) {
  assert.ok(this.f.job(key).pr);
  assert.ok(!this.f.job(key).terminal);
});
Then("{word} has not run the implementation", function (key) {
  assert.equal(
    implementRuns(this.f, key).length,
    0,
    `${key} ran the implementation although an older ticket holds its files`,
  );
});
Then("{word} has run the implementation {int} times", function (key, count) {
  assert.equal(implementRuns(this.f, key).length, count);
});
Then("{word} waits on {string}", function (key, blockers) {
  const j = this.f.job(key);
  assert.deepEqual(
    j.waitingOn,
    names(blockers),
    `${key} does not wait: it ran the implementation ${implementRuns(this.f, key).length} time(s), pull request ${j.pr ?? "none"}`,
  );
});
Then("{word} is held at review", function (key) {
  const j = this.f.job(key);
  assert.equal(j.op?.phase, "review");
  assert.ok(j.waitingOn?.length, `${key} is at review but not waiting`);
});
Then("{word} is still in receipt", function (key) {
  assert.equal(this.f.job(key).op?.phase, "receipt");
});
Then("{word} is handed off for review", function (key) {
  assert.equal(this.f.job(key).handedOff, true);
});
Then("{word} recorded one dependency wait naming {string}", function (key, path) {
  const waits = eventsOf(this.f, key, DEPENDENCY_WAIT_EVENT);
  assert.equal(waits.length, 1, `${key} recorded ${waits.length} dependency waits`);
  assert.ok(waits[0].body.includes(path), `the wait does not name ${path}: ${waits[0].body}`);
});
Then("{word} never waited for another ticket", function (key) {
  const waits = eventsOf(this.f, key, DEPENDENCY_WAIT_EVENT);
  assert.equal(waits.length, 0, `${key} recorded ${waits.length} dependency waits`);
  assert.deepEqual(this.f.job(key).waitingOn ?? [], []);
});
Then("{word} was not finished as superseded or base-changed", function (key) {
  const finished = this.f
    .events(key)
    .map((e) => e.kind)
    .filter((kind) => SUPERSEDED_OR_BASE_CHANGED.includes(kind));
  assert.deepEqual(finished, []);
});
Then("the pull request of {word} contains the moved base", async function (key) {
  assert.ok(this.f.movedBase, MOVED_BASE_MISSING);
  assert.equal(await this.f.prContainsMovedBase(key), true);
});
Then("the implementation of {word} received the moved base in a fresh worktree", function (key) {
  assert.ok(this.f.movedBase, MOVED_BASE_MISSING);
  const [run] = implementRuns(this.f, key);
  assert.ok(run, `${key} never ran the implementation`);
  assert.equal(run.base, this.f.movedBase);
  const planDirs = this.f.w.runs.filter((r) => r.stage === "plan" && r.key === key);
  assert.ok(
    planDirs.every((r) => r.dir !== run.dir),
    "the planning worktree was reused",
  );
});
