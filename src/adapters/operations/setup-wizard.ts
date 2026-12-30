import { constants } from "node:fs";
import { access, chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { delimiter, dirname, resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  automataConfigDir,
  automataConfigPath,
  codexHomeDir,
} from "#/src/adapters/configuration/paths.ts";
import { configuration } from "#/src/adapters/configuration/libsql-config.ts";
import {
  bootstrap,
  parse,
  projectKey,
  repo,
  spec,
  tenantId,
  toolOutput,
  trackerConfig,
} from "#/src/adapters/configuration/schema.ts";
import type { Stages } from "#/src/application/ports/workflow.ts";
import { command, interactiveCommand } from "#/src/adapters/runtime/process.ts";

function errorCode(value: unknown): string | undefined {
  return value instanceof Error && "code" in value && typeof value.code === "string"
    ? value.code
    : undefined;
}

async function createClaudeSubscriptionToken(configPath: string): Promise<void> {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  const result = await command("claude", ["setup-token"], {
    env,
    timeout: 10 * 60 * 1000,
    max: 64 * 1024,
    sensitive: true,
  });
  const output = result.out + "\n" + result.err;
  const tokens = output.match(/\bsk-ant-oat\d{2}-[A-Za-z0-9_-]{16,}\b/g) ?? [];
  const token = tokens.at(-1);
  if (!token)
    throw Error(
      "Claude Code finished without returning a recognizable OAuth token. No credential was saved.",
    );

  await writePrivateEnvironment(configPath, { CLAUDE_CODE_OAUTH_TOKEN: token });
  process.env.CLAUDE_CODE_OAUTH_TOKEN = token;
  process.env.CLAUDE_AUTH_METHOD = "subscription";
}

const codexAuth = z
  .object({
    auth_mode: z.literal("chatgpt"),
    tokens: z.object({ refresh_token: z.string().min(1) }).passthrough(),
  })
  .passthrough();

async function connectCodexSubscription(configPath: string): Promise<void> {
  const home = codexHomeDir();
  await mkdir(home, { recursive: true, mode: 0o700 });
  await chmod(home, 0o700);
  const configFile = join(home, "config.toml");
  if (!(await exists(configFile)))
    await writeFile(configFile, 'cli_auth_credentials_store = "file"\n', {
      mode: 0o600,
      flag: "wx",
    });

  const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: home };
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;
  delete env.CODEX_ACCESS_TOKEN;
  await interactiveCommand("codex", ["login"], { env });

  const authPath = join(home, "auth.json");
  const auth = codexAuth.parse(JSON.parse(await readFile(authPath, "utf8")));
  if (!auth.tokens.refresh_token)
    throw Error("Codex sign-in did not return a refresh token. No credentials were saved.");
  await chmod(authPath, 0o600);
  await writePrivateEnvironment(configPath, { CODEX_AUTH_METHOD: "subscription" });
  process.env.CODEX_AUTH_METHOD = "subscription";
}

async function writePrivateEnvironment(configPath: string, values: Record<string, string>) {
  const envPath = resolve(process.env.AE_ENV_FILE ?? join(dirname(resolve(configPath)), ".env"));
  await mkdir(dirname(envPath), { recursive: true, mode: 0o700 });
  const current = (await exists(envPath)) ? await readFile(envPath, "utf8") : "";
  const lines = current.split(/\r?\n/);
  let updatedLines = lines;
  for (const [name, value] of Object.entries(values)) {
    const assignment = new RegExp("^\\s*(?:export\\s+)?" + name + "\\s*=");
    let replaced = false;
    updatedLines = updatedLines.flatMap((line) => {
      if (!assignment.test(line)) return [line];
      if (replaced) return [];
      replaced = true;
      return [name + "=" + JSON.stringify(value)];
    });
    if (!replaced) {
      const prefix = updatedLines.join("\n").trimEnd();
      updatedLines = [...(prefix ? [prefix] : []), name + "=" + JSON.stringify(value)];
    }
  }
  const tempPath = envPath + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tempPath, updatedLines.join("\n").replace(/\n*$/, "\n"), {
      mode: 0o600,
      flag: "wx",
    });
    await rename(tempPath, envPath);
  } finally {
    await rm(tempPath, { force: true });
  }
}

