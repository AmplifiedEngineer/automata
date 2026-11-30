import {resolveRole,roleSkills} from './adapters/agents/roles.ts';
import { tracing } from "./adapters/telemetry/tracing.ts";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { controlWorkstream } from "./application/control.ts";
import { controlCommand } from "./adapters/operations/message-schema.ts";
import { Database as DatabaseSync } from "bun:sqlite";
import { join } from "node:path";
import { once } from "node:events";
import { z } from "zod";
import { configuration } from "./adapters/configuration/libsql-config.ts";
import type { Config } from "./adapters/configuration/schema.ts";
import { Github } from "./adapters/issues/github-jira-api.ts";
import { createTracker, identity } from "./adapters/issues/issue-trackers.ts";
import { Engine } from "./application/workstreams.ts";
import { Worker } from "./adapters/agents/git-workspace.ts";
import { Store } from "./adapters/journal/sqlite-journal.ts";
import { Liam } from "./adapters/memory/liam.ts";
import { LocalJournalMemory, ResilientMemory } from "./adapters/memory/resilient.ts";
import { ask } from "./application/ask.ts";
import { runDaemon } from "./adapters/operations/daemon.ts";
import { service } from "./adapters/operations/service.ts";
import { openDashboard } from "./adapters/operations/dashboard.ts";
import { agentProvider } from "./adapters/agents/coding-agents.ts";
import { command } from "./adapters/runtime/process.ts";
import { runRunnerCommand } from "./adapters/github-actions/sidecar.ts";
import { runSetupWizard } from "./adapters/operations/setup-wizard.ts";
import { access } from "node:fs/promises";

async function main() {
  const [cmd = "help", key, ...words] = process.argv.slice(2);
  process.umask(0o077);
  if (cmd === "help") {
    console.log(
      "Commands: setup, service install|start|stop|restart|status|uninstall, config import FILE, runner serve|dispatch OWNER/REPO REF TASK, run, once, web, status, doctor, history TICKET, ask TICKET QUESTION, pause|resume TICKET, context|request TICKET TEXT",
    );
    return;
  }
  z.enum([
    "service",
    "setup",
    "config",
    "run",
    "once",
    "web",
    "status",
    "doctor",
    "history",
    "ask",
    "pause",
    "resume",
    "context",
    "request",
    "runner",
  ]).parse(cmd);
  const path = process.env.AE_CONFIG ?? "config.json";
  const configExists = async () => { try { await access(path); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; } };
  if (cmd === "setup") return runSetupWizard(path);
  if (cmd === "run" && !(await configExists())) return runSetupWizard(path);
  if (cmd !== "runner" && !(await configExists()))
    throw Error("No config.json was found. Run `npm start` or `npm run setup` to open the first-run setup wizard.");
  if (cmd === "service") return service(key);
  if (cmd === "runner") return runRunnerCommand(key, ...words);
  if (cmd === "config") {
    if (key !== "import" || words.length !== 1) throw Error("Use config import TENANT.json");
    const c = await configuration(path, { importFile: words[0] });
    console.log("Saved settings for " + c.tenant);
    return;
  }
  let c: Config;
  try {
    c = await configuration(path, {
      readCache: ["web", "status", "history", "pause", "resume", "context", "request"].includes(cmd),
    });
  } catch (error) {
    if (cmd === "run" && /no configuration|no such table: tenants|Run config import with a tenant definition/i.test(error.message))
      return runSetupWizard(path);
    throw error;
  }
  const store = new Store(c.stateDir),
    memory = new ResilientMemory(new Liam(c), new LocalJournalMemory(store));
  const telemetry = tracing();
  const worker = new Worker(c, store, telemetry,()=>configuration(path)),
    gh = new Github(c.githubHost),
    tracker = createTracker(c, gh),
    deps = { store, c, memory, worker, gh, tracker };
  try {
    if (["pause", "resume", "context", "request"].includes(cmd)) {
      const input = controlCommand.parse({
        kind: cmd,
        token: randomUUID(),
        ...(words.length ? { text: words.join(" ") } : {}),
      });
      controlWorkstream(store, key, input);
      console.log("Recorded " + cmd + " for " + key);
      return;
    }
    if (cmd === "web") {
      const server = await openDashboard({ ...deps, askTicket: (k, q, id?:number) => ask(deps, k, q,id) });
      console.log("Dashboard http://127.0.0.1:" + (server.address() as AddressInfo).port);
      const stop = () => {
        server.close();
        server.closeAllConnections();
      };
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
      await once(server, "close");await server.drainMessages();
      return;
    }
    if (cmd === "run") return await runDaemon(deps);
    if (cmd === "status") {
      console.table(
        store.jobs().map((j) => ({
          key: j.key,
          repo: j.repo,
          pr: j.pr,
          state: store.control(j.key).paused
            ? "operator-paused"
            : (j.terminal ?? j.op?.phase ?? (j.errors ? "retrying" : j.pr ? "review" : "watching")),
        })),
      );
      return;
    }
    if (cmd === "ask") {
      if (!words.length) throw Error("Supply a question");
      console.log(await ask(deps, key, words.join(" ")));
      return;
    }
    if (cmd === "history") {
      if (!store.job(key)) throw Error("Unknown ticket");
      console.log(JSON.stringify(store.events(key, 1000), null, 2));
      return;
    }
    await worker.validate();
    const [me] = await Promise.all([identity(tracker), gh.init()]);
    if (me.isErr()) throw me.error.cause;
    store.bindTracker(tracker, c);
    if (cmd === "doctor") {
      await memory.recall(Object.values(c.projects)[0].repo, "doctor connectivity check");
      for (const provider of new Set(
        Object.keys(c.projects).flatMap(key=>(Object.keys(roleSkills) as (keyof typeof roleSkills)[]).map(stage=>resolveRole(c,key,stage).provider)),
      ))
        await agentProvider(provider).check();
      await command("git", ["var", "GIT_AUTHOR_IDENT"]);
      for (const p of Object.values(c.projects)) {
        if (!(await worker.remote(p, p.base))) throw Error("Missing remote base " + p.base);
        await command(c.container, ["image", "inspect", p.image]);
        await gh.api(["repos/" + p.repo]);
      }
      console.log(
        JSON.stringify(
          {
            tracker: tracker.type,
            memory: memory.mode,
            account: me.value,
            github: gh.login,
            eligible: (await tracker.discover()).map((i) => i.key),
          },
          null,
          2,
        ),
      );
      return;
    }
    const lock = new DatabaseSync(join(c.stateDir, "daemon-lock.sqlite"));
    try {
      lock.exec("BEGIN EXCLUSIVE");
      await new Engine(
        c,
        { journal: store, tracker, pullRequests: gh, workspace: worker, memory },
        me.value,
      ).tick();
      if (store.jobs().some((j) => j.errors && !j.terminal)) process.exitCode = 1;
    } finally {
      lock.close();
    }
  } finally {
    await telemetry.shutdown();
    memory.close();
    store.close();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
