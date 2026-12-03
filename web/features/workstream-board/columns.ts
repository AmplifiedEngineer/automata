import type { WorkItem } from "#/web/features/schemas";

type WorkstreamColumn = {
  id: string;
  label: string;
  hint: string;
  accepts: (job: WorkItem) => boolean;
};

type WorkstreamRules = {
  isBacklog: WorkstreamColumn["accepts"];
  isOrdered: WorkstreamColumn["accepts"];
  isInProgress: WorkstreamColumn["accepts"];
  isReadyForReview: WorkstreamColumn["accepts"];
};

export function workstreamColumns(rules: WorkstreamRules): WorkstreamColumn[] {
  return [
    {
      id: "backlog",
      label: "Backlog",
      hint: "Assigned to you, not yet in progress",
      accepts: rules.isBacklog,
    },
    {
      id: "queue",
      label: "To Do",
      hint: "Queued, waiting for an agent slot",
      accepts: rules.isOrdered,
    },
    {
      id: "progress",
      label: "In Progress",
      hint: "Running until done or input is needed",
      accepts: rules.isInProgress,
    },
    {
      id: "review",
      label: "Ready for review",
      hint: "Pull request open and waiting for review",
      accepts: rules.isReadyForReview,
    },
  ];
}