const wizardInput = z.strictObject({
  tenant: tenantId.default("default"),
  registryUrl: z
    .string()
    .trim()
    .min(6)
    .default("file:" + join(automataConfigDir(), "configuration.db")),
  stateDir: z.string().trim().min(1).default(automataConfigDir()),
  liamBinary: z.string().trim().min(1).optional(),
  container: z.enum(["docker", "podman"]).default("podman"),
  agentExecution: z.enum(["container", "host"]).default("container"),
  agentImage: z.string().trim().min(1).default("ghcr.io/amplifiedengineer/ae-automata-agent:1"),
  agentImageSource: z.enum(["build", "pull"]).default("pull"),
  agentContainerMemory: z
    .string()
    .regex(/^\d+[mMgG]$/)
    .default("4g"),
  agentContainerCpus: z.coerce.number().positive().max(16).default(2),
  dashboardPort: z.coerce.number().int().min(1).max(65535).default(4781),
  tracker: z.enum(["jira", "linear", "github"]),
  trackerUrl: z.string().trim().optional(),
  githubHost: z.string().trim().min(1).max(253).default("github.com"),
  githubOrg: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/)
    .optional(),
  status: z.string().trim().min(1).max(100),
  jiraWorking: z.string().trim().max(100).optional(),
  jiraInput: z.string().trim().max(100).optional(),
  jiraReview: z.string().trim().max(100).optional(),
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
  codexAuthMethod: z.enum(["subscription", "api-key"]).optional(),
  claudeAuthMethod: z.enum(["subscription", "api-key"]).optional(),
  codexApiKey: z
    .string()
    .trim()
    .max(1000)
    .regex(/^[^\r\n]*$/)
    .optional(),
  claudeApiKey: z
    .string()
    .trim()
    .max(1000)
    .regex(/^[^\r\n]*$/)
    .optional(),
  maxParallelWorkstreams: z.coerce.number().int().min(1).max(32).optional(),
  maxConcurrentChecks: z.coerce.number().int().min(1).max(32).default(1),
  toolOutput: toolOutput.default("short"),
  workStartedGate: z.enum(["manual", "automatic"]).default("manual"),
  needsInputGate: z.enum(["manual", "automatic"]).default("manual"),
  readyForReviewGate: z.enum(["manual", "automatic"]).default("manual"),
});

