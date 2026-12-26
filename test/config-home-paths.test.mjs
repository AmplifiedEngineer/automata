import { test } from "node:test";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { configuration } from "../src/adapters/configuration/libsql-config.ts";

test("configuration expands home paths for local storage", async () => {
  const root = await mkdtemp(join(tmpdir(), "ae-home-paths-"));
  const previousHome = process.env.HOME;
  const home = join(root, "home");
  await mkdir(home);
  process.env.HOME = home;
  try {
    const bootPath = join(root, "boot.json");
    await writeFile(
      bootPath,
      JSON.stringify({
        registryUrl: "file:~/config/registry.db",
        stateDir: "$HOME/state",
        tenant: "default",
      }),
    );
    const saved = await configuration(bootPath, {
      importFile: fileURLToPath(new URL("../tenant.example.json", import.meta.url)),
    });
    await access(join(home, "config", "registry.db"));
    await access(join(home, "state", "dashboard-settings.json"));
    assert.equal(saved.stateDir, join(home, "state"));
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(root, { recursive: true, force: true });
  }
});
