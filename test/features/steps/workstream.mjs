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