function tokenize(command: string): string[] {
  const args: string[] = [];
  let word = "",
    quote = "",
    escape = false,
    started = false;
  for (const char of command) {
    if (escape) {
      word += char;
      escape = false;
      started = true;
      continue;
    }
    if (char === "\\" && quote !== "'") {
      escape = true;
      started = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
      else word += char;
      started = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) args.push(word);
      word = "";
      started = false;
      continue;
    }
    word += char;
    started = true;
  }
  if (escape || quote) throw Error("The check command has an unfinished quote or escape.");
  if (started) args.push(word);
  if (!args.length || !args[0]) throw Error("Enter a test command, for example: npm test");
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
  const jiraWorkflow =
    input.tracker === "jira"
      ? {
          trigger: input.status,
          working: input.jiraWorking || "In Progress",
          input: input.jiraInput || "Blocked",
          review: input.jiraReview || "Peer Review",
        }
      : undefined;
  const tenant = parse(
    spec,
    {
      tracker,
      githubHost: input.githubHost,
      ...(input.githubOrg ? { githubOrg: input.githubOrg } : {}),
      status: input.status,
      agentProvider: input.implementProvider,
      stages: Object.fromEntries(
        Object.entries(providers).map(([stage, provider]) => [stage, { provider }]),
      ),
      maxParallelWorkstreams: input.maxParallelWorkstreams ?? 1,
      maxConcurrentChecks: input.maxConcurrentChecks,
      toolOutput: input.toolOutput,
      trackerUpdateGates: {
        workStarted: input.workStartedGate,
        needsInput: input.needsInputGate,
        readyForReview: input.readyForReviewGate,
      },
      projects: {
        [input.projectKey]: {
          repo: input.repo,
          ...(jiraWorkflow ? { jiraWorkflow } : {}),
          ...(input.issueRepo ? { issueRepo: input.issueRepo } : {}),
          base: input.base,
          image: input.image,
          checks: [tokenize(input.checkCommand)],
          planAuthority: "exact",
          reviewers: [],
          watchCI: true,
        },
      },
    },
    "first-run settings",
  );
  const boot = parse(
    bootstrap,
    {
      tenant: input.tenant,
      registryUrl: input.registryUrl,
      stateDir: input.stateDir,
      ...(input.liamBinary ? { liamBinary: input.liamBinary } : {}),
      container: input.container,
      agentExecution: input.agentExecution,
      agentImage: input.agentImage,
      agentImageSource: input.agentImageSource,
      agentContainerMemory: input.agentContainerMemory,
      agentContainerCpus: input.agentContainerCpus,
      dashboardPort: input.dashboardPort,
    },
    "bootstrap configuration",
  );
  return { boot, tenant };
}

async function exists(path: string) {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

export function recommendSetup(tools: Record<string, string | null>) {
  return {
    recommendedTracker: tools.twg || tools.acli ? "jira" : tools.gh ? "github" : "jira",
    recommendedContainer: tools.podman ? "podman" : tools.docker ? "docker" : "podman",
    recommendedProvider:
      tools.codex && !tools.claude ? "codex" : tools.claude && !tools.codex ? "claude" : null,
  };
}

async function findExecutable(name: string) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const path = join(dir || ".", name);
    try {
      await access(path, constants.X_OK);
      if ((await stat(path)).isFile()) return path;
    } catch {
      /* Try the next PATH entry. */
    }
  }
  return null;
}

async function detectLocalTools(host = "github.com") {
  const [twg, acli, liamd, gh, codex, claude, podman, docker] = await Promise.all(
    ["twg", "acli", "liamd", "gh", "codex", "claude", "podman", "docker"].map(findExecutable),
  );
  let githubAuthenticated = false;
  if (gh) {
    try {
      const { command } = await import("#/src/adapters/runtime/process.ts");
      const result = await command(gh, ["auth", "status", "--hostname", host], {
        timeout: 3000,
        allow: [0, 1],
      });
      githubAuthenticated = result.code === 0;
    } catch {
      /* Authentication can be completed after setup. */
    }
  }
  return {
    tools: { twg, acli, liamd, gh, codex, claude, podman, docker },
    githubAuthenticated,
    ...recommendSetup({ twg, acli, gh, codex, claude, podman, docker }),
  };
}

function setupEnv(tracker: string) {
  return [
    "# Private credentials loaded by the CLI from this file. Keep permissions restricted.",
    ...(tracker === "jira"
      ? ["# Jira authentication is handled by TWG CLI or ACLI; no Jira API token is stored."]
      : []),
    ...(tracker === "linear" ? ["LINEAR_API_KEY="] : []),
    "# Choose CODEX_AUTH_METHOD=subscription to use the private Codex OAuth cache, or api-key for OPENAI_API_KEY.",
    "# Choose CLAUDE_AUTH_METHOD=subscription for CLAUDE_CODE_OAUTH_TOKEN, or api-key for ANTHROPIC_API_KEY.",
    "CODEX_AUTH_METHOD=api-key",
    "CLAUDE_AUTH_METHOD=api-key",
    "OPENAI_API_KEY=",
    "CLAUDE_CODE_OAUTH_TOKEN=",
    "ANTHROPIC_API_KEY=",
    "# Optional when registryUrl points to a hosted Turso database.",
    "TURSO_AUTH_TOKEN=",
    "",
    "# Optional OTLP/HTTP trace collector; set the base URL or the traces endpoint.",
    "OTEL_SERVICE_NAME=ae-automata",
    "OTEL_EXPORTER_OTLP_ENDPOINT=",
    "OTEL_TRACES_SAMPLER=always_on",
    "",
  ].join("\n");
}

