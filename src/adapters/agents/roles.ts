import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "#/src/adapters/configuration/schema.ts";
import type { Stages } from "#/src/application/ports/workflow.ts";

export const skillsRoot = fileURLToPath(new URL("../../../resources/ae/skills/", import.meta.url));
export const roleSkills = {
  plan: ["plan", "research"],
  implement: ["implement", "commit"],
  review: ["review"],
  write: ["writing-style"],
  ask: ["research"],
} satisfies Record<keyof Stages, string[]>;
export const roleGuides = {
  plan: [
    "plan/workflows/implementation-handover.md",
    "plan/references/knowledge-model.md",
    "plan/references/evidence.md",
    "research/workflows/context-acquisition.md",
    "research/workflows/context-handover.md",
    "research/references/evidence-and-authority.md",
    "research/references/provider-neutrality.md",
  ],
  implement: [
    "implement/workflows/implementation-execution.md",
    "implement/workflows/verification.md",
    "implement/workflows/documentation-update.md",
    "implement/workflows/implementation-handover.md",
    "implement/references/architecture-compliance.md",
    "implement/references/verification.md",
    "writing-style/references/conventional-commits.md",
    "writing-style/references/commits-and-prs.md",
  ],
  review: [
    "review/references/lenses.md",
    "review/references/findings.md",
    "review/references/report.md",
  ],
  write: ["writing-style/references/commits-and-prs.md"],
  ask: [
    "research/workflows/context-acquisition.md",
    "research/workflows/context-handover.md",
    "research/references/evidence-and-authority.md",
    "research/references/provider-neutrality.md",
  ],
} satisfies Record<keyof Stages, string[]>;

export function roleAssets(stage: keyof Stages, kind?: string) {
  const names = new Set([...roleSkills[stage], "engineering-standards", "writing-style"]);
  if (stage === "write" && (kind === "prBody" || kind === "title")) names.add("pull-request");
  return {
    skills: [...names],
    guides: [
      ...roleGuides[stage],
      ...(stage === "write" && (kind === "prBody" || kind === "title")
        ? ["pull-request/templates/pr-body.md"]
        : []),
    ],
  };
}

export function resolveRole(c: Config, project: string, stage: keyof Stages) {
  const p = c.projects[project];
  if (!p) throw Error("Project is no longer configured: " + project);
  const tenant = c.stages?.[stage],
    specific = p.stages?.[stage];
  return {
    provider:
      specific?.provider ?? tenant?.provider ?? p.agentProvider ?? c.agentProvider ?? "codex",
    instructions: [tenant?.instructions, specific?.instructions].filter(Boolean).join("\n"),
  };
}
export async function roleText(stage: keyof Stages, kind?: string) {
  const assets = roleAssets(stage, kind);
  const entries = await Promise.all([
    ...assets.skills.map(
      async (n) =>
        "## Skill: " + n + "\n" + (await readFile(join(skillsRoot, n, "SKILL.md"), "utf8")),
    ),
    ...assets.guides.map(
      async (path) =>
        "## AE guide: " + path + "\n" + (await readFile(join(skillsRoot, path), "utf8")),
    ),
  ]);
  return entries.join("\n\n");
}
