import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  ListTodo,
  MoreHorizontal,
  Pause,
  Play,
  Square,
  X,
} from "lucide-react";
import { Button } from "#/web/components/ui/button";
import { Card } from "#/web/components/ui/card";
import { attention, title } from "#/web/features/helpers";
import type { WorkItem } from "#/web/features/schemas";
import { Badge } from "#/web/features/status-badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "#/web/components/ui/dropdown-menu";

type WorkCardItem = WorkItem & { inQueue?: boolean; inBacklog?: boolean };
type WorkCardProps = {
  item: WorkCardItem;
  selected: boolean;
  pending: boolean;
  actionsDisabled: boolean;
  onSelect: () => void;
  onControl: (kind: "start" | "retry" | "pause" | "stop") => void | Promise<void>;
  onMove: (direction: number) => void | Promise<void>;
  onPromote: () => void | Promise<void>;
  onRemoveFromQueue: () => void | Promise<void>;
};

export function WorkCard({
  item,
  selected,
  pending,
  actionsDisabled,
  onSelect,
  onControl,
  onMove,
  onPromote,
  onRemoveFromQueue,
}: WorkCardProps) {
  const current = attention(item)
    ? item.checkpoint
      ? title(item.checkpoint)
      : title(item.stage)
    : title(item.checkpoint ?? item.stage);
  const isClosed = item.stage === "closed" || item.stage === "done";
  return (
    <Card
      className={
        "min-w-0 max-w-full gap-3 overflow-hidden p-3 transition-colors hover:border-ring " +
        (selected ? "border-primary ring-2 ring-primary/20" : "")
      }
    >
      <button
        className="grid w-full min-w-0 gap-2 border-0 bg-transparent p-0 text-left text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={onSelect}
        aria-label={item.key + ": " + item.summary + ", " + current}
        aria-pressed={selected}
      >
        <span className="flex w-full min-w-0 items-center justify-between gap-2">
          <span className="min-w-0 truncate font-mono text-xs font-semibold text-primary">
            {item.key}
          </span>
          <Badge state={item.stage} />
        </span>
        <strong className="line-clamp-3 text-sm font-semibold leading-5">{item.summary}</strong>
        <span className="truncate text-xs text-muted-foreground">{item.repo}</span>
        <span className="flex min-w-0 items-center justify-between gap-2 border-t border-border pt-2 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">Current step: {current}</span>
          {item.pr && (
            <span className="inline-flex items-center gap-1 text-primary">
              PR #{item.pr.number} <ArrowUpRight size={12} />
            </span>
          )}
        </span>
      </button>
      {!isClosed && item.inBacklog && (
        <div className="border-t border-border pt-2">
          <Button
            variant="outline"
            size="default"
            className="h-11 w-full sm:h-9"
            aria-label={"Promote " + item.key + " to To Do"}
            onClick={onPromote}
            disabled={actionsDisabled}
          >
            <ListTodo />
            <span>Promote to To Do</span>
          </Button>
        </div>
      )}
      {!isClosed && !item.inBacklog && (
        <div
          className="flex min-w-0 flex-wrap items-center gap-1 border-t border-border pt-2"
          aria-label={"Controls for " + item.key}
        >
          {item.inQueue && (
            <span className="ml-auto flex shrink-0 items-center gap-1">
              <Button
                variant="ghost"
                size="icon-sm"
                title="Move earlier in queue"
                aria-label="Move ticket earlier in queue"
                onClick={() => onMove(-1)}
                disabled={actionsDisabled}
              >
                <ChevronUp size={16} />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                title="Move later in queue"
                aria-label="Move ticket later in queue"
                onClick={() => onMove(1)}
                disabled={actionsDisabled}
              >
                <ChevronDown size={16} />
              </Button>
            </span>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={pending ? "Workstream action pending" : "More actions for " + item.key}
                disabled={actionsDisabled}
              >
                {pending ? (
                  <span
                    className="size-3 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <MoreHorizontal />
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" aria-label={"Actions for " + item.key}>
              <DropdownMenuItem
                disabled={
                  actionsDisabled ||
                  (!item.paused &&
                    !item.stopped &&
                    item.stage !== "blocked" &&
                    item.stage !== "queued")
                }
                onSelect={() => onControl(item.stage === "blocked" ? "retry" : "start")}
              >
                <Play className="mr-2" /> Start or resume
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={actionsDisabled || item.paused || item.stopped}
                onSelect={() => onControl("pause")}
              >
                <Pause className="mr-2" /> Pause
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={actionsDisabled || item.stopped}
                onSelect={() => onControl("stop")}
              >
                <Square className="mr-2" /> Stop and preserve checkpoint
              </DropdownMenuItem>
              {item.inQueue && (
                <DropdownMenuItem disabled={actionsDisabled} onSelect={onRemoveFromQueue}>
                  <X className="mr-2" /> Remove from To Do
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </Card>
  );
}
