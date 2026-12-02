import {
  Activity,
  CheckCircle2,
  CircleAlert,
  ListTodo,
  Pause,
  Play,
  Search,
  Square,
} from "lucide-react";
import { Badge as ShadcnBadge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "../components/ui/tabs";
import { Badge } from "./status-badge";
import { WorkCard } from "./work-card";
import { filterNames, type Overview, type WorkItem, type WorkstreamFilter } from "./model";
import type { LucideIcon } from "lucide-react";

type WorkstreamBoardProps = {
  jobs: WorkItem[];
  list: WorkItem[];
  data: Overview | null;
  daemon: Overview["daemon"];
  isBacklog: (job: WorkItem) => boolean;
  isOrdered: (job: WorkItem) => boolean;
  isInProgress: (job: WorkItem) => boolean;
  isReadyForReview: (job: WorkItem) => boolean;
  attention: (job: WorkItem) => boolean;
  filter: WorkstreamFilter;
  onFilterChange: (filter: WorkstreamFilter) => void;
  search: string;
  searchFor: (search: string) => void;
  controlMessage: string;
  globalControl: (mode: "running" | "paused" | "stopped") => Promise<void>;
  moveQueued: (key: string, direction: number) => Promise<void>;
  promoteToQueue: (key: string) => Promise<void>;
  removeFromQueue: (key: string) => Promise<void>;
  ticketControl: (key: string, kind: string) => Promise<void>;
  onSelectTicket: (item: WorkItem) => void;
  selection: string | null;
};

export function WorkstreamBoard({
  jobs,
  list,
  data,
  daemon,
  isBacklog,
  isOrdered,
  isInProgress,
  isReadyForReview,
  attention,
  filter,
  onFilterChange,
  search,
  searchFor,
  controlMessage,
  globalControl,
  moveQueued,
  promoteToQueue,
  removeFromQueue,
  ticketControl,
  onSelectTicket,
  selection,
}: WorkstreamBoardProps) {
  const stats: { name: string; count: number; extra: string; Icon: LucideIcon }[] = [
    { name: "Backlog", count: jobs.filter(isBacklog).length, extra: "", Icon: ListTodo },
    { name: "To Do", count: jobs.filter(isOrdered).length, extra: "", Icon: Activity },
    {
      name: "In Progress",
      count: jobs.filter(isInProgress).length,
      extra: jobs.filter((job) => isInProgress(job) && attention(job)).length + " need attention",
      Icon: CircleAlert,
    },
    {
      name: "Ready for review",
      count: jobs.filter(isReadyForReview).length,
      extra: "",
      Icon: CheckCircle2,
    },
  ];
  const columns: {
    id: string;
    label: string;
    hint: string;
    accepts: (job: WorkItem) => boolean;
  }[] = [
    {
      id: "backlog",
      label: "Backlog",
      hint: "Assigned to you, not yet in progress",
      accepts: isBacklog,
    },
    { id: "queue", label: "To Do", hint: "Queued, waiting for an agent slot", accepts: isOrdered },
    {
      id: "progress",
      label: "In Progress",
      hint: "Running until done or input is needed",
      accepts: isInProgress,
    },
    {
      id: "review",
      label: "Ready for review",
      hint: "Pull request open and waiting for review",
      accepts: isReadyForReview,
    },
  ];
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map(({ name, count, extra, Icon }) => (
          <Card className="gap-2 p-4" key={name}>
            <span className="flex items-center gap-2 text-sm text-muted-foreground">
              <Icon size={16} />
              {name}
            </span>
            <strong className="text-3xl font-semibold tabular-nums">
              {data ? count : "Not available"}
              {extra && (
                <small className="ml-2 text-xs font-normal text-muted-foreground">{extra}</small>
              )}
            </strong>
          </Card>
        ))}
      </div>
      <p className="-mt-4 text-xs text-muted-foreground">
        Verification containers · {daemon.checks?.active ?? 0} active, {daemon.checks?.waiting ?? 0}{" "}
        waiting / {data?.checkCapacity ?? "Not available"} allowed
      </p>
      <section className="min-w-0 space-y-4" aria-label="Workstream kanban board">
        <div className="grid gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold tracking-tight">Ticket flow</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Assigned tickets enter Backlog. Promote a ticket to To Do to queue it; Automata
                tracks its stages independently from the tracker status.
              </p>
            </div>
            <ShadcnBadge variant="secondary">
              {list.length} {list.length === 1 ? "ticket" : "tickets"}
            </ShadcnBadge>
          </div>
          <div
            className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3"
            aria-label="Workstream controls"
          >
            <span className="mr-auto flex items-center gap-2 text-sm font-medium">
              All workstreams <Badge state={data?.globalMode ?? "offline"} />
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => globalControl("running")}
              disabled={
                data?.globalMode === "running" && !jobs.some((job) => job.paused || job.stopped)
              }
            >
              <Play size={14} />
              Start all
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => globalControl("paused")}
              disabled={data?.globalMode === "paused"}
            >
              <Pause size={14} />
              Pause all
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => globalControl("stopped")}
              disabled={data?.globalMode === "stopped"}
            >
              <Square size={13} />
              Stop all
            </Button>
          </div>
          {controlMessage && (
            <p className="w-full text-xs text-muted-foreground" role="status">
              {controlMessage}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-[220px] flex-1">
              <Search
                className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                size={16}
                aria-hidden="true"
              />
              <Input
                className="pl-9"
                type="search"
                aria-label="Filter tickets"
                placeholder="Filter by ticket, title or repository…"
                value={search}
                onChange={(event) => searchFor(event.target.value)}
              />
            </div>
            <Tabs value={filter} onValueChange={onFilterChange}>
              <TabsList className="grid h-9 grid-cols-4">
                {filterNames.map((name) => (
                  <TabsTrigger key={name} value={name}>
                    {name}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </div>
        </div>
        {!jobs.length && (
          <div className="rounded-lg border border-dashed bg-card px-5 py-16 text-center">
            <h3 className="font-medium">{data ? "No tickets yet" : "Loading workstreams…"}</h3>
            <p className="mt-2 text-sm text-muted-foreground">
              Assigned tickets appear here when the daemon detects them.
            </p>
          </div>
        )}
        {jobs.length > 0 && !list.length && (
          <div className="rounded-lg border border-dashed bg-card px-5 py-16 text-center">
            <h3 className="font-medium">No matching tickets</h3>
            <p className="mt-2 text-sm text-muted-foreground">
              Adjust your search or status filter.
            </p>
          </div>
        )}
        <div className="pb-3">
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))] xl:grid-cols-[repeat(4,minmax(0,1fr))]">
            {columns.map(({ id, label, hint, accepts }) => {
              const items = list
                .filter(accepts)
                .sort((a, b) => (a.queuePriority ?? 999999) - (b.queuePriority ?? 999999));
              return (
                <Card
                  className="max-h-[calc(100dvh-310px)] min-h-[450px] min-w-0 w-full flex-col gap-3 overflow-hidden bg-muted p-3 shadow-none"
                  key={id}
                  aria-label={label}
                >
                  <div className="flex items-start justify-between gap-2 border-b border-border px-1 pb-3">
                    <div>
                      <h3 className="text-sm font-medium text-foreground">{label}</h3>
                      <p className="mt-1 max-w-[215px] text-xs leading-4 text-muted-foreground">
                        {hint}
                      </p>
                    </div>
                    <span className="inline-flex shrink-0 items-center rounded-full border bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">
                      {items.length}
                    </span>
                  </div>
                  <div className="grid min-h-0 min-w-0 content-start gap-2 overflow-x-hidden overflow-y-auto pt-3">
                    {items.map((item) => (
                      <WorkCard
                        key={item.key}
                        item={{ ...item, inQueue: id === "queue", inBacklog: id === "backlog" }}
                        selected={item.key === selection}
                        onSelect={() => onSelectTicket(item)}
                        onControl={async (kind) => {
                          if (kind === "start" && item.stage === "queued")
                            await moveQueued(item.key, -9999);
                          if (kind === "retry" && item.stopped)
                            await ticketControl(item.key, "start");
                          await ticketControl(item.key, kind);
                        }}
                        onMove={(direction) => moveQueued(item.key, direction)}
                        onPromote={() => promoteToQueue(item.key)}
                        onRemoveFromQueue={() => removeFromQueue(item.key)}
                      />
                    ))}
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
      </section>
    </>
  );
}
