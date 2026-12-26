import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Workstream } from "../src/domain/workstream.ts";
const root = fileURLToPath(new URL("../", import.meta.url));
const src = join(root, "src");
test("domain and application dependencies point inward", async () => {
  for (const layer of ["domain", "application"]) {
    const files = await readdir(join(src, layer), { recursive: true });
    for (const file of files.filter((x) => x.endsWith(".mjs") || x.endsWith(".ts"))) {
      const path = join(src, layer, file);
      const code = await readFile(path, "utf8");
      for (const m of code.matchAll(
        /(?:^import\s+[\w\s{},*]+?\s+from\s+|^import\s*\(\s*|^import\s*)['"]([^'"]+)['"]/gm,
      )) {
        const target = m[1];
        if (!target.startsWith(".") && !target.startsWith("#/")) {
          assert.ok(
            ["node:crypto", "neverthrow", "ts-pattern", "zod"].includes(target),
            file + " imports " + target,
          );
          continue;
        }
        const dest = target.startsWith("#/")
          ? resolve(root, target.slice(2))
          : resolve(path, "..", target);
        assert.ok(
          [layer, "domain"].some((d) => dest.startsWith(join(src, d) + sep)),
          file + " imports " + target,
        );
      }
    }
  }
});
test("the workstream rejects duplicate inputs and verification for another candidate", () => {
  const w = Workstream.discover(
    { key: "CLIP-1", project: "CLIP", id: "1" },
    { repo: "o/r", base: "main" },
    "tracker",
  );
  assert.ok(w.begin({ target: "issue", version: "revision" }).isOk());
  assert.ok(w.begin({ target: "issue", version: "revision" }).isErr());
  Object.assign(w.state.op, {
    phase: "publish",
    sha: "candidate",
    checks: { sha: "another" },
    review: { verdict: "pass" },
  });
  assert.ok(w.publication().isErr());
  w.state.op.checks.sha = "candidate";
  assert.ok(w.publication().isOk());
});
