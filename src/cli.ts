import { tracing } from "./adapters/telemetry/tracing.ts";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { controlWorkstream } from "./application/control.ts";
import { controlCommand } from "./adapters/operations/message-schema.ts";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { once } from "node:events";
import { z } from "zod";
import { configuration } from "./adapters/configuration/libsql-config.ts";
import type { Config } from "./adapters/configuration/schema.ts";
import { Github } from "./adapters/issues/github.adapter.ts";
import { createTracker, identity } from "./adapters/issues/issue-tracker.factory.ts";
import { Engine } from "./application/workstreams.ts";
import { Worker } from "./adapters/agents/git-workspace.ts";
import { Store } from "./adapters/journal/sqlite-journal.ts";
import { Liam } from "./adapters/memory/liam.ts";
import { LocalJournalMemory, ResilientMemory } from "./adapters/memory/resilient.ts";
import { ask } from "./application/ask.ts";
import { runDaemon } from "./adapters/operations/daemon.ts";
import { service } from "./adapters/operations/service.ts";
import { openDashboard } from "./adapters/operations/dashboard.ts";
import { runRunnerCommand } from "./adapters/github-actions/sidecar.ts";
import { runSetupWizard } from "./adapters/operations/setup-wizard.ts";
import { automataConfigDir, automataConfigPath } from "./adapters/configuration/paths.ts";
import { access, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { loadConfigurationEnvironment } from "./adapters/configuration/environment.ts";

function openBrowser(url: string) {
  const [bin, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(bin, args, { detached: true, stdio: "ignore" });
    child.once("error", (error: Error) =>
      console.warn("Could not open browser; visit " + url + " (" + error.message + ")"),
    );
    child.unref();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn("Could not open browser; visit " + url + " (" + message + ")");
  }
}

async function main() {
  const [cmd = "help", key, ...words] = process.argv.slice(2);
  process.umask(0o077);
  if (cmd === "help") {
    console.log(
      "Commands: setup, service install|start|stop|restart|status|uninstall, config import FILE, containers [inspect|logs|stop ID], runner serve|dispatch OWNER/REPO REF TASK, run, dev, once, web, status, doctor, history TICKET, ask TICKET QUESTION, start|pause|resume|stop|retry TICKET, context|request TICKET TEXT",
    );
    return;
  }
  z.enum([
    "service",
    "setup",
    "config",
    "run",
    "dev",
    "once",
    "web",
    "status",
    "doctor",
    "history",
    "ask",
    "pause",
    "resume",
    "start",
    "stop",
    "context",
    "request",
    "retry",
    "runner",
    "containers",
  ]).parse(cmd);
  const path = process.env.AE_CONFIG ?? automataConfigPath();
  if (process.env.AE_CONFIG === undefined && ["setup", "run", "dev"].includes(cmd))
    await mkdir(automataConfigDir(), { recursive: true, mode: 0o700 });
  await loadConfigurationEnvironment(path);
  const configExists = async () => {
    try {
      await access(path);
      return true;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
      throw error;
    }
  };
  if (cmd === "setup") return runSetupWizard(path);
  if ((cmd === "run" || cmd === "dev") && !(await configExists())) return runSetupWizard(path);
  if (cmd !== "runner" && !(await configExists()))
    throw Error(
      "No config.json was found. Run `npm start` or `npm run setup` to open the first-run setup wizard.",
    );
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
      readCache: [
        "web",
        "status",
        "history",
        "start",
        "pause",
        "resume",
        "stop",
        "retry",
        "context",
        "request",
      ].includes(cmd),
    });
  } catch (error) {
    if (
      cmd === "run" &&
      /no configuration|no such table: tenants|Run config import with a tenant definition/i.test(
        error instanceof Error ? error.message : String(error),
      )
    )
      return runSetupWizard(path);
    throw error;
  }
  await mkdir(c.stateDir, { recursive: true, mode: 0o700 });
  if (cmd === "containers") {
    const { command } = await import("./adapters/runtime/process.ts");
    if (["stop", "inspect", "logs"].includes(key)) {
      if (words.length !== 1) throw Error("Use containers stop CONTAINER_ID");
      const owner = await command(
        c.container,
        ["inspect", "--format", '{{index .Config.Labels "ae-automata"}}', words[0]],
        { timeout: 15000 },
      );
      if (owner.out !== "true") throw Error("That container is not managed by this harness.");
      const args =
        key === "stop"
          ? ["stop", words[0]]
          : key === "logs"
            ? ["logs", "--tail", "200", words[0]]
            : [
                "inspect",
                "--format",
                "{{.Id}} {{.State.Status}} {{.Config.Image}} {{json .Config.Labels}}",
                words[0],
              ];
      const result = await command(c.container, args, { timeout: 30000 });
      console.log(result.out);
    } else {
      if (key !== undefined || words.length)
        throw Error(
          "Use containers, containers inspect ID, containers logs ID, or containers stop ID",
        );
      const result = await command(
        c.container,
        ["ps", "--all", "--filter", "label=ae-automata=true"],
        { timeout: 30000 },
      );
      console.log(result.out);
    }
    return;
  }
  const store = new Store(c.stateDir),
    memory = new ResilientMemory(new Liam(c), new LocalJournalMemory(store));
  const telemetry = tracing();
  const worker = new Worker(c, store, telemetry, () => configuration(path)),
    gh = new Github(c.githubHost),
    tracker = createTracker(c, gh),
    deps = { store, c, memory, worker, gh, tracker, configPath: path };
  try {
    if (["start", "pause", "resume", "stop", "retry", "context", "request"].includes(cmd)) {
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
      const server = await openDashboard({
        ...deps,
        askTicket: (k, q, id?: number) => ask(deps, k, q, id),
      });
      const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
      console.log("Dashboard " + url);
      if (process.stdout.isTTY) openBrowser(url);
      const stop = () => {
        server.close();
        server.closeAllConnections();
      };
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
      await once(server, "close");
      await server.drainMessages();
      return;
    }
    if (cmd === "run" || cmd === "dev") {
      let dashboard;
      let vite;
      if (key !== "--worker-only") {
        dashboard = await openDashboard({
          ...deps,
          askTicket: (k, q, id?: number) => ask(deps, k, q, id),
        });
        const url = "http://127.0.0.1:" + (dashboard.address() as AddressInfo).port;
        if (cmd === "dev") {
          const frontendUrl = "http://127.0.0.1:5173";
          console.log("Development dashboard " + frontendUrl);
          console.log("Dashboard API " + url);
          console.log("Starting Vite with live frontend logs. Press Ctrl+C to stop.");
          vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js"], {
            env: { ...process.env, AE_DASHBOARD_PORT: String(c.dashboardPort) },
            stdio: "inherit",
          });
          vite.once("error", (error) => {
            console.error("Could not start Vite: " + error.message);
            process.kill(process.pid, "SIGTERM");
          });
          vite.once("exit", (code) => {
            if (code !== null) process.exitCode = code;
            process.kill(process.pid, "SIGTERM");
          });
          if (process.stdout.isTTY) openBrowser(frontendUrl);
        } else {
          console.log("Dashboard " + url);
          if (telemetry.endpoint)
            console.log(
              "OpenTelemetry traces " +
                telemetry.endpoint +
                "; sampler " +
                telemetry.sampler +
                (telemetry.samplerArg ? " (" + telemetry.samplerArg + ")" : ""),
            );
          else
            console.log(
              "OpenTelemetry trace export is disabled; set OTEL_EXPORTER_OTLP_TRACES_ENDPOINT in .env to enable it.",
            );
          openBrowser(url);
        }
      }
      try {
        return await runDaemon(deps);
      } finally {
        if (vite && !vite.killed) vite.kill("SIGTERM");
        if (dashboard) {
          dashboard.close();
          dashboard.closeAllConnections();
          await dashboard.drainMessages();
        }
      }
    }
    if (cmd === "status") {
      console.table(
        store.jobs().map((j) => ({
          key: j.key,
          repo: j.repo,
          pr: j.pr,
          state: store.control(j.key).stopped
            ? "stopped"
            : store.control(j.key).paused
              ? "operator-paused"
              : j.blocked
                ? "blocked"
                : (j.terminal ??
                  j.op?.phase ??
                  (j.errors ? "retrying" : j.pr ? "review" : "watching")),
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
    if (cmd === "doctor" || cmd === "once") await worker.preflight();
    else await worker.validate();
    const [me] = await Promise.all([identity(tracker), gh.init()]);
    if (me.isErr()) throw me.error.cause;
    store.bindTracker(tracker, c, me.value);
    if (cmd === "doctor") {
      await memory.recall(Object.values(c.projects)[0].repo, "doctor connectivity check");
      for (const p of Object.values(c.projects)) {
        await gh.api("repos/" + p.repo);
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
