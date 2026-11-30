import type { CodingProvider } from "../../application/ports/workflow.ts";
import type { ProviderName } from "../../domain/model.ts";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { match } from "ts-pattern";
import { command, workerEnv } from "../runtime/process.ts";

const envelope = z.object({
  type: z.literal("result"),
  subtype: z.literal("success"),
  is_error: z.literal(false).optional(),
  structured_output: z.record(z.string(), z.unknown()),
});
const timeout = 20 * 60 * 1000;

function codexStartupError(error: unknown): never {
  if (error instanceof Error && /bwrap: (?:loopback|.*namespace)|fs sandbox helper failed/.test(error.message)) {
    throw Error("Codex sandbox could not start on this host. Run the Codex stage on a host that supports its Linux sandbox, or select another configured provider for this stage.", { cause: error });
  }
  if (error instanceof Error && /failed to initialize in-process app-server client: Read-only file system/.test(error.message)) {
    throw Error("Codex cannot write its session state. Configure a writable Codex home for the daemon account.", { cause: error });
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
  async invoke({ stage, cwd, tmp, schema, prompt,systemPrompt="",images=[],timeout:budget=timeout }) {
    const schemaFile = join(tmp, "schema.json"),
      result = join(tmp, "result.json");
    await writeFile(schemaFile, JSON.stringify(schema));
    await this.run(
      "codex",
      [
        "-a",
        "never",
        "--search",
        "exec",
        "--ignore-user-config",
        ...(systemPrompt?["-c","developer_instructions="+JSON.stringify(systemPrompt)]:[]),
        "--ephemeral",
        "--skip-git-repo-check",
        "-s",
        stage === "implement" ? "workspace-write" : "read-only",
        "-C",
        cwd,
        ...images.flatMap(path=>["--image",path]),
        "--output-schema",
        schemaFile,
        "-o",
        result,
        "-",
      ],
      { cwd, input: prompt, env: workerEnv("codex"), timeout: budget },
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
  }
  async invoke({ stage, cwd, schema, prompt,systemPrompt="",skillsRoot=undefined,attachmentDir=undefined,timeout:budget=timeout }) {
    const tools = ["Read", "Glob", "Grep", "WebSearch", "WebFetch"];
    if (stage === "implement") tools.push("Edit", "Write");
    const { out } = await this.run(
      "claude",
      [
        "-p",
        ...(systemPrompt?["--append-system-prompt",systemPrompt]:[]),
        ...(skillsRoot?["--add-dir",skillsRoot]:[]),
        "--output-format",
        "json",
        ...(attachmentDir?["--add-dir",attachmentDir]:[]),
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
        tools.join(","),
      ],
      { cwd, input: prompt, env: workerEnv("claude"), timeout: budget },
    );
    return envelope.parse(JSON.parse(out)).structured_output;
  }
}
export const agentProvider = (name: ProviderName): CodingProvider =>
  match(name)
    .with("codex", () => new CodexCli())
    .with("claude", () => new ClaudeCodeCli())
    .exhaustive();
