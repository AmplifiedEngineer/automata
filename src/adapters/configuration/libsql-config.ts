import type { Config } from "./schema.ts";
import { createClient, type InValue } from "@libsql/client";
import { z } from "zod";
import { readFile, mkdir, writeFile, rename, access, rmdir } from "node:fs/promises";
import { dirname, resolve, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { bootstrap, spec, settings, project, parse, withoutRetiredSettings } from "./schema.ts";
import { automataConfigDir, expandHomePath } from "./paths.ts";

const tables = [
  "CREATE TABLE IF NOT EXISTS tenants(id TEXT PRIMARY KEY, settings TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS projects(tenant_id TEXT NOT NULL REFERENCES tenants(id), key TEXT NOT NULL, settings TEXT NOT NULL, PRIMARY KEY(tenant_id,key))",
];
const sql = (sql: string, ...args: InValue[]) => ({ sql, args });
function errorCode(value: unknown): string | undefined {
  return value instanceof Error && "code" in value && typeof value.code === "string"
    ? value.code
    : undefined;
}
async function stateRootFor(base: string, configured: string) {
  const root = resolve(base, expandHomePath(configured));
  if (resolve(base) !== resolve(automataConfigDir())) return root;
  const parts = relative(base, root).split(sep);
  if (parts[0] !== "var") return root;
  const destination = join(base, ...(parts.length > 1 ? parts.slice(1) : ["state"]));
  try {
    await access(root);
    try {
      await access(destination);
      throw Error(`Both legacy state path ${root} and new state path ${destination} exist.`);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    await rename(root, destination);
    await rmdir(dirname(root)).catch(() => {});
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  return destination;
}
function legacy(raw: unknown) {
  const source = z.record(z.string(), z.unknown()).parse(raw);
  return parse(
    spec,
    Object.fromEntries(
      Object.entries({
        ...source,
        tracker: source.tracker ?? { type: "jira", url: source.jiraUrl },
      }).filter(([k]) => k in spec.shape),
    ),
    "tenant import",
  );
}
export async function configuration(
  path: string,
  { importFile, readCache = false }: { importFile?: string; readCache?: boolean } = {},
): Promise<Config> {
  const base = dirname(resolve(path)),
    raw = z.record(z.string(), z.unknown()).parse(JSON.parse(await readFile(path, "utf8"))),
    boot = parse(bootstrap, raw, "bootstrap");
  const stateRoot = await stateRootFor(base, boot.stateDir),
    stateDir = boot.tenant === "default" ? stateRoot : join(stateRoot, "tenants", boot.tenant);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const cache = join(stateDir, "dashboard-settings.json");
  let url = boot.registryUrl;
  if (url.startsWith("file:")) {
    const db = resolve(base, expandHomePath(url.slice(5)));
    await mkdir(dirname(db), { recursive: true });
    url = pathToFileURL(db).href;
  }
  const client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });
  let stored: z.infer<typeof spec> | undefined;
  let rows: Awaited<ReturnType<typeof client.batch>> | undefined;
  try {
    try {
      if (importFile || (!raw.registryUrl && raw.projects)) await client.batch(tables, "write");
      const reads = [
        sql("SELECT settings FROM tenants WHERE id=?", boot.tenant),
        sql("SELECT key,settings FROM projects WHERE tenant_id=? ORDER BY key", boot.tenant),
      ];
      rows = await client.batch(reads, "read");
      if (importFile || (!rows[0].rows.length && raw.projects && !raw.registryUrl)) {
        const seed = importFile
          ? parse(
              spec,
              withoutRetiredSettings(JSON.parse(await readFile(importFile, "utf8"))),
              "tenant import",
            )
          : legacy(raw);
        const { projects, ...tenant } = seed;
        const tx = await client.transaction("write");
        try {
          const exists = (await tx.execute(reads[0])).rows.length;
          if (importFile || !exists) {
            await tx.execute(
              sql(
                "INSERT INTO tenants VALUES(?,?) ON CONFLICT(id) DO UPDATE SET settings=excluded.settings",
                boot.tenant,
                JSON.stringify(tenant),
              ),
            );
            await tx.execute(sql("DELETE FROM projects WHERE tenant_id=?", boot.tenant));
            for (const [k, v] of Object.entries(projects))
              await tx.execute(
                sql("INSERT INTO projects VALUES(?,?,?)", boot.tenant, k, JSON.stringify(v)),
              );
          }
          await tx.commit();
        } finally {
          tx.close();
        }
        rows = await client.batch(reads, "read");
      }
    } catch (e) {
      const code = errorCode(e);
      if (e instanceof Error && /no such table: tenants/.test(e.message))
        throw Error("Run config import with a tenant definition first.");
      if (
        !readCache ||
        importFile ||
        (!["SERVER_ERROR", "HTTP_SERVER_ERROR", "HRANA_WEBSOCKET_ERROR", "FETCH_ERROR"].includes(
          code ?? "",
        ) &&
          !(e instanceof TypeError))
      )
        throw e;
      const saved = z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(await readFile(cache, "utf8")));
      if (saved.registry !== url || saved.tenant !== boot.tenant) throw e;
      stored = parse(spec, withoutRetiredSettings(saved.spec), "cached dashboard config");
    }
    if (!stored) {
      if (!rows) throw Error("Configuration registry did not return tenant settings.");
      if (!rows[0].rows.length)
        throw Error(
          "Tenant " +
            boot.tenant +
            " has no configuration. Run config import with a tenant definition.",
        );
      const tenant = parse(
        settings,
        withoutRetiredSettings(JSON.parse(z.string().parse(rows[0].rows[0].settings))),
        "tenant settings",
      );
      stored = parse(
        spec,
        {
          ...tenant,
          projects: Object.fromEntries(
            rows[1].rows.map((r) => [
              r.key,
              parse(project, JSON.parse(z.string().parse(r.settings)), "project " + r.key),
            ]),
          ),
        },
        "configuration",
      );
      const tmp = cache + "." + randomUUID();
      await writeFile(tmp, JSON.stringify({ registry: url, tenant: boot.tenant, spec: stored }), {
        mode: 0o600,
      });
      await rename(tmp, cache);
    }
    return {
      ...boot,
      ...stored,
      stateDir,
      skillsCheckout: resolve(base, boot.skillsCheckout),
      jiraUrl: stored.tracker.type === "jira" ? stored.tracker.url : undefined,
    };
  } finally {
    client.close();
  }
}
