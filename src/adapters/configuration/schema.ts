const msg = z.looseObject({ id: z.string(), body: z.string(), actor: z.string().nullish() });
import { z } from "zod";
import { join } from "node:path";
import { automataConfigDir } from "./paths.ts";
export const text = z.string().min(1);
export const TICKET_KEY_SOURCE = "[A-Z][A-Z0-9_]*-[1-9]\\d*";
export const key = z.string().regex(new RegExp(`^${TICKET_KEY_SOURCE}$`));
export const projectKey = z.string().regex(/^[A-Z][A-Z0-9_]*$/);
export const repo = z.string().regex(/^[\w.-]+\/[\w.-]+$/);
export const tenantId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/);
const origin = z.url({ protocol: /^https$/ }).refine((v) => {
  const u = new URL(v);
  return u.pathname === "/" && !u.username && !u.password && !u.search && !u.hash;
}, "Expected an HTTPS site origin");
export const trackerConfig = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("jira"), url: origin }),
  z.strictObject({ type: z.literal("github") }),
  z.strictObject({ type: z.literal("linear") }),
]);
const names = z.array(text);
export const provider = z.enum(["codex", "claude"]);
/** `short` stores the end of each tool's output for a limited time. `full` stores all of it for good. */
export const toolOutput = z.enum(["short", "full"]);
export const trackerUpdateGates = z
  .strictObject({
    workStarted: z.enum(["manual", "automatic"]).default("manual"),
    needsInput: z.enum(["manual", "automatic"]).default("manual"),
    readyForReview: z.enum(["manual", "automatic"]).default("manual"),
  })
  .default({ workStarted: "manual", needsInput: "manual", readyForReview: "manual" });
const stages = z
  .partialRecord(
    z.enum(["plan", "implement", "review", "write", "ask"]),
    z.strictObject({
      provider: provider.optional(),
      instructions: z.string().trim().max(8000).optional(),
    }),
  )
  .optional();
export const project = z.strictObject({
  repo,
  jiraWorkflow: z
    .strictObject({ trigger: text, working: text, input: text, review: text })
    .optional(),
  stages,
  agentProvider: provider.optional(),
  issueRepo: repo.optional(),
  base: text.regex(/^[a-zA-Z0-9][\w./-]*$/),
  image: text.regex(/^[^-]/),
  checks: z.array(z.array(z.string()).min(1)).min(1),
  planAuthority: z.enum(["exact", "standing"]),
  reviewers: names.default([]),
  jiraResponders: names.optional(),
  issueResponders: names.optional(),
  watchCI: z.boolean().default(false),
});
export const settings = z.strictObject({
  tracker: trackerConfig,
  githubHost: z
    .string()
    .regex(
      /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/,
    )
    .default("github.com"),
  githubOrg: z
    .string()
    .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/)
    .optional(),
  stages,
  agentProvider: provider.default("codex"),
  status: text,
  operatorGithubLogin: text.optional(),
  maxParallelWorkstreams: z.int().positive().default(2),
  maxConcurrentChecks: z.int().min(1).max(32).default(1),
  intervalSeconds: z.int().positive().default(60),
  repairAttempts: z.int().positive().default(3),
  repeatedFailureLimit: z.int().positive().max(10).default(2),
  trackerUpdateGates,
  toolOutput: toolOutput.default("short"),
});
// Stored tenant settings and exported tenant files may still hold these removed keys.
const retiredSettings = new Set(["stageBudgetSeconds", "runBudgetSeconds"]);
export function withoutRetiredSettings(value: unknown): unknown {
  const parsed = z.record(z.string(), z.unknown()).safeParse(value);
  return parsed.success
    ? Object.fromEntries(Object.entries(parsed.data).filter(([name]) => !retiredSettings.has(name)))
    : value;
}
export const spec = settings
  .extend({
    projects: z
      .record(projectKey, project)
      .refine((v) => Object.keys(v).length > 0, "Configure at least one project"),
  })
  .superRefine((value, context) => {
    if (!value.githubOrg) return;
    for (const [key, project] of Object.entries(value.projects)) {
      for (const [field, repository] of [
        ["repo", project.repo],
        ["issueRepo", project.issueRepo],
      ] as const) {
        if (repository && repository.split("/")[0].toLowerCase() !== value.githubOrg.toLowerCase())
          context.addIssue({
            code: "custom",
            path: ["projects", key, field],
            message: "Repository owner must match githubOrg",
          });
      }
    }
  });
export const bootstrap = z.object({
  tenant: tenantId.default("default"),
  registryUrl: text
    .refine((v) => {
      if (v.startsWith("file:")) return v.length > 5;
      try {
        const u = new URL(v);
        return (
          ["libsql:", "https:"].includes(u.protocol) &&
          !!u.hostname &&
          !u.username &&
          !u.password &&
          !u.search &&
          !u.hash
        );
      } catch {
        return false;
      }
    }, "Expected a file database or Turso URL")
    .default("file:" + join(automataConfigDir(), "configuration.db")),
  stateDir: text.default(automataConfigDir()),
  skillsCheckout: text.default(join(automataConfigDir(), "skills")),
  container: z.enum(["docker", "podman"]).default("podman"),
  agentImage: z.string().trim().min(1).default("ghcr.io/amplifiedengineer/ae-automata-agent:1"),
  agentImageSource: z.enum(["build", "pull"]).default("pull"),
  agentExecution: z.enum(["container", "host"]).default("container"),
  agentContainerMemory: z
    .string()
    .regex(/^\d+[mMgG]$/)
    .default("4g"),
  agentContainerCpus: z.number().positive().max(16).default(2),
  liamBinary: text.optional(),
  dashboardPort: z.int().min(1).max(65535).default(4781),
});
export function parse<S extends z.ZodType>(schema: S, value: unknown, source: string): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success)
    throw Error(
      source + ": " + result.error.issues.map((e) => e.path.join(".") + " " + e.message).join(", "),
    );
  return result.data;
}
export type Config = z.infer<typeof bootstrap> & z.infer<typeof spec> & { jiraUrl?: string };
