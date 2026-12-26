import { createPrivateKey, createPublicKey, createVerify, randomBytes, sign } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFile, mkdir } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { existsSync, renameSync, rmdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createServer } from "node:http";
import { z } from "zod";
import { automataConfigDir } from "#/src/adapters/configuration/paths.ts";

const repoSchema = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
const dispatchInput = z.strictObject({
  repo: repoSchema,
  ref: z.string().regex(/^[\w./-]+$/),
  task: z.string().min(1).max(20000),
});
const oidcPayload = z.object({
  iss: z.literal("https://token.actions.githubusercontent.com"),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.coerce.number(),
  nbf: z.coerce.number().optional(),
  iat: z.coerce.number().optional(),
  repository: z.string(),
  workflow_ref: z.string(),
  ref: z.string(),
  event_name: z.string(),
  run_id: z.string(),
});
const permissionSchema = z.record(z.string(), z.enum(["read", "write", "none"]));

function jobDatabasePath() {
  const current = join(automataConfigDir(), "github-runner-jobs.sqlite");
  const legacyPaths = [
    join(automataConfigDir(), "var", "github-runner-jobs.sqlite"),
    join(automataConfigDir(), "state", "github-runner-jobs.sqlite"),
  ];
  const legacy = legacyPaths.find((path) => existsSync(path));
  if (!existsSync(current) && legacy) {
    renameSync(legacy, current);
    for (const directory of legacyPaths.map(dirname)) {
      try {
        rmdirSync(directory);
      } catch {}
    }
  }
  return current;
}

type Settings = {
  appId: string;
  installationId: string;
  privateKeyPath: string;
  ciRepo: string;
  ciWorkflow: string;
  ciRef: string;
  allowedTargets: string[];
  port: number;
};

function settings(): Settings {
  const value = z
    .object({
      GH_APP_ID: z.string().min(1),
      GH_APP_INSTALLATION_ID: z.string().min(1),
      GH_APP_PRIVATE_KEY_PATH: z.string().min(1),
      GH_CI_REPOSITORY: repoSchema,
      GH_CI_WORKFLOW: z.string().min(1),
      GH_CI_REF: z
        .string()
        .regex(/^[\w./-]+$/)
        .default("main"),
      GH_ALLOWED_TARGET_REPOSITORIES: z.string().min(1),
      RUNNER_SIDECAR_PORT: z.coerce.number().int().min(1).max(65535).default(4782),
    })
    .parse(process.env);
  return {
    appId: value.GH_APP_ID,
    installationId: value.GH_APP_INSTALLATION_ID,
    privateKeyPath: value.GH_APP_PRIVATE_KEY_PATH,
    ciRepo: value.GH_CI_REPOSITORY,
    ciWorkflow: value.GH_CI_WORKFLOW,
    ciRef: value.GH_CI_REF,
    allowedTargets: value.GH_ALLOWED_TARGET_REPOSITORIES.split(",").map((v) =>
      repoSchema.parse(v.trim()).toLowerCase(),
    ),
    port: value.RUNNER_SIDECAR_PORT,
  };
}

