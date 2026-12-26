import type { CodingProvider } from "#/src/application/ports/workflow.ts";
import type { ProviderName } from "#/src/domain/model.ts";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { match } from "ts-pattern";
import {
  claudeAuthMethod,
  codexAuthMethod,
  command,
  interactiveCommand,
  workerEnv,
} from "#/src/adapters/runtime/process.ts";
import { codexHomeDir } from "#/src/adapters/configuration/paths.ts";
import { withCodexSubscriptionSession } from "#/src/adapters/runtime/codex-auth-lock.ts";

const envelope = z.object({
  type: z.literal("result"),
  subtype: z.literal("success"),
  is_error: z.literal(false).optional(),
  structured_output: z.record(z.string(), z.unknown()),
});
// Stops a hung CLI from holding a workstream slot forever.
export const agentTimeoutMs = 20 * 60 * 1000;
const claudeLoginPrompted = new Set<string>();
type CodingInvocation = Parameters<CodingProvider["invoke"]>[0];

function codexStartupError(error: unknown): never {
  if (
    error instanceof Error &&
    /bwrap: (?:loopback|.*namespace)|fs sandbox helper failed/.test(error.message)
  ) {
    throw Error(
      "Codex sandbox could not start on this host. Run the Codex stage on a host that supports its Linux sandbox, or select another configured provider for this stage.",
      { cause: error },
    );
  }
  if (
    error instanceof Error &&
    /failed to initialize in-process app-server client: Read-only file system/.test(error.message)
  ) {
    throw Error(
      "Codex cannot write its session state. Configure a writable Codex home for the daemon account.",
      { cause: error },
    );
  }
  throw error;
}

export class CodexCli implements CodingProvider {
  run: typeof command;
  constructor(run = command) {
    this.run = run;
  }
  async check() {
    const { out } = await this.run("codex", ["exec", "--help"]);
    for (const arg of ["--ephemeral", "--output-schema", "--ignore-user-config"])
      if (!out.includes(arg)) throw Error("Codex CLI lacks " + arg);
    if (process.platform === "linux") {
      await this.run("codex", ["sandbox", "linux", "/bin/true"], {
        env: workerEnv("codex"),
        timeout: 15000,
      }).catch(codexStartupError);
    }
  }
  async invoke({
    stage,
    cwd,
    tmp,
    schema,
    prompt,
    systemPrompt = "",
    images = [],
  }: CodingInvocation): Promise<unknown> {
    const schemaFile = join(tmp, "schema.json"),
      result = join(tmp, "result.json");
    await writeFile(schemaFile, JSON.stringify(schema));
    await withCodexSubscriptionSession(() =>
      this.run(
        "codex",
        [
          "-a",
          "never",
          "--search",
          "exec",
          "--ignore-user-config",
          ...(systemPrompt ? ["-c", "developer_instructions=" + JSON.stringify(systemPrompt)] : []),
          "--ephemeral",
          "--skip-git-repo-check",
          "-s",
          stage === "implement" ? "workspace-write" : "read-only",
          "-C",
          cwd,
          ...images.flatMap((path) => ["--image", path]),
          "--output-schema",
          schemaFile,
          "-o",
          result,
          "-",
        ],
        { cwd, input: prompt, env: workerEnv("codex"), timeout: agentTimeoutMs },
      ),
    ).catch(codexStartupError);
    return JSON.parse(await readFile(result, "utf8"));
  }
}
export class ClaudeCodeCli implements CodingProvider {
  run: typeof command;
  constructor(run = command) {
    this.run = run;
  }
  async check() {
    const { out } = await this.run("claude", ["--help"]);
    for (const arg of [
      "--json-schema",
      "--permission-mode",
      "--strict-mcp-config",
      "--no-session-persistence",
    ])
      if (!out.includes(arg)) throw Error("Claude Code CLI lacks " + arg);
    const status = await this.run("claude", ["auth", "status"], {
      env: workerEnv("claude"),
      allow: [0, 1],
      timeout: 15000,
    });
    let loggedIn = false;
    try {
      loggedIn = z
        .object({ loggedIn: z.boolean() })
        .passthrough()
        .parse(JSON.parse(status.out)).loggedIn;
    } catch {
      throw Error(
        "Could not read Claude Code authentication status. Update Claude Code, then run `claude auth status`.",
      );
    }
    if (loggedIn && status.code === 0) return;
    const authScope = process.env.CLAUDE_CONFIG_DIR || process.env.HOME || "default";
    if (!claudeLoginPrompted.has(authScope) && process.stdin.isTTY && process.stdout.isTTY) {
      claudeLoginPrompted.add(authScope);
      try {
        await interactiveCommand("claude", ["auth", "login"], { env: workerEnv("claude") });
      } catch (error) {
        throw Error(
          "Claude subscription sign-in did not complete. Run `claude auth login` in this terminal to open the browser and sign in.",
          { cause: error },
        );
      }
      const verified = await this.run("claude", ["auth", "status"], {
        env: workerEnv("claude"),
        allow: [0, 1],
        timeout: 15000,
      });
      try {
        if (
          verified.code === 0 &&
          z
            .object({ loggedIn: z.literal(true) })
            .passthrough()
            .parse(JSON.parse(verified.out)).loggedIn
        )
          return;
      } catch {}
    }
    throw Error(
      "Claude Code is not logged in. Run `claude auth login` to open the browser and sign in with your Claude subscription.",
    );
  }
  async invoke({
    stage,
    cwd,
    schema,
    prompt,
    systemPrompt = "",
    skillsRoot = undefined,
    attachmentDir = undefined,
    allowedCommands = [],
  }: CodingInvocation): Promise<unknown> {
    const tools = ["Read", "Glob", "Grep", "WebSearch", "WebFetch"];
    const allowedTools = [...tools];
    if (stage === "implement") {
      tools.push("Edit", "Write", "Bash");
      allowedTools.push(
        "Edit",
        "Write",
        ...[...new Set(allowedCommands)].map((cmd) => `Bash(${cmd})`),
      );
    }
    const { out } = await this.run(
      "claude",
      [
        "-p",
        ...(systemPrompt ? ["--append-system-prompt", systemPrompt] : []),
        ...(skillsRoot ? ["--add-dir", skillsRoot] : []),
        "--output-format",
        "json",
        ...(attachmentDir ? ["--add-dir", attachmentDir] : []),
        "--json-schema",
        JSON.stringify(schema),
        "--no-session-persistence",
        "--strict-mcp-config",
        "--mcp-config",
        '{"mcpServers":{}}',
        "--setting-sources",
        "",
        "--permission-mode",
        "dontAsk",
        "--tools",
        tools.join(","),
        "--allowedTools",
        allowedTools.join(","),
      ],
      { cwd, input: prompt, env: workerEnv("claude"), timeout: agentTimeoutMs },
    );
    return envelope.parse(JSON.parse(out)).structured_output;
  }
}
export const agentProvider = (name: ProviderName): CodingProvider =>
  match(name)
    .with("codex", () => new CodexCli())
    .with("claude", () => new ClaudeCodeCli())
    .exhaustive();

