import { Pause, Play, Search, Square } from "lucide-react";
import { Badge as ShadcnBadge } from "#/web/components/ui/badge";
import { Button } from "#/web/components/ui/button";
import { Card } from "#/web/components/ui/card";
import { Input } from "#/web/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "#/web/components/ui/tabs";
import { Badge } from "#/web/features/status-badge";
import { filterNames, type WorkstreamFilter } from "#/web/features/helpers";
import type { Overview, WorkItem } from "#/web/features/schemas";
import { WorkCard } from "./card";
import { WorkstreamSummary } from "./summary";
import { workstreamColumns } from "./columns";

const FILTERED_TICKETS_ID = "filtered-tickets";

type WorkstreamBoardProps = {
  jobs: WorkItem[];
  list: WorkItem[];
  data: Overview | null;
  daemon: Overview["daemon"];
  error: string | null;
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
  pendingTarget: string | null;
  actionsPending: boolean;
  onSelectTicket: (item: WorkItem) => void;
  selection: string | null;
};

export function WorkstreamBoard({
  jobs,
  list,
  data,
  daemon,
  error,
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
  pendingTarget,
  actionsPending,
  onSelectTicket,
  selection,
}: WorkstreamBoardProps) {
  const columns = workstreamColumns({ isBacklog, isOrdered, isInProgress, isReadyForReview });
  return (
    <>
      <WorkstreamSummary
        jobs={jobs}
        isBacklog={isBacklog}
        isOrdered={isOrdered}
        isInProgress={isInProgress}
        isReadyForReview={isReadyForReview}
        attention={attention}
        available={Boolean(data)}
      />
      <p className="text-xs text-muted-foreground">
        Verification containers · {daemon.checks?.active ?? 0} active, {daemon.checks?.waiting ?? 0}{" "}
        waiting / {data?.checkCapacity ?? "Not available"} allowed
      </p>
      <section className="min-w-0 space-y-4" aria-label="Workstream kanban board">
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2
                id="ticket-flow-heading"
                tabIndex={-1}
                className="text-lg font-semibold tracking-tight outline-none"
              >
                Workbench
              </h2>
              <p className="sr-only">
                Assigned tickets enter Backlog. Promote a ticket to To Do to queue it; Automata
                tracks its stages independently from the tracker status.
              </p>
            </div>
            <ShadcnBadge variant="secondary">
              {list.length} {list.length === 1 ? "ticket" : "tickets"}
            </ShadcnBadge>
          </div>
          <div
            className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2.5"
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
                actionsPending ||
                (data?.globalMode === "running" && !jobs.some((job) => job.paused || job.stopped))
              }
            >
              <Play size={14} />
              Start all
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => globalControl("paused")}
              disabled={actionsPending || data?.globalMode === "paused"}
            >
              <Pause size={14} />
              Pause all
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => globalControl("stopped")}
              disabled={actionsPending || data?.globalMode === "stopped"}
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
              <TabsList aria-label="Ticket filter" className="flex h-auto w-full flex-wrap">
                {filterNames.map((name) => (
                  <TabsTrigger
                    key={name}
                    value={name}
                    aria-controls={FILTERED_TICKETS_ID}
                    className="min-h-9 min-w-[7rem] flex-1"
                  >
                    {name}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </div>
        </div>
        {!jobs.length && !data && error && (
          <div
            className="rounded-lg border border-destructive/30 bg-destructive/5 px-5 py-12 text-center"
            role="status"
          >
            <h3 className="font-medium">Could not load workstreams</h3>
            <p className="mt-2 text-sm text-muted-foreground">{error}</p>
          </div>
        )}
        {!jobs.length && !data && !error && (
          <div className="rounded-lg border border-dashed bg-card px-5 py-12 text-center">
            <h3 className="font-medium">Loading workstreams…</h3>
          </div>
        )}
        {!jobs.length && data && (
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
            <Button
              variant="outline"
              size="sm"
              className="mt-4"
              onClick={() => {
                searchFor("");
                onFilterChange("All");
              }}
            >
              Clear filters
            </Button>
          </div>
        )}
        <div
          id={FILTERED_TICKETS_ID}
          role="tabpanel"
          aria-label={filter + " tickets"}
          className="pb-3"
        >
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-[repeat(2,minmax(0,1fr))] xl:grid-cols-[repeat(4,minmax(0,1fr))]">
            {columns.map(({ id, label, hint, accepts }) => {
              const items = list
                .filter(accepts)
                .sort((a, b) => (a.queuePriority ?? 999999) - (b.queuePriority ?? 999999));
              return (
                <Card
                  className="min-h-[220px] min-w-0 w-full flex-col gap-3 overflow-hidden bg-muted/70 p-3 shadow-none xl:max-h-[calc(100dvh-360px)] xl:min-h-[240px]"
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
                        pending={pendingTarget === item.key}
                        actionsDisabled={actionsPending}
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
