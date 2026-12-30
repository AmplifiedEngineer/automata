import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { containerAgentCommand } from "../src/adapters/agents/coding-agents.ts";

const runtimeDir = new URL("../support/agent-runtime/", import.meta.url);

test("the agent image contains the script that starts Claude Code", async () => {
  const { args } = containerAgentCommand(
    "podman",
    "agent-image",
    "claude",
    "plan",
    "/work",
    "/tmp/task",
    1000,
    1000,
  );
  const script = args.at(-1).match(/^node (\S+)/)?.[1];
  assert.ok(script, "the container command starts a Node script");

  const dockerfile = await readFile(new URL("Dockerfile", runtimeDir), "utf8");
  const copies = [...dockerfile.matchAll(/^COPY\s+(?:--\S+\s+)*(\S+)\s+(\S+)$/gm)];
  const source = copies.find(([, , target]) => target === script)?.[1];
  assert.ok(source, `the Dockerfile copies a file to ${script}`);
  await readFile(new URL(source, runtimeDir));
});
