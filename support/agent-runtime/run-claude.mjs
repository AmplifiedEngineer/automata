import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";

const request = JSON.parse(await readFile(process.argv[2], "utf8"));
const tools = ["Read", "Glob", "Grep", "WebSearch", "WebFetch"];
const allowedTools = [...tools];
if (request.stage === "implement") {
  tools.push("Edit", "Write", "Bash");
  allowedTools.push("Edit", "Write");
  for (const command of request.allowedCommands ?? []) allowedTools.push(`Bash(${command})`);
}

const args = [
  "-p",
  "--output-format",
  "stream-json",
  "--include-partial-messages",
  "--verbose",
  "--append-system-prompt",
  request.systemPrompt ?? "",
  "--json-schema",
  JSON.stringify(request.schema),
  "--no-session-persistence",
  "--strict-mcp-config",
  "--mcp-config",
  '{"mcpServers":{}}',
  "--setting-sources",
  "",
  "--permission-mode",
  "bypassPermissions",
  "--tools",
  tools.join(","),
  "--allowedTools",
  allowedTools.join(","),
];
if (request.skillsRoot) args.push("--add-dir", request.skillsRoot);
if (request.attachmentDir) args.push("--add-dir", request.attachmentDir);
const child = spawn("claude", args, {
  cwd: "/workspace",
  env: process.env,
  stdio: ["pipe", "pipe", "inherit"],
});
child.stdin.end(request.prompt);
let buffer = "";
let result;
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop() ?? "";
  try {
    for (const line of lines) consume(line);
  } catch (error) {
    child.kill("SIGTERM");
    process.stderr.write(String(error?.stack ?? error) + "\n");
  }
});
function consume(line) {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.type === "stream_event") {
    const delta = message.event?.delta;
    if (message.event?.type === "content_block_delta" && delta?.type === "text_delta" && delta.text)
      process.stderr.write(JSON.stringify({ type: "text", text: delta.text }) + "\n");
    return;
  }
  if (message.type === "assistant") {
    return;
  }
  if (message.type === "result") {
    if (message.subtype !== "success") throw Error(message.result || "Claude Code failed.");
    result = message.structured_output ?? message.structuredOutput;
  }
}
const code = await new Promise((resolve, reject) => {
  child.once("error", reject);
  child.once("close", (status) => resolve(status));
});
if (buffer.trim()) consume(buffer);
if (code !== 0) throw Error("Claude Code exited with status " + code);
if (!result) throw Error("Claude Code returned no structured result.");
process.stdout.write(JSON.stringify({ structured_output: result }));