function stateDirForTracker(path: string, previousTracker: string, nextTracker: string) {
  const trimmed = path.replace(/[\\/]+$/, "");
  const last = trimmed.split(/[\\/]/).at(-1);
  if (last === previousTracker) return trimmed.slice(0, -last.length) + nextTracker;
  return join(trimmed, nextTracker);
}

type SetupDefaults = {
  tenant?: string;
  stateDir?: string;
  tracker?: "jira" | "linear" | "github";
  tenantConfig?: z.infer<typeof spec>;
  projects?: z.infer<typeof spec>["projects"];
  [key: string]: unknown;
};

async function previousSetup(path: string): Promise<SetupDefaults> {
  if (!(await exists(path))) return {};
  try {
    const raw = JSON.parse(await readFile(path, "utf8"));
    const boot = parse(bootstrap, raw, "bootstrap");
    const config = await configuration(path, { readCache: true });
    const [projectKey, project] = Object.entries(config.projects)[0] ?? [];
    const provider = (stage: keyof Stages) =>
      project?.stages?.[stage]?.provider ??
      config.stages?.[stage]?.provider ??
      project?.agentProvider ??
      config.agentProvider;
    const check = project?.checks?.[0] ?? ["npm", "test"];
    return {
      tenant: boot.tenant,
      registryUrl: boot.registryUrl,
      stateDir: config.stateDir,
      ...(boot.liamBinary ? { liamBinary: boot.liamBinary } : {}),
      container: boot.container,
      agentExecution: boot.agentExecution,
      agentImage: boot.agentImage,
      agentImageSource: boot.agentImageSource,
      agentContainerMemory: boot.agentContainerMemory,
      agentContainerCpus: boot.agentContainerCpus,
      dashboardPort: boot.dashboardPort,
      tracker: config.tracker.type,
      ...(config.tracker.type === "jira" ? { trackerUrl: config.tracker.url } : {}),
      githubHost: config.githubHost,
      ...(config.githubOrg ? { githubOrg: config.githubOrg } : {}),
      status: project?.jiraWorkflow?.trigger ?? config.status,
      jiraWorking: project?.jiraWorkflow?.working,
      jiraInput: project?.jiraWorkflow?.input,
      jiraReview: project?.jiraWorkflow?.review,
      ...(projectKey ? { projectKey } : {}),
      ...(project
        ? {
            repo: project.repo,
            ...(project.issueRepo ? { issueRepo: project.issueRepo } : {}),
            base: project.base,
            image: project.image,
            checkCommand: check.join(" "),
          }
        : {}),
      planProvider: provider("plan"),
      implementProvider: provider("implement"),
      reviewProvider: provider("review"),
      writeProvider: provider("write"),
      askProvider: provider("ask"),
      maxParallelWorkstreams: config.maxParallelWorkstreams,
      maxConcurrentChecks: config.maxConcurrentChecks,
      toolOutput: config.toolOutput,
      workStartedGate: config.trackerUpdateGates.workStarted,
      needsInputGate: config.trackerUpdateGates.needsInput,
      readyForReviewGate: config.trackerUpdateGates.readyForReview,
      tenantConfig: {
        tracker: config.tracker,
        githubHost: config.githubHost,
        ...(config.githubOrg ? { githubOrg: config.githubOrg } : {}),
        stages: config.stages,
        agentProvider: config.agentProvider,
        status: config.status,
        ...(config.operatorGithubLogin ? { operatorGithubLogin: config.operatorGithubLogin } : {}),
        maxParallelWorkstreams: config.maxParallelWorkstreams,
        maxConcurrentChecks: config.maxConcurrentChecks,
        intervalSeconds: config.intervalSeconds,
        repairAttempts: config.repairAttempts,
        repeatedFailureLimit: config.repeatedFailureLimit,
        toolOutput: config.toolOutput,
        trackerUpdateGates: config.trackerUpdateGates,
        projects: config.projects,
      },
      projects: config.projects,
    };
  } catch {
    return {};
  }
}

