import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const repository = "https://github.com/amplifiedengineer/skills.git";
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const snapshotPath = join(root, "resources/ae");
const pinsPath = join(root, "pins.json");
const GitRefSchema = z.object({
  sha: z.string().regex(/^[a-f0-9]{40}$/),
  ref: z.string().startsWith("refs/"),
});
// Preserve upstream-only fields because the snapshot copies this manifest verbatim.
const PluginManifestSchema = z
  .object({
    name: z.literal("ae"),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
  })
  .passthrough();
const PinsSchema = z
  .object({
    skills: z.string().regex(/^[a-f0-9]{40}$/),
    liam: z.string().regex(/^[a-f0-9]{40}$/),
  })
  .strict();

export function latestTagFromRefs(refs) {
  const tags = refs
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const [sha, ref] = line.trim().split(/\s+/, 2);
      return GitRefSchema.parse({ sha, ref }).ref;
    })
    .filter((ref) => /^refs\/tags\/v\d+\.\d+\.\d+$/.test(ref))
    .map((ref) => ref.slice("refs/tags/".length));

  if (tags.length === 0) throw new Error("Upstream has no stable version tags");

  return tags.sort(compareVersionTags).at(-1);
}

export function validateSnapshot({
  pins,
  commit,
  currentManifest,
  upstreamManifest,
  differences,
  tag,
}) {
  if (pins.skills !== commit) {
    throw new Error(`pins.json points to ${pins.skills}, but ${tag} resolves to ${commit}`);
  }
  if (currentManifest.version !== upstreamManifest.version) {
    throw new Error(`Vendored plugin version ${currentManifest.version} does not match ${tag}`);
  }
  if (differences.length > 0) {
    throw new Error(`resources/ae differs from ${tag}: ${differences.slice(0, 5).join(", ")}`);
  }
}

function compareVersionTags(left, right) {
  const leftParts = left.slice(1).split(".").map(Number);
  const rightParts = right.slice(1).split(".").map(Number);

  for (let index = 0; index < leftParts.length; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] - rightParts[index];
  }

  return 0;
}

function runGit(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

async function listFiles(directory, prefix = "") {
  const result = new Map();

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relativePath = join(prefix, entry.name);
    const absolutePath = join(directory, entry.name);

    if (entry.isDirectory()) {
      for (const [path, content] of await listFiles(absolutePath, relativePath)) {
        result.set(path, content);
      }
    } else if (entry.isFile()) {
      result.set(relativePath, await readFile(absolutePath));
    } else {
      throw new Error(`Unsupported file in skills snapshot: ${relativePath}`);
    }
  }

  return result;
}

async function snapshotDiff(sourcePath, targetPath) {
  const [sourceFiles, targetFiles] = await Promise.all([
    listFiles(sourcePath),
    listFiles(targetPath),
  ]);
  const paths = new Set([...sourceFiles.keys(), ...targetFiles.keys()]);

  return [...paths].filter(
    (path) =>
      !sourceFiles.has(path) ||
      !targetFiles.has(path) ||
      !sourceFiles.get(path).equals(targetFiles.get(path)),
  );
}

function parseTagArgument(args, currentVersion) {
  if (args.length === 1 && args[0] === "--latest") {
    return latestTagFromRefs(runGit(["ls-remote", "--tags", "--refs", repository], root));
  }

  if (args.length === 1 && args[0] === "--check") return `v${currentVersion}`;
  if (args.length === 1 && /^v\d+\.\d+\.\d+$/.test(args[0])) return args[0];

  throw new Error("Usage: node scripts/sync-ae-skills.mjs --latest | --check | vX.Y.Z");
}

async function main(args) {
  const currentManifest = PluginManifestSchema.parse(
    JSON.parse(await readFile(join(snapshotPath, "plugin.json"), "utf8")),
  );
  const pins = PinsSchema.parse(JSON.parse(await readFile(pinsPath, "utf8")));
  const tag = parseTagArgument(args, currentManifest.version);
  const checkOnly = args[0] === "--check";
  const temp = await mkdtemp(join(tmpdir(), "ae-skills-sync-"));

  try {
    const checkout = join(temp, "source");
    runGit(["clone", "--quiet", "--depth", "1", "--branch", tag, repository, checkout], root);

    const commit = runGit(["rev-parse", "HEAD"], checkout);
    const sourcePath = join(checkout, "plugins/ae");
    const upstreamManifest = PluginManifestSchema.parse(
      JSON.parse(await readFile(join(sourcePath, "plugin.json"), "utf8")),
    );

    if (upstreamManifest.version !== tag.slice(1)) {
      throw new Error(`Upstream plugin metadata does not match tag ${tag}`);
    }

    const differences = await snapshotDiff(sourcePath, snapshotPath);

    if (checkOnly) {
      validateSnapshot({ pins, commit, currentManifest, upstreamManifest, differences, tag });

      process.stdout.write(`resources/ae matches ${tag} at ${commit}\n`);
      return;
    }

    const dirtyPaths = runGit(["status", "--porcelain", "--", "pins.json", "resources/ae"], root);
    if (dirtyPaths) {
      throw new Error("Commit or stash changes to pins.json and resources/ae before syncing");
    }

    if (pins.skills === commit && differences.length === 0) {
      process.stdout.write(`resources/ae already matches ${tag} at ${commit}\n`);
      return;
    }

    const resourcesDirectory = dirname(snapshotPath);
    const stagingPath = join(resourcesDirectory, `.ae-skills-${randomUUID()}`);
    const backupPath = join(resourcesDirectory, `.ae-skills-backup-${randomUUID()}`);
    const stagedPinsPath = join(root, `.pins-${randomUUID()}.json`);

    let backupCreated = false;
    try {
      await cp(sourcePath, stagingPath, { recursive: true });
      await writeFile(stagedPinsPath, JSON.stringify({ ...pins, skills: commit }, null, 2) + "\n");
      await rename(snapshotPath, backupPath);
      backupCreated = true;
      await rename(stagingPath, snapshotPath);
      await rename(stagedPinsPath, pinsPath);
    } catch (error) {
      if (backupCreated) {
        await rm(snapshotPath, { recursive: true, force: true });
        await rename(backupPath, snapshotPath);
      }
      throw error;
    } finally {
      await rm(stagingPath, { recursive: true, force: true });
      await rm(stagedPinsPath, { force: true });
    }

    await rm(backupPath, { recursive: true, force: true });
    process.stdout.write(`Updated resources/ae to ${tag} at ${commit}\n`);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
