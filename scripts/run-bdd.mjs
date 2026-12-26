// Runs the Cucumber specs and fails when the feature file is missing or no scenario ran.
// Cucumber alone exits 0 for a path that matches nothing.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FEATURE_PATH = "test/features/workstream.feature";
const STEPS_PATH = "test/features/steps/workstream.mjs";
const MESSAGE_FILE = "messages.ndjson";
const SCENARIO_FINISHED_KEY = "testCaseFinished";

const fail = (message) => {
  console.error(`bdd: ${message}`);
  process.exit(1);
};

if (!existsSync(FEATURE_PATH)) {
  fail(`feature file not found at ${FEATURE_PATH}`);
}

const outputDir = mkdtempSync(join(tmpdir(), "bdd-"));
const messagePath = join(outputDir, MESSAGE_FILE);

try {
  const result = spawnSync(
    process.execPath,
    [
      "node_modules/@cucumber/cucumber/bin/cucumber.js",
      FEATURE_PATH,
      "--import",
      STEPS_PATH,
      "--format",
      "summary",
      "--format",
      `message:${messagePath}`,
    ],
    { stdio: "inherit" },
  );
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
  const scenarioCount = readFileSync(messagePath, "utf8")
    .split("\n")
    .filter((line) => line.includes(`"${SCENARIO_FINISHED_KEY}"`)).length;
  if (scenarioCount === 0) {
    fail(`no scenarios ran from ${FEATURE_PATH}`);
  }
} finally {
  rmSync(outputDir, { recursive: true, force: true });
}
