import { readFile } from "node:fs/promises";
import { query } from "@anthropic-ai/claude-agent-sdk";

const request = JSON.parse(await readFile(process.argv[2], "utf8"));
const tools = ["Read", "Glob", "Grep", "WebSearch", "WebFetch"];
if (request.stage === "implement") tools.push("Edit", "Write", "Bash");
let result;
for await (const message of query({
  prompt: request.prompt,
  options: {
    cwd: "/workspace",
    systemPrompt: { type: "preset", preset: "claude_code", append: request.systemPrompt },
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: {},
    tools,
    allowedTools: tools,
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    includePartialMessages: true,
    outputFormat: { type: "json_schema", schema: request.schema },
  },
})) {
  if (message.type === "stream_event") {
    const event = message.event;
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      process.stderr.write(JSON.stringify({ type: "text", text: event.delta.text }) + "\n");
    }
    continue;
  }
  if (message.type === "result") {
    if (message.subtype !== "success") throw Error(message.errors?.join("\n") || "Claude agent failed.");
    result = message.structured_output;
  }
}
if (!result) throw Error("Claude Agent SDK returned no structured result.");
process.stdout.write(JSON.stringify({ structured_output: result }));
