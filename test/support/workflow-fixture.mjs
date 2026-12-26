import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import { command } from "../../src/adapters/runtime/process.ts";
import { Engine } from "../../src/application/workstreams.ts";
import { Store } from "../../src/adapters/journal/sqlite-journal.ts";
import { Worker } from "../../src/adapters/agents/git-workspace.ts";
import { human } from "../../src/domain/discussion.ts";
import { plain } from "../../src/adapters/issues/jira-cli.adapter.ts";

const git = async (cwd, ...args) =>
  (
    await command("git", args, {
      cwd,
    })
  ).out;
export async function fixture(t, authority = "standing") {
  const root = await mkdtemp(join(tmpdir(), "ae-test-"));
  const original = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = join(root, "gitconfig");
  t.after(async () => {
    if (original) process.env.GIT_CONFIG_GLOBAL = original;
    else delete process.env.GIT_CONFIG_GLOBAL;
    await rm(root, {
      recursive: true,
      force: true,
    });
  });
  const upstream = join(root, "upstream.git"),
    source = join(root, "source"),
    state = join(root, "state");
  await mkdir(state);
  await git(root, "init", "--bare", "-b", "main", upstream);
  await git(root, "config", "--global", "user.name", "Test");
  await git(root, "config", "--global", "user.email", "test@example.invalid");
  await git(
    root,
    "config",
    "--global",
    "url." + upstream + ".insteadOf",
    "https://github.com/example/repo.git",
  );
  await git(root, "clone", upstream, source);
  await writeFile(join(source, "value.txt"), "original\n");
  await writeFile(
    join(source, "check.mjs"),
    "import {readFileSync} from 'node:fs';if(!readFileSync('value.txt','utf8').includes('correct'))process.exit(1);",
  );
  await git(source, "add", ".");
  await git(source, "commit", "-m", "initial");
  await git(source, "push", "origin", "main");
  let rejectTicketComments = false;
  const project = {
    repo: "example/repo",
    base: "main",
    checks: [["node", "check.mjs"]],
    image: "node:22",
    planAuthority: authority,
    reviewers: [],
    watchCI: false,
  };
  const c = {
    stateDir: state,
    jiraUrl: "https://example.atlassian.net",
    githubHost: "github.com",
    status: "In Progress",
    maxParallelWorkstreams: 1,
    projects: {
      DEMO: project,
    },
    repairAttempts: 3,
  };
  let store = new Store(state);
  t.after(() => store.close());
  const key = "DEMO-1";
  const issue = {
    key,
    summary: "Fix value",
    description: "Return correct value",
    project: "DEMO",
    assignee: "me",
    status: c.status,
    comments: [],
  };
  const jira = {
    namespace: "test",
    discover: async () => [
      {
        key,
        id: "123",
        project: "DEMO",
        summary: "Fix value",
        url: "https://example.invalid/issue/1",
        status: c.status,
      },
    ],
    issue: async () => structuredClone(issue),
    post: async (_k, body) => {
      const comment = {
        id: String(issue.comments.length + 1),
        actor: "me",
        body,
      };
      if (!body.includes("To approve this plan")) issue.comments.push(comment);
      return { id: comment.id };
    },
  };
  const thread = {
    id: "T1",
    path: "value.txt",
    line: 1,
    hunk: "original",
    comments: [],
  };
  const general = [];
  let conflicting = false;
  const gh = {
    login: "me",
    openCount: 0,
    readyCount: 0,
    state: "OPEN",
    failOpen: false,
    async open(job, title, body) {
      this.openedText = {
        title,
        body,
      };
      if (this.failOpen) {
        this.failOpen = false;
        throw Error("simulated loss after push");
      }
      this.openCount++;
      return 7;
    },
    async ready() {
      this.readyCount++;
    },
    async pr(j) {
      return {
        state: this.state,
        url: "https://example.invalid/pr/7",
        headRefOid: await w.remote(j, j.branch),
        mergeable: conflicting ? "CONFLICTING" : "MERGEABLE",
        threads: structuredClone([thread]),
        general: structuredClone(general),
      };
    },
    async reply(j, target, body) {
      const dest = target === "thread:T1" ? thread.comments : general;
      const comment = {
        id: String(dest.length + 1),
        body,
        actor: "me",
        association: "OWNER",
        type: "User",
        own: true,
      };
      dest.push(comment);
      return { id: comment.id };
    },
  };
  const w = new Worker(c);
  w.calls = [];
  w.breakFirst = false;
  w.askFirst = false;
  w.changeDuringCheck = false;
  w.agent = async (stage, dir, data) => {
    w.calls.push(stage);
    if (stage === "write") {
      if (data.kind === "prBody")
        return {
          text: `## Summary\n\n${data.evidence.summary} ${data.evidence.ticketUrl}`,
        };
      return {
        text: data.evidence.draft,
      };
    }
    if (stage === "plan") {
      const clarify =
        w.askFirst && !data.request.data.comments.some((v) => v.body.includes("confirmed"));
      return {
        decision: clarify ? "question" : "build",
        report: clarify ? "Which value?" : "Set the requested value and test it.",
        risks: [],
        acceptanceCriteria: [
          {
            id: "AC-1",
            criterion: "The value passes the executable check.",
            checkIds: ["CHECK-1"],
            manual: "",
          },
        ],
        sources: ["value.txt"],
        optimisations: ["Benchmark the parser separately."],
        lesson: "",
      };
    }
    if (stage === "implement") {
      assert.match(await readFile(data.planFile, "utf8"), /Status: approved/);
      const value =
        w.breakFirst && !data.observedFailure
          ? "broken"
          : data.request.target === "conflict"
            ? "both sides correct"
            : data.request.target === "thread:T1"
              ? "review correct"
              : "correct";
      await writeFile(join(dir, "value.txt"), value + "\n");
      return {
        decision: "changed",
        report: "Updated value.",
        title: "fix(DEMO-1): correct value",
        lesson: data.observedFailure ? "pending human feedback" : "",
      };
    }
    return {
      verdict: "pass",
      report: "Checked candidate.",
    };
  };
  w.checks = async (j, wk, sha) => {
    assert.equal(sha, await git(wk.dir, "rev-parse", "HEAD"));
    if (w.breakFirst && !w.failureObserved) {
      w.failureObserved = true;
      throw Error("fixture check failed: parser rejected empty input");
    }
    await command(process.execPath, ["check.mjs"], {
      cwd: wk.dir,
    });
    if (w.changeDuringCheck) issue.assignee = "other";
    return {
      sha,
      commands: [["node", "check.mjs"]],
      output: "passed",
    };
  };
  const memory = {
    sync: async () => {},
    recall: async () => ({
      text: "prior Liam lesson",
      degraded: [],
    }),
  };
  let engine = new Engine(
    c,
    { journal: store, tracker: jira, pullRequests: gh, workspace: w, memory },
    "me",
  );
  return {
    key,
    c,
    issue,
    thread,
    gh,
    w,
    general,
    source,
    state,
    upstream,
    engine,
    jira,
    memory,
    control(kind, text) {
      return store.recordOperatorCommand(key, {
        kind,
        ...(text === undefined ? {} : { text }),
        token: crypto.randomUUID(),
      });
    },
    rejectTicketComments() {
      rejectTicketComments = true;
    },
    async tick(options) {
      await engine.tick(options);
      if (authority !== "standing") return;
      for (let attempts = 0; attempts < (options?.background ? 1000 : 10); attempts += 1) {
        if (options?.background && w.calls.includes("implement")) return;
        let approved = false;
        for (const current of store.jobs()) {
          if (!current.op) continue;
          if (current.pendingTicketComment && rejectTicketComments) {
            // Mirrors the dashboard decision handler.
            current.rejectedTicketComment = current.pendingTicketComment.fingerprint;
            delete current.pendingTicketComment;
            delete current.approvedTicketComment;
            store.save(current, "ticket-comment-approval", { decision: "reject" });
            approved = true;
          } else if (current.pendingTicketComment) {
            current.approvedTicketComment = current.pendingTicketComment.id;
            store.save(current, "test-comment-approved");
            approved = true;
          } else if (current.op.phase === "approval") {
            current.op.dashboardReview = { action: "approve", comment: "Test operator approval" };
            store.save(current, "test-plan-approved");
            approved = true;
          }
        }
        if (!approved && !options?.background) return;
        if (!approved && !engine.active.size && !engine.queue.size) return;
        if (!approved) {
          await new Promise((resolve) => setTimeout(resolve, 1));
          continue;
        }
        await engine.tick(options);
      }
    },
    job() {
      return store.jobs()[0];
    },
    events() {
      return store.events(key, 200);
    },
    restart() {
      store.close();
      store = new Store(state);
      engine = new Engine(
        c,
        { journal: store, tracker: jira, pullRequests: gh, workspace: w, memory },
        "me",
      );
    },
    async moveBase() {
      await writeFile(join(source, "value.txt"), "base changed\n");
      await git(source, "commit", "-am", "change base");
      await git(source, "push", "origin", "main");
      conflicting = true;
    },
    reply(where, body) {
      const list = where === "jira" ? issue.comments : thread.comments;
      list.push({
        id: String(list.length + 1),
        body,
        actor: where === "jira" ? "me" : "reviewer",
        association: "MEMBER",
        type: "User",
      });
    },
    clearBackoff() {
      const j = this.job();
      j.retryAfter = 0;
      store.save(j, "test-clock");
    },
  };
}
