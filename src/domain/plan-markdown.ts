import type { Plan } from "./model.ts";

const bullets = (items: string[] | undefined) =>
  items?.length ? items.map((item) => `- ${item}`).join("\n") : "- None identified.";

export function planMarkdown(
  key: string,
  plan: Plan,
  status: "draft" | "approved" | "done" = "draft",
) {
  const criteria = (plan.acceptanceCriteria ?? []).map((item) => {
    const evidence = item.checkIds.length
      ? item.checkIds.join(", ")
      : `Manual: ${item.manual || "reviewer verification required"}`;
    return `- **${item.id}** ${item.criterion}  \n  Evidence: ${evidence}`;
  });
  const decisions = (plan.decisions ?? []).map(
    (item) =>
      `- **${item.decision}**: ${item.rationale}${item.evidence ? `  \n  Evidence: ${item.evidence}` : ""}`,
  );
  const components = (plan.components ?? []).map(
    (item) => `| ${item.component} | ${item.change} | ${item.contractImpact || "None"} |`,
  );
  const questions = (plan.questions ?? []).map(
    (item) =>
      `- **${item.question}**\n  - Options: ${item.options.join("; ") || "Not identified"}\n  - Recommendation: ${item.recommendation || "None"}`,
  );
  const sections = [
    `# ${key} implementation plan\n\nStatus: ${status}`,
    `## Objective\n${plan.objective || plan.report}`,
    `## Scope\n${bullets(plan.scope)}`,
    `## Requirements\n${bullets(plan.requirements)}`,
    `## Design decisions\n${decisions.length ? decisions.join("\n") : "- None identified."}`,
    `## Affected components and interfaces\n| Component | Change | Contract or data impact |\n| --- | --- | --- |\n${components.length ? components.join("\n") : "| To investigate | See implementation steps | None identified |"}`,
    `## Expected paths\n${bullets(plan.expectedPaths)}`,
    `## Interface and data changes\n${bullets(plan.interfaceChanges)}`,
    `## Implementation steps\n${bullets(plan.implementationSteps)}`,
    `## Acceptance criteria\n${criteria.length ? criteria.join("\n") : "- None provided."}`,
    `## Verification\n${bullets(plan.verificationPlan)}`,
    `## Risks and dependencies\n${bullets([...(plan.risks ?? []), ...(plan.dependencies ?? []).map((item) => `Dependency: ${item}`)])}`,
    `## Documentation updates\n${bullets(plan.documentationUpdates)}`,
    `## Open decisions and gaps\n${questions.length ? questions.join("\n") : "None."}`,
    `## Plan report\n${plan.report}`,
  ];
  if (plan.sources?.length) sections.push(`## Sources\n${bullets(plan.sources)}`);
  if (plan.optimisations?.length)
    sections.push(`## Optional optimisations\n${bullets(plan.optimisations)}`);
  return sections.join("\n\n");
}

export function planFilePath(worktree: string, key: string, version: string) {
  const root = worktree.replace(/[\/]+$/, "");
  return `${root}/.ae/plans/${key.toLowerCase()}-${version}.md`;
}