async function saveSetup(path: string, raw: unknown) {
  let input = wizardInput.parse(raw);
  const savedMethods = await savedAuthMethods();
  const codexAuthMethod = input.codexAuthMethod ?? savedMethods.codexAuthMethod;
  const claudeAuthMethod = input.claudeAuthMethod ?? savedMethods.claudeAuthMethod;
  const absolute = resolve(path),
    base = dirname(absolute),
    suffix = randomUUID();
  const existed = await exists(absolute);
  const previous = existed ? await readFile(absolute, "utf8") : null;
  const oldSetup = await previousSetup(absolute);
  if (
    oldSetup.tenant === input.tenant &&
    oldSetup.tracker &&
    oldSetup.tracker !== input.tracker &&
    input.stateDir === oldSetup.stateDir
  )
    input = {
      ...input,
      stateDir: stateDirForTracker(input.stateDir, oldSetup.tracker, input.tracker),
    };
  const { boot, tenant: freshTenant } = definitions(input);
  const sameTenant = oldSetup.tenant === input.tenant;
  const tenant =
    sameTenant && oldSetup.tenantConfig
      ? parse(
          spec,
          {
            ...oldSetup.tenantConfig,
            ...freshTenant,
            projects: { ...oldSetup.tenantConfig.projects, ...freshTenant.projects },
          },
          "updated tenant settings",
        )
      : freshTenant;
  const configTemp = absolute + "." + suffix + ".tmp";
  const tenantTemp = join(base, ".ae-setup-" + suffix + ".json");
  const envPath = resolve(process.env.AE_ENV_FILE ?? join(base, ".env"));
  await mkdir(base, { recursive: true });
  await writeFile(configTemp, JSON.stringify(boot, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  await writeFile(tenantTemp, JSON.stringify(tenant, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  let envCreated = false;
  try {
    if (!(await exists(envPath))) {
      try {
        await writeFile(envPath, setupEnv(input.tracker), { mode: 0o600, flag: "wx" });
        envCreated = true;
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
      }
    }
    await rename(configTemp, absolute);
    await configuration(absolute, { importFile: tenantTemp });
    await writePrivateEnvironment(absolute, {
      CODEX_AUTH_METHOD: codexAuthMethod,
      CLAUDE_AUTH_METHOD: claudeAuthMethod,
      ...(codexAuthMethod === "api-key" && input.codexApiKey
        ? { OPENAI_API_KEY: input.codexApiKey }
        : {}),
      ...(claudeAuthMethod === "api-key" && input.claudeApiKey
        ? { ANTHROPIC_API_KEY: input.claudeApiKey }
        : {}),
    });
    return existed;
  } catch (error) {
    if (previous === null) await rm(absolute, { force: true });
    else {
      const restore = absolute + ".restore-" + suffix;
      await writeFile(restore, previous, { mode: 0o600, flag: "wx" });
      await rename(restore, absolute);
    }
    if (envCreated) await rm(envPath, { force: true });
    throw error;
  } finally {
    await rm(configTemp, { force: true });
    await rm(tenantTemp, { force: true });
  }
}

const setupFields = [
  "tenant",
  "registryUrl",
  "stateDir",
  "liamBinary",
  "container",
  "agentExecution",
  "agentImage",
  "agentImageSource",
  "agentContainerMemory",
  "agentContainerCpus",
  "dashboardPort",
  "tracker",
  "trackerUrl",
  "githubHost",
  "githubOrg",
  "status",
  "jiraWorking",
  "jiraInput",
  "jiraReview",
  "projectKey",
  "repo",
  "issueRepo",
  "base",
  "image",
  "checkCommand",
  "planProvider",
  "implementProvider",
  "reviewProvider",
  "writeProvider",
  "askProvider",
  "codexAuthMethod",
  "claudeAuthMethod",
  "maxParallelWorkstreams",
  "maxConcurrentChecks",
  "toolOutput",
  "workStartedGate",
  "needsInputGate",
  "readyForReviewGate",
] as const;

export async function readSetupConfiguration(path: string) {
  const saved = await previousSetup(resolve(path));
  return Object.fromEntries([
    ...setupFields.flatMap((field) =>
      saved[field] === undefined ? [] : [[field, saved[field]] as const],
    ),
    ...Object.entries(await savedAuthMethods()),
  ]);
}

async function hasCodexSubscriptionAuth() {
  try {
    const auth = codexAuth.parse(
      JSON.parse(await readFile(join(codexHomeDir(), "auth.json"), "utf8")),
    );
    return !!auth.tokens.refresh_token;
  } catch {
    return false;
  }
}

async function savedAuthMethods() {
  const hasCodexSubscription = await hasCodexSubscriptionAuth();
  return {
    codexAuthMethod:
      process.env.CODEX_AUTH_METHOD === "subscription" ||
      (!process.env.CODEX_AUTH_METHOD && hasCodexSubscription && !process.env.OPENAI_API_KEY)
        ? "subscription"
        : "api-key",
    claudeAuthMethod:
      process.env.CLAUDE_AUTH_METHOD === "subscription" ||
      (!process.env.CLAUDE_AUTH_METHOD && !!process.env.CLAUDE_CODE_OAUTH_TOKEN)
        ? "subscription"
        : "api-key",
  };
}

export function updateSetupConfiguration(path: string, input: unknown) {
  return saveSetup(resolve(path), input);
}

const maxSetupBytes = 16000;

/** Runs a Fetch API handler behind a Node HTTP request. */
async function respond(
  req: IncomingMessage,
  res: ServerResponse,
  handle: (request: Request) => Promise<Response>,
) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= maxSetupBytes) chunks.push(chunk);
  }
  if (size > maxSetupBytes) {
    res.writeHead(413, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Setup form is too large." }));
    return;
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers))
    if (value !== undefined) headers.set(name, String(value));
  const response = await handle(
    new Request(new URL(req.url ?? "/", "http://127.0.0.1"), {
      method: req.method,
      headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    }),
  );
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

export async function runSetupWizard(configPath: string) {
  const absolute = resolve(
    configPath === "config.json" && process.env.AE_CONFIG === undefined
      ? automataConfigPath()
      : configPath,
  );
  const page = await readFile(new URL("../../../web/setup.html", import.meta.url), "utf8");
  let complete!: () => void;
  const completed = new Promise<void>((resolve) => {
    complete = resolve;
  });
  let port = 0;
  let claudeAuthInProgress = false;
  let codexAuthInProgress = false;
  const handle = async (request: Request): Promise<Response> => {
    const host = request.headers.get("host") ?? "";
    if (!["127.0.0.1", "localhost"].some((name) => host === `${name}:${port}`))
      return new Response("Local access only", { status: 403 });
    const url = new URL(request.url);
    if (request.method === "GET" && ["/", "/setup"].includes(url.pathname))
      return new Response(page, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
        },
      });
    if (request.method === "GET" && url.pathname === "/api/setup") {
      const authMethods = await savedAuthMethods();
      const auth = {
        codexSubscription: await hasCodexSubscriptionAuth(),
        codexApiKey: !!process.env.OPENAI_API_KEY,
        claudeSubscription: !!process.env.CLAUDE_CODE_OAUTH_TOKEN,
        claudeApiKey: !!process.env.ANTHROPIC_API_KEY,
      };
      const saved: SetupDefaults = {
        registryUrl: "file:" + join(automataConfigDir(), "configuration.db"),
        stateDir: automataConfigDir(),
        ...authMethods,
        ...(await previousSetup(absolute)),
      };
      const detected = await detectLocalTools(String(saved.githubHost ?? "github.com"));
      return Response.json({ saved, detected, auth }, { headers: { "cache-control": "no-store" } });
    }
    if (request.method === "POST" && url.pathname === "/api/setup/claude-auth") {
      if (
        request.headers.get("origin") !== `http://${host}` ||
        request.headers.get("content-type")?.split(";")[0] !== "application/json"
      )
        return Response.json({ error: "Same-origin JSON is required." }, { status: 403 });
      if (claudeAuthInProgress)
        return Response.json(
          { error: "Claude subscription setup is already running." },
          { status: 409 },
        );
      claudeAuthInProgress = true;
      try {
        await createClaudeSubscriptionToken(absolute);
        return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
      } catch {
        return Response.json(
          {
            error:
              "Claude subscription setup did not finish. Make sure Claude Code is installed, then approve the sign-in in the browser and try again.",
          },
          { status: 400, headers: { "cache-control": "no-store" } },
        );
      } finally {
        claudeAuthInProgress = false;
      }
    }
    if (request.method === "POST" && url.pathname === "/api/setup/codex-auth") {
      if (
        request.headers.get("origin") !== `http://${host}` ||
        request.headers.get("content-type")?.split(";")[0] !== "application/json"
      )
        return Response.json({ error: "Same-origin JSON is required." }, { status: 403 });
      if (codexAuthInProgress)
        return Response.json(
          { error: "Codex subscription setup is already running." },
          { status: 409 },
        );
      codexAuthInProgress = true;
      try {
        await connectCodexSubscription(absolute);
        return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
      } catch {
        return Response.json(
          {
            error:
              "Codex sign-in did not finish. Make sure the Codex CLI is installed, then complete its browser sign-in and try again.",
          },
          { status: 400, headers: { "cache-control": "no-store" } },
        );
      } finally {
        codexAuthInProgress = false;
      }
    }
    if (request.method === "POST" && url.pathname === "/api/setup") {
      if (
        request.headers.get("origin") !== `http://${host}` ||
        request.headers.get("content-type")?.split(";")[0] !== "application/json"
      )
        return Response.json({ error: "Same-origin JSON is required." }, { status: 403 });
      let data: unknown;
      try {
        data = await request.json();
      } catch {
        return Response.json({ error: "The setup form contains invalid data." }, { status: 400 });
      }
      try {
        const updated = await saveSetup(absolute, data);
        setTimeout(complete, 150);
        return Response.json({ ok: true, updated });
      } catch (error) {
        return Response.json(
          { error: error instanceof Error ? error.message : "Setup configuration is invalid." },
          { status: 400 },
        );
      }
    }
    return new Response("Not found", { status: 404 });
  };
  const server = createServer((req, res) => {
    respond(req, res, handle).catch((error: unknown) => {
      console.error("Setup request failed:", error instanceof Error ? error.message : error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  port = z.object({ port: z.number() }).parse(server.address()).port;
  const url = `http://127.0.0.1:${port}/setup`;
  console.log("First-run setup: " + url);
  console.log("The page is local to this computer. Complete it in your browser.");
  const opener =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  try {
    await (
      await import("#/src/adapters/runtime/process.ts")
    ).command(opener, process.platform === "win32" ? ["/c", "start", "", url] : [url], {
      timeout: 5000,
    });
  } catch {
    /* The URL remains available for manual opening. */
  }
  try {
    await completed;
  } finally {
    server.closeAllConnections();
    server.close();
  }
  console.log("Setup saved. Add any required credentials to .env, then run `npm start` again.");
}
