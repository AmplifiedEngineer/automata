import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseEnv } from "node:util";
import { automataConfigPath } from "./paths.ts";

export async function loadConfigurationEnvironment(
  configPath = process.env.AE_CONFIG ?? automataConfigPath(),
) {
  const path = process.env.AE_ENV_FILE ?? join(dirname(configPath), ".env");
  try {
    const values = parseEnv(await readFile(path, "utf8"));
    for (const [name, value] of Object.entries(values))
      if (process.env[name] === undefined) process.env[name] = value;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}