export class GithubActionsSidecar {
  private readonly db: DatabaseSync;
  private readonly config: Settings;
  constructor(
    config: Settings = settings(),
    dbPath = process.env.GH_RUNNER_JOBS_DB ?? jobDatabasePath(),
  ) {
    this.config = config;
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, repo TEXT NOT NULL, ref TEXT NOT NULL, task TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, claimed_at INTEGER)",
    );
  }

  async dispatch(raw: unknown) {
    const input = dispatchInput.parse(raw);
    if (!this.config.allowedTargets.includes(input.repo.toLowerCase()))
      throw Error("Target repository is not allow-listed");
    const id = randomBytes(32).toString("hex");
    this.db
      .prepare("INSERT INTO jobs VALUES(?,?,?,?,?,?,NULL)")
      .run(id, input.repo, input.ref, input.task, "queued", Date.now());
    try {
      const token = await this.installationToken(this.config.ciRepo, { actions: "write" });
      const [owner, name] = this.config.ciRepo.split("/");
      const url = `https://api.github.com/repos/${owner}/${name}/actions/workflows/${encodeURIComponent(this.config.ciWorkflow)}/dispatches`;
      const response = await fetch(url, {
        method: "POST",
        headers: this.headers(token),
        body: JSON.stringify({ ref: this.config.ciRef, inputs: { job_id: id } }),
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) throw Error(`GitHub workflow dispatch failed (${response.status})`);
      return { jobId: id, state: "queued" as const };
    } catch (error) {
      this.db.prepare("DELETE FROM jobs WHERE id=?").run(id);
      throw error;
    }
  }

  async claim(raw: unknown) {
    const input = z
      .strictObject({
        jobId: z.string().regex(/^[a-f0-9]{64}$/),
        oidcToken: z.string().min(20).max(10000),
      })
      .parse(raw);
    const claims = await this.verifyOidc(input.oidcToken);
    const expectedWorkflow = `${this.config.ciRepo}/.github/workflows/${this.config.ciWorkflow}@refs/heads/${this.config.ciRef}`;
    if (
      claims.repository.toLowerCase() !== this.config.ciRepo.toLowerCase() ||
      claims.workflow_ref !== expectedWorkflow ||
      claims.ref !== `refs/heads/${this.config.ciRef}` ||
      claims.event_name !== "workflow_dispatch"
    )
      throw Error("GitHub Actions identity is not authorised for this worker");
    let row: { id: string; repo: string; ref: string; task: string } | undefined;
    const transaction = this.db;
    transaction.exec("BEGIN IMMEDIATE");
    try {
      row = transaction
        .prepare("SELECT id,repo,ref,task FROM jobs WHERE id=? AND state='queued'")
        .get(input.jobId) as typeof row;
      if (!row) throw Error("Job is missing, already claimed, or expired");
      transaction
        .prepare("UPDATE jobs SET state='claimed',claimed_at=? WHERE id=? AND state='queued'")
        .run(Date.now(), input.jobId);
      transaction.exec("COMMIT");
    } catch (error) {
      if (row === undefined || !/no transaction is active/i.test(String(error)))
        transaction.exec("ROLLBACK");
      throw error;
    }
    try {
      const token = await this.installationToken(row.repo, {
        contents: "write",
        pull_requests: "write",
        issues: "read",
      });
      return { jobId: row.id, repository: row.repo, ref: row.ref, task: row.task, gitToken: token };
    } catch (error) {
      this.db
        .prepare("UPDATE jobs SET state='queued',claimed_at=NULL WHERE id=? AND state='claimed'")
        .run(input.jobId);
      throw error;
    }
  }

  async serve() {
    await mkdir(dirname(process.env.GH_RUNNER_JOBS_DB ?? jobDatabasePath()), {
      recursive: true,
      mode: 0o700,
    });
    const server = createServer(async (req, res) => {
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      if (req.method === "GET" && path === "/health") {
        res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
        return;
      }
      if (req.method !== "POST" || path !== "/claim") {
        res.writeHead(404).end("Not found");
        return;
      }
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 16000) {
            res.writeHead(413).end("Request too large");
            return;
          }
          chunks.push(Buffer.from(chunk));
        }
        const result = await this.claim(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res
          .writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
          .end(JSON.stringify(result));
      } catch (error) {
        const message = error instanceof Error ? error.message : "Invalid request";
        const status = /not authorised|wrong-audience|signature|signing key/.test(message)
          ? 403
          : /missing|claimed|expired/.test(message)
            ? 409
            : /failed|Could not retrieve/.test(message)
              ? 502
              : 400;
        res
          .writeHead(status, { "content-type": "application/json", "cache-control": "no-store" })
          .end(JSON.stringify({ error: message }));
      }
    });
    server.listen(this.config.port, "127.0.0.1");
    const close = () => {
      server.close();
      this.db.close();
    };
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
    console.log(`GitHub Actions sidecar listening on 127.0.0.1:${this.config.port}`);
  }

  close() {
    this.db.close();
  }

  private async verifyOidc(token: string) {
    const parts = token.split(".");
    if (parts.length !== 3) throw Error("Malformed GitHub OIDC token");
    const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    const header = z.object({ alg: z.literal("RS256"), kid: z.string() }).parse(decode(parts[0]));
    const payload = oidcPayload.parse(decode(parts[1]));
    const now = Math.floor(Date.now() / 1000);
    if (
      payload.exp <= now ||
      (payload.nbf ?? 0) > now + 30 ||
      !(Array.isArray(payload.aud) ? payload.aud : [payload.aud]).includes("ae-harness")
    )
      throw Error("Expired or wrong-audience GitHub OIDC token");
    const keys = await fetch("https://token.actions.githubusercontent.com/.well-known/jwks", {
      signal: AbortSignal.timeout(10000),
    });
    if (!keys.ok) throw Error("Could not retrieve GitHub OIDC signing keys");
    const jwks = z
      .object({
        keys: z.array(z.object({ kid: z.string(), kty: z.string(), n: z.string(), e: z.string() })),
      })
      .parse(await keys.json());
    const jwk = jwks.keys.find((key) => key.kid === header.kid && key.kty === "RSA");
    if (!jwk) throw Error("Unknown GitHub OIDC signing key");
    const keyObject = createPublicKey({ key: { kty: "RSA", n: jwk.n, e: jwk.e }, format: "jwk" });
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    if (!verifier.verify(keyObject, Buffer.from(parts[2], "base64url")))
      throw Error("Invalid GitHub OIDC signature");
    return payload;
  }

  private async installationToken(
    repository: string,
    permissions: Record<string, "read" | "write" | "none">,
  ) {
    const key = createPrivateKey(await readFile(this.config.privateKeyPath));
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
    const claims = Buffer.from(
      JSON.stringify({ iat: now - 30, exp: now + 540, iss: this.config.appId }),
    ).toString("base64url");
    const unsigned = `${header}.${claims}`;
    const jwt = `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), key).toString("base64url")}`;
    const response = await fetch(
      `https://api.github.com/app/installations/${this.config.installationId}/access_tokens`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${jwt}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2026-03-10",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ repositories: [repository.split("/")[1]], permissions }),
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok)
      throw Error(`Could not create scoped GitHub installation token (${response.status})`);
    const body = z
      .object({ token: z.string(), expires_at: z.string() })
      .parse(await response.json());
    return body.token;
  }
  private headers(token: string) {
    return {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2026-03-10",
      "Content-Type": "application/json",
    };
  }
}

export async function runRunnerCommand(action: string, ...args: string[]) {
  const sidecar = new GithubActionsSidecar();
  if (action === "serve") return sidecar.serve();
  if (action === "dispatch") {
    const [repo, ref, ...task] = args;
    const result = await sidecar.dispatch({ repo, ref, task: task.join(" ") });
    console.log(JSON.stringify(result));
    sidecar.close();
    return;
  }
  throw Error("Use runner serve or runner dispatch OWNER/REPO REF TASK");
}
