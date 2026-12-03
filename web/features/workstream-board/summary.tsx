import { Activity, CheckCircle2, CircleAlert, ListTodo } from "lucide-react";
import { Card } from "#/web/components/ui/card";
import type { WorkItem } from "#/web/features/schemas";

type WorkstreamSummaryProps = {
  jobs: WorkItem[];
  isBacklog: (job: WorkItem) => boolean;
  isOrdered: (job: WorkItem) => boolean;
  isInProgress: (job: WorkItem) => boolean;
  isReadyForReview: (job: WorkItem) => boolean;
  attention: (job: WorkItem) => boolean;
  available: boolean;
};

export function WorkstreamSummary({
  jobs,
  isBacklog,
  isOrdered,
  isInProgress,
  isReadyForReview,
  attention,
  available,
}: WorkstreamSummaryProps) {
  const entries = [
    { label: "Backlog", count: jobs.filter(isBacklog).length, Icon: ListTodo },
    { label: "To Do", count: jobs.filter(isOrdered).length, Icon: Activity },
    {
      label: "In Progress",
      count: jobs.filter(isInProgress).length,
      note: jobs.filter((job) => isInProgress(job) && attention(job)).length + " need attention",
      Icon: CircleAlert,
    },
    { label: "Ready for review", count: jobs.filter(isReadyForReview).length, Icon: CheckCircle2 },
  ];

  return (
    <Card className="grid grid-cols-2 gap-0 overflow-hidden p-0 shadow-none md:grid-cols-4">
      {entries.map(({ label, count, note, Icon }, index) => (
        <div
          key={label}
          role="group"
          aria-label={`${label}: ${count}`}
          className={`flex min-w-0 items-center gap-3 px-4 py-3 ${index ? "border-l" : ""} ${index > 1 ? "max-md:border-t" : ""}`}
        >
          <Icon className="shrink-0 text-muted-foreground" size={16} aria-hidden="true" />
          <div className="min-w-0">
            <p className="truncate text-xs text-muted-foreground">{label}</p>
            <p className="m-0 text-xl font-semibold tabular-nums leading-tight">
              {available ? count : "–"}
              {note && (
                <span className="ml-2 text-xs font-normal text-muted-foreground">{note}</span>
              )}
            </p>
          </div>
        </div>
      ))}
    </Card>
  );
}
