import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { configuration } from "../configuration/libsql-config.ts";
import { bootstrap, parse, projectKey, repo, spec, tenantId, trackerConfig } from "../configuration/schema.ts";

const wizardInput = z.strictObject({
  tenant: tenantId.default("default"),
  registryUrl: z.string().trim().min(6).default("file:./configuration.db"),
  stateDir: z.string().trim().min(1).default("./var"),
  container: z.enum(["docker", "podman"]).default("podman"),
  dashboardPort: z.coerce.number().int().min(1).max(65535).default(4781),
  tracker: z.enum(["jira", "linear", "github"]),
  trackerUrl: z.string().trim().optional(),
  githubHost: z.string().trim().min(1).max(253).default("github.com"),
  githubOrg: z.string().trim().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/).optional(),
  status: z.string().trim().min(1).max(100),
  projectKey,
  repo,
  issueRepo: repo.optional(),
  base: z.string().trim().min(1).max(200),
  image: z.string().trim().min(1).max(200),
  checkCommand: z.string().trim().min(1).max(500),
  planProvider: z.enum(["codex", "claude"]),
  implementProvider: z.enum(["codex", "claude"]),
  reviewProvider: z.enum(["codex", "claude"]),
  writeProvider: z.enum(["codex", "claude"]),
  askProvider: z.enum(["codex", "claude"]),
  maxParallelWorkstreams: z.coerce.number().int().min(1).max(32),
});

function tokenize(command: string): string[] {
  const args: string[] = [];
  let word = "", quote = "", escape = false, started = false;
  for (const char of command) {
    if (escape) { word += char; escape = false; started = true; continue; }
    if (char === "\\" && quote !== "'") { escape = true; started = true; continue; }
    if (quote) { if (char === quote) quote = ""; else word += char; started = true; continue; }
    if (char === "'" || char === '"') { quote = char; started = true; continue; }
    if (/\s/.test(char)) { if (started) args.push(word); word = ""; started = false; continue; }
    word += char; started = true;
  }
  if (escape || quote) throw Error("The check command has an unfinished quote or escape.");
  if (started) args.push(word);
  if (!args.length || !args[0]) throw Error("Enter a test command, for example: bun test");
  return args;
}

function definitions(input: z.infer<typeof wizardInput>) {
  const tracker = parse(
    trackerConfig,
    input.tracker === "jira" ? { type: "jira", url: input.trackerUrl } : { type: input.tracker },
    "issue tracker",
  );
  const providers = {
    plan: input.planProvider,
    implement: input.implementProvider,
    review: input.reviewProvider,
    write: input.writeProvider,
    ask: input.askProvider,
  };
  if (input.githubOrg && input.repo.split("/")[0].toLowerCase() !== input.githubOrg.toLowerCase())
    throw Error("The repository owner must match the GitHub organisation.");
  const tenant = parse(spec, {
    tracker,
    githubHost: input.githubHost,
    ...(input.githubOrg ? { githubOrg: input.githubOrg } : {}),
    status: input.status,
    agentProvider: input.implementProvider,
    stages: Object.fromEntries(Object.entries(providers).map(([stage, provider]) => [stage, { provider }])),
    maxParallelWorkstreams: input.maxParallelWorkstreams,
    projects: {
      [input.projectKey]: {
        repo: input.repo,
        ...(input.issueRepo ? { issueRepo: input.issueRepo } : {}),
        base: input.base,
        image: input.image,
        checks: [tokenize(input.checkCommand)],
        planAuthority: "standing",
        reviewers: [],
        watchCI: true,
      },
    },
  }, "first-run settings");
  const boot = parse(bootstrap, {
    tenant: input.tenant,
    registryUrl: input.registryUrl,
    stateDir: input.stateDir,
    container: input.container,
    dashboardPort: input.dashboardPort,
  }, "bootstrap configuration");
  return { boot, tenant };
}

