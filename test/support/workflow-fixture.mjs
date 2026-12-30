import assert from "node:assert/strict";
import { z } from "zod";
import { dirname, join } from "node:path";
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
const FIRST_KEY = "DEMO-1";
const VALUE_FILE = "value.txt";
const LEGACY_PR_NUMBER = 7;
const QUEUE_PARALLELISM = 2;
const HOLD_TIMEOUT_MS = 10000;
const MOVED_BASE_FILE = "moved.txt";
const CI_FIX_TARGET = "ci";
const JIRA_WORKFLOW = {
  trigger: "To Do",
  working: "In Progress",
  input: "Needs Input",
  review: "In Review",
};
const ticketNumber = (key) => Number(key.split("-")[1]);

/**
 * Builds a real git and SQLite workflow with a stubbed agent and GitHub.
 * `queue` serves several tickets with two parallel workstreams; `jiraWorkflow` turns on tracker transitions.
 */
export async function fixture(
  t,
  authority = "standing",
  { queue = false, jiraWorkflow = false } = {},
) {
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
  await writeFile(join(source, VALUE_FILE), queue ? "correct\n" : "original\n");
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
    ...(jiraWorkflow ? { jiraWorkflow: JIRA_WORKFLOW } : {}),
  };
  const c = {
    stateDir: state,
    jiraUrl: "https://example.atlassian.net",
    githubHost: "github.com",
    status: "In Progress",
    maxParallelWorkstreams: queue ? QUEUE_PARALLELISM : 1,
    ...(jiraWorkflow
      ? {
          trackerUpdateGates: {
            workStarted: "automatic",
            needsInput: "automatic",
            readyForReview: "automatic",
          },
        }
      : {}),
    projects: {
      DEMO: project,
    },
    repairAttempts: 3,
  };
  let store = new Store(state);
  t.after(() => store.close());
  const key = FIRST_KEY;
  const initialStatus = jiraWorkflow ? JIRA_WORKFLOW.trigger : c.status;
  const makeIssue = (ticketKey) => ({
    key: ticketKey,
    summary: "Fix value",
    description: "Return correct value",
    project: "DEMO",
    assignee: "me",
    status: initialStatus,
    comments: [],
  });
  const issue = makeIssue(key);
  // Tickets the tracker currently serves, in assignment order.
  const tickets = new Map();
  const addTicket = ({ key: ticketKey, files, expectedPaths, question }) => {
    const ticket = {
      key: ticketKey,
      issue: ticketKey === key ? issue : makeIssue(ticketKey),
      files,
      expectedPaths,
      question,
    };
    tickets.set(ticketKey, ticket);
    return ticket;
  };
  if (!queue) addTicket({ key, files: [VALUE_FILE] });
  const jira = {
    namespace: "test",
    discover: async () =>
      [...tickets.values()].map((ticket) => ({
        key: ticket.key,
        id: ticket.key === key ? "123" : ticket.key,
        project: "DEMO",
        summary: ticket.issue.summary,
        url: `https://example.invalid/issue/${ticketNumber(ticket.key)}`,
        status: ticket.issue.status,
      })),
    issue: async (ticketKey) => structuredClone(tickets.get(ticketKey).issue),
    post: async (ticketKey, body) => {
      const comments = tickets.get(ticketKey).issue.comments;
      const comment = {
        id: String(comments.length + 1),
        actor: "me",
        body,
      };
      if (!body.includes("To approve this plan")) comments.push(comment);
      return { id: comment.id };
    },
    ...(jiraWorkflow
      ? {
          transition: async (ticketKey, status) => {
            tickets.get(ticketKey).issue.status = status;
          },
        }
      : {}),
  };
  const thread = {
    id: "T1",
    path: "value.txt",
    line: 1,
    hunk: "original",
    comments: [],
  };
  const generals = new Map();
  const generalFor = (ticketKey) => {
    if (!generals.has(ticketKey)) generals.set(ticketKey, []);
    return generals.get(ticketKey);
  };
  const general = generalFor(key);
  let conflicting = false;
  let movedBase = null;
  let approveComments = true;
  const gh = {
    login: "me",
    openCount: 0,
    readyCount: 0,
    state: "OPEN",
    // Per-ticket pull request state; a ticket without an entry reads `state`.
    states: new Map(),
    failing: new Set(),
    // Tickets whose pull request lookup throws, as for a retargeted or renamed pull request.
    unreadable: new Set(),
    opened: [],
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
      this.opened.push(job.key);
      return queue ? ticketNumber(job.key) : LEGACY_PR_NUMBER;
    },
    async failedChecks(j) {
      return this.failing.has(j.key)
        ? [{ id: 1, name: "integration", detail: "remote failure" }]
        : [];
    },
    async ready() {
      this.readyCount++;
    },
    async pr(j) {
      if (this.unreadable.has(j.key)) throw Error(`cannot read the pull request of ${j.key}`);
      return {
        state: this.states.get(j.key) ?? this.state,
        url: `https://example.invalid/pr/${j.pr}`,
        // The real adapter rejects a missing head with this same parse error.
        headRefOid: z.string().parse(await w.remote(j, j.branch)),
        mergeable: conflicting ? "CONFLICTING" : "MERGEABLE",
        threads: structuredClone([thread]),
        general: structuredClone(generalFor(j.key)),
      };
    },
    async reply(j, target, body) {
      const dest = target === "thread:T1" ? thread.comments : generalFor(j.key);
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
  // One entry per agent invocation, for assertions on which ticket ran what and where.
  w.runs = [];
  // A pending promise here holds that ticket's implement run.
  w.holds = new Map();
  w.agent = async (stage, dir, data) => {
    w.calls.push(stage);
    w.runs.push({
      stage,
      key: data.ticket?.key,
      dir,
      target: data.request?.target,
      base: data.base,
      head: data.head,
    });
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
        ...(tickets.get(data.ticket.key)?.expectedPaths
          ? { expectedPaths: tickets.get(data.ticket.key).expectedPaths }
          : {}),
      };
    }
    if (stage === "implement") {
      await w.holds.get(data.ticket.key);
      assert.match(await readFile(data.planFile, "utf8"), /Status: approved/);
      const ticket = tickets.get(data.ticket.key);
      const value =
        w.breakFirst && !data.observedFailure
          ? "broken"
          : data.request.target === "conflict"
            ? "both sides correct"
            : data.request.target === "thread:T1"
              ? "review correct"
              : "correct";
      for (const file of ticket.files) {
        await mkdir(dirname(join(dir, file)), { recursive: true });
        await writeFile(
          join(dir, file),
          file === VALUE_FILE ? value + "\n" : `${ticket.key} change\n`,
        );
      }
      if (data.request.target === CI_FIX_TARGET && queue)
        await writeFile(join(dir, `ci-fix-${ticket.key}.txt`), "Fix hosted CI.\n");
      return {
        decision: ticket.question ? "question" : "changed",
        report: ticket.question ?? "Updated value.",
        title: `fix(${ticket.key}): correct value`,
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
    tickets,
    addTicket,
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
    control(kind, text, token) {
      return this.controlFor(key, kind, text, token);
    },
    controlFor(ticketKey, kind, text, token = crypto.randomUUID()) {
      return store.recordOperatorCommand(ticketKey, {
        kind,
        ...(text === undefined ? {} : { text }),
        token,
      });
    },
    rejectTicketComments() {
      rejectTicketComments = true;
    },
    leaveReceiptCommentsPending() {
      approveComments = false;
    },
    // Holds the ticket's implement run until the returned function is called; the hold fails
    // with a message naming `waitingFor` when it is never released.
    holdImplement(ticketKey, waitingFor) {
      const latch = Promise.withResolvers();
      const timer = setTimeout(
        () => latch.reject(Error(`${ticketKey} was held for ${waitingFor} but it never happened`)),
        HOLD_TIMEOUT_MS,
      );
      timer.unref();
      w.holds.set(
        ticketKey,
        latch.promise.finally(() => clearTimeout(timer)),
      );
      return latch.resolve;
    },
    setPullRequestState(ticketKey, prState) {
      gh.states.set(ticketKey, prState);
    },
    makePullRequestUnreadable(ticketKey) {
      gh.unreadable.add(ticketKey);
    },
    reorderQueue(keys) {
      keys.forEach((ticketKey, index) => {
        const current = store.job(ticketKey);
        current.queuePriority = index;
        store.save(current, "test-reorder");
      });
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
            store.save(current, "ticket-comment-approval", {
              decision: "reject",
            });
            approved = true;
          } else if (current.pendingTicketComment && current.pr && !approveComments) {
            continue;
          } else if (current.pendingTicketComment) {
            current.approvedTicketComment = current.pendingTicketComment.id;
            store.save(current, "test-comment-approved");
            approved = true;
          } else if (current.op.phase === "approval") {
            current.op.dashboardReview = {
              action: "approve",
              comment: "Test operator approval",
            };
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
    job(ticketKey) {
      return ticketKey ? store.job(ticketKey) : store.jobs()[0];
    },
    events(ticketKey = key) {
      return store.events(ticketKey, 200);
    },
    async prContainsMovedBase(ticketKey) {
      const j = store.job(ticketKey);
      const head = await w.remote(j, j.branch);
      return (await git(upstream, "rev-list", head)).split("\n").includes(movedBase);
    },
    get movedBase() {
      return movedBase;
    },
    restart() {
      store.close();
      store = new Store(state);
      engine = new Engine(
        c,
        {
          journal: store,
          tracker: jira,
          pullRequests: gh,
          workspace: w,
          memory,
        },
        "me",
      );
    },
    async moveBase() {
      if (queue) {
        // Leaves value.txt alone so the executable check keeps passing on the new base.
        await writeFile(join(source, MOVED_BASE_FILE), "base moved\n");
        await git(source, "add", MOVED_BASE_FILE);
        await git(source, "commit", "-m", "move base");
      } else {
        await writeFile(join(source, VALUE_FILE), "base changed\n");
        await git(source, "commit", "-am", "change base");
        conflicting = true;
      }
      await git(source, "push", "origin", "main");
      movedBase = await git(source, "rev-parse", "HEAD");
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
