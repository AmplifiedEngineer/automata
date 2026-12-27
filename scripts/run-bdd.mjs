// Runs the Cucumber specs and fails when the feature file is missing or no scenario ran.
// Cucumber alone exits 0 for a path that matches nothing.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { buildCucumberArgs } from "./bdd-args.mjs";

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../..");
const FEATURE_PATH = join(REPO_ROOT, "test/features/workstream.feature");
const STEPS_PATH = join(REPO_ROOT, "test/features/steps/workstream.mjs");
const MESSAGE_FILE = "messages.ndjson";
const CUCUMBER_PACKAGE_JSON = "@cucumber/cucumber/package.json";
const CUCUMBER_BIN_NAME = "cucumber-js";
const CALLER_ARGS_START = 2;

// Every Cucumber message is an envelope with one key naming its kind.
const envelopeSchema = z.looseObject({ testCaseFinished: z.unknown().optional() });

const fail = (message) => {
  console.error(`bdd: ${message}`);
  process.exitCode = 1;
};

const countFinishedScenarios = (messagePath) => {
  let text;
  try {
    text = readFileSync(messagePath, "utf8");
  } catch (error) {
    throw new Error(`could not read the Cucumber message file: ${error.message}`);
  }
  let count = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let json;
    try {
      json = JSON.parse(line);
    } catch {
      throw new Error("the Cucumber message file has a line that is not valid JSON");
    }
    const envelope = envelopeSchema.safeParse(json);
    if (!envelope.success) {
      throw new Error("the Cucumber message file has a line that is not a message envelope");
    }
    if (envelope.data.testCaseFinished !== undefined) count += 1;
  }
  return count;
};

const main = () => {
  if (!existsSync(FEATURE_PATH)) {
    fail(`feature file not found at ${FEATURE_PATH}`);
    return;
  }

  const outputDir = mkdtempSync(join(tmpdir(), "bdd-"));
  const messagePath = join(outputDir, MESSAGE_FILE);
  try {
    // The package exports map hides bin/cucumber.js, so locate it through package.json.
    const packageJsonPath = createRequire(import.meta.url).resolve(CUCUMBER_PACKAGE_JSON);
    const { bin } = JSON.parse(readFileSync(packageJsonPath, "utf8"));
    const cucumberBin = resolve(dirname(packageJsonPath), bin[CUCUMBER_BIN_NAME]);
    const result = spawnSync(
      process.execPath,
      [
        cucumberBin,
        FEATURE_PATH,
        "--import",
        STEPS_PATH,
        "--format",
        "summary",
        "--format",
        `message:${messagePath}`,
        ...buildCucumberArgs(process.argv.slice(CALLER_ARGS_START)),
      ],
      { stdio: "inherit", cwd: REPO_ROOT },
    );
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      return;
    }
    if (countFinishedScenarios(messagePath) === 0) {
      fail(`no scenarios ran from ${FEATURE_PATH}`);
    }
  } catch (error) {
    fail(error.message);
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
};

main();