export function containerAgentCommand(
  runtime: string,
  image: string,
  provider: ProviderName,
  stage: keyof import("#/src/application/ports/workflow.ts").Stages,
  cwd: string,
  tmp: string,
  uid: number,
  gid: number,
  memory = "4g",
  cpus = 2,
  images: string[] = [],
) {
  const name = "ae-automata-" + randomUUID();
  const codexSubscription = provider === "codex" && codexAuthMethod() === "subscription";
  const providerEnv =
    provider === "claude"
      ? claudeAuthMethod() === "api-key"
        ? ["ANTHROPIC_API_KEY"]
        : ["CLAUDE_CODE_OAUTH_TOKEN"]
      : codexAuthMethod() === "subscription"
        ? []
        : ["OPENAI_API_KEY"];
  const args = [
    "run",
    "--rm",
    "--name",
    name,
    "--label=ae-automata=true",
    "--network=bridge",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--pids-limit=512",
    "--memory=" + memory,
    "--cpus=" + cpus,
  ];
  if (runtime === "podman") args.push("--userns=keep-id");
  args.push(
    "--user=" + uid + ":" + gid,
    "--tmpfs",
    "/tmp:rw,exec,nosuid,nodev,size=2g,mode=1777",
    "-e",
    "HOME=/tmp",
    "-v",
    cwd + ":/workspace:" + (stage === "implement" ? "rw" : "ro"),
    "-v",
    tmp + ":/task:ro",
  );
  if (codexSubscription) {
    args.push("-e", "CODEX_HOME=/tmp/.codex", "-v", codexHomeDir() + ":/tmp/.codex:rw");
  }
  for (const key of providerEnv) if (process.env[key]) args.push("-e", key);
  const imageArgs = images.map((path) => "--image /task/" + path.split("/").pop()).join(" ");
  args.push(
    "--entrypoint",
    "sh",
    image,
    "-lc",
    provider === "codex"
      ? 'codex exec --search --ignore-user-config --ephemeral --skip-git-repo-check -c developer_instructions="$(cat /task/system.txt)" -s danger-full-access -C /workspace ' +
          imageArgs +
          " --output-schema /task/schema.json -o /tmp/result.json - < /task/prompt.txt && cat /tmp/result.json"
      : "node /opt/ae-automata/run-claude.mjs /task/request.json",
  );
  return { bin: runtime, args, name };
}