async function exists(path: string) {
  try { await access(path); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

function setupEnv(tracker: string) {
  return [
    "# Private credentials loaded by Bun from this file. Keep permissions restricted.",
    ...(tracker === "jira" ? ["# Jira authentication is handled by TWG CLI or ACLI; no Jira API token is stored."] : []),
    ...(tracker === "linear" ? ["LINEAR_API_KEY="] : []),
    "# Optional when registryUrl points to a hosted Turso database.",
    "TURSO_AUTH_TOKEN=",
    "",
  ].join("\n");
}

function isUnconfigured(error: Error) {
  return /no configuration|no such table: tenants|Run config import with a tenant definition/i.test(error.message);
}

async function saveSetup(path: string, raw: unknown) {
  const input = wizardInput.parse(raw);
  const { boot, tenant } = definitions(input);
  const absolute = resolve(path), base = dirname(absolute), suffix = randomUUID();
  const configTemp = absolute + "." + suffix + ".tmp";
  const tenantTemp = join(base, ".ae-setup-" + suffix + ".json");
  const envPath = resolve(process.env.AE_ENV_FILE ?? ".env");
  const existed = await exists(absolute);
  if (existed) {
    try {
      await configuration(absolute);
      throw Error("This workspace is already configured. Use `config import TENANT.json` to change its settings.");
    } catch (error) {
      if (!isUnconfigured(error)) throw error;
    }
  }
  const previous = existed ? await readFile(absolute, "utf8") : null;
  await mkdir(base, { recursive: true });
  await writeFile(configTemp, JSON.stringify(boot, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  await writeFile(tenantTemp, JSON.stringify(tenant, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  try {
    await rename(configTemp, absolute);
    await configuration(absolute, { importFile: tenantTemp });
    if (!(await exists(envPath))) {
      try { await writeFile(envPath, setupEnv(input.tracker), { mode: 0o600, flag: "wx" }); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
    }
  } catch (error) {
    if (previous === null) await rm(absolute, { force: true });
    else {
      const restore = absolute + ".restore-" + suffix;
      await writeFile(restore, previous, { mode: 0o600, flag: "wx" });
      await rename(restore, absolute);
    }
    throw error;
  } finally {
    await rm(configTemp, { force: true });
    await rm(tenantTemp, { force: true });
  }
}

export async function runSetupWizard(configPath: string) {
  const absolute = resolve(configPath);
  if (await exists(absolute)) {
    try {
      await configuration(absolute);
      throw Error("This workspace is already configured. Use `config import TENANT.json` to change its settings.");
    } catch (error) {
      if (!isUnconfigured(error)) throw error;
    }
  }
  const page = await readFile(new URL("../../../web/setup.html", import.meta.url), "utf8");
  const bun = (globalThis as typeof globalThis & { Bun?: { serve(options: unknown): { hostname: string; port: number; stop(force?: boolean): void } } }).Bun;
  if (!bun) throw Error("The setup wizard requires Bun. Run it with `npm start` or `bun run setup`.");
  let complete!: () => void;
  const completed = new Promise<void>((resolve) => { complete = resolve; });
  let server: { hostname: string; port: number; stop(force?: boolean): void };
  server = bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request: Request) {
      const host = request.headers.get("host") ?? "";
      if (!["127.0.0.1", "localhost"].some((name) => host === `${name}:${server.port}`))
        return new Response("Local access only", { status: 403 });
      const url = new URL(request.url);
      if (request.method === "GET" && ["/", "/setup"].includes(url.pathname))
        return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'" } });
      if (request.method === "POST" && url.pathname === "/api/setup") {
        if (request.headers.get("origin") !== `http://${host}` || request.headers.get("content-type")?.split(";")[0] !== "application/json")
          return Response.json({ error: "Same-origin JSON is required." }, { status: 403 });
        const body = await request.arrayBuffer();
        if (body.byteLength > 16000) return Response.json({ error: "Setup form is too large." }, { status: 413 });
        let data: unknown;
        try { data = JSON.parse(new TextDecoder().decode(body)); }
        catch { return Response.json({ error: "The setup form contains invalid data." }, { status: 400 }); }
        try {
          await saveSetup(absolute, data);
          setTimeout(complete, 150);
          return Response.json({ ok: true });
        } catch (error) {
          return Response.json({ error: error.message }, { status: 400 });
        }
      }
      return new Response("Not found", { status: 404 });
    },
  });
  const url = `http://127.0.0.1:${server.port}/setup`;
  console.log("First-run setup: " + url);
  console.log("The page is local to this computer. Complete it in your browser.");
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  try { await (await import("../runtime/process.ts")).command(opener, process.platform === "win32" ? ["/c", "start", "", url] : [url], { timeout: 5000 }); }
  catch { /* The URL remains available for manual opening. */ }
  try { await completed; }
  finally { server.stop(true); }
  console.log("Setup saved. Add any required credentials to .env, authenticate the selected CLIs, then run `npm start` again.");
}
