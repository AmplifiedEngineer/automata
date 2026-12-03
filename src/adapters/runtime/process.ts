import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
export { digest, limited } from "#/src/domain/identity.ts";
import { limited } from "#/src/domain/identity.ts";
import { codexHomeDir } from "#/src/adapters/configuration/paths.ts";
import type { ProviderName } from "#/src/domain/model.ts";
import { AsyncLocalStorage } from "node:async_hooks";
const commandTicket = new AsyncLocalStorage<{
  ticket: string;
  record: (ticket: string, data: unknown) => void;
}>();
export function withCommandTicket<T>(
  ticket: string,
  record: (ticket: string, data: unknown) => void,
  run: () => T,
): T {
  return commandTicket.run({ ticket, record }, run);
}
// Cancel the whole subprocess group on timeout, including CLI grandchildren.
const children = new Set<ChildProcess>();
export function terminateCommands() {
  for (const child of children) {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    } catch {}
  }
}
export function command(
  bin: string,
  args: string[],
  {
    cwd,
    input,
    env = process.env,
    timeout = 120000,
    allow = [0],
    sensitive = false,
    max = 16 * 1024 * 1024,
    onOutput,
  }: {
    cwd?: string;
    input?: string;
    env?: NodeJS.ProcessEnv;
    timeout?: number;
    allow?: number[];
    max?: number;
    sensitive?: boolean;
    onOutput?: (stream: "stdout" | "stderr", chunk: string) => void;
  } = {},
): Promise<{ out: string; err: string; code: number }> {
  return new Promise((ok, fail) => {
    const child = spawn(bin, args, {
      cwd,
      env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    children.add(child);
    let stdout = "",
      stderr = "";
    let problem: Error | undefined;
    const stop = (why: string) => {
      problem = Error(why);
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {}
    };
    const timer = setTimeout(() => stop(bin + " timed out"), timeout);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      stdout += d;
      onOutput?.("stdout", d);
      if (stdout.length > max) stop(bin + " output limit");
    });
    child.stderr.on("data", (d) => {
      stderr = limited(stderr + d);
      onOutput?.("stderr", d);
    });
    child.once("error", (e) => {
      children.delete(child);
      clearTimeout(timer);
      fail(e);
    });
    child.once("close", (code) => {
      children.delete(child);
      clearTimeout(timer);
      const context = commandTicket.getStore();
      context?.record(context.ticket, {
        command: [bin, ...args].join(" "),
        cwd: cwd ?? process.cwd(),
        exitCode: code,
        stdout: sensitive ? "" : limited(stdout.trim(), 24000),
        stderr: sensitive ? "" : limited(stderr.trim(), 24000),
        failed: !!problem || code === null || !allow.includes(code),
      });
      if (problem) fail(problem);
      else if (code === null || !allow.includes(code))
        fail(
          Error(
            bin + " exited " + code + (sensitive ? "" : "\n" + limited(stderr || stdout, 4000)),
          ),
        );
      else
        ok({
          out: stdout.trim(),
          err: stderr.trim(),
          code: code ?? -1,
        });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

export function interactiveCommand(
  bin: string,
  args: string[],
  { cwd, env = process.env }: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<void> {
  return new Promise((ok, fail) => {
    const child = spawn(bin, args, { cwd, env, detached: true, stdio: "inherit" });
    children.add(child);
    child.once("error", (error) => {
      children.delete(child);
      fail(error);
    });
    child.once("close", (code) => {
      children.delete(child);
      const context = commandTicket.getStore();
      context?.record(context.ticket, {
        command: [bin, ...args].join(" "),
        cwd: cwd ?? process.cwd(),
        exitCode: code,
        stdout: "",
        stderr: "",
        failed: code !== 0,
      });
      if (code !== 0) fail(Error(bin + " exited " + code));
      else ok();
    });
  });
}

export function claudeAuthMethod(): "subscription" | "api-key" {
  if (process.env.CLAUDE_AUTH_METHOD === "subscription") return "subscription";
  if (process.env.CLAUDE_AUTH_METHOD === "api-key") return "api-key";
  return process.env.CLAUDE_CODE_OAUTH_TOKEN ? "subscription" : "api-key";
}

export function codexAuthMethod(): "subscription" | "api-key" {
  return process.env.CODEX_AUTH_METHOD === "subscription" ? "subscription" : "api-key";
}

export function workerEnv(provider: ProviderName): NodeJS.ProcessEnv {
  const claudeApiKey = claudeAuthMethod() === "api-key";
  const codexApiKey = codexAuthMethod() === "api-key";
  return Object.fromEntries(
    [
      "HOME",
      "PATH",
      "LANG",
      "LC_ALL",
      "TMPDIR",
      ...(provider === "claude"
        ? [
            "CLAUDE_CONFIG_DIR",
            ...(claudeApiKey ? ["ANTHROPIC_API_KEY"] : ["CLAUDE_CODE_OAUTH_TOKEN"]),
          ]
        : ["CODEX_HOME", ...(codexApiKey ? ["OPENAI_API_KEY"] : [])]),
    ]
      .filter((k) => (provider === "codex" && k === "CODEX_HOME") || process.env[k])
      .map((k) => [
        k,
        k === "CODEX_HOME" ? (process.env.CODEX_HOME ?? codexHomeDir()) : process.env[k],
      ]),
  );
}
