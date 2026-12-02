import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  ListTodo,
  Pause,
  Play,
  Square,
  X,
} from "lucide-react";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { attention, progressIndex, title } from "./model";
import type { WorkItem } from "./model";
import { Badge } from "./status-badge";

type WorkCardItem = WorkItem & { inQueue?: boolean; inBacklog?: boolean };
type WorkCardProps = {
  item: WorkCardItem;
  selected: boolean;
  onSelect: () => void;
  onControl: (kind: "start" | "retry" | "pause" | "stop") => void | Promise<void>;
  onMove: (direction: number) => void | Promise<void>;
  onPromote: () => void | Promise<void>;
  onRemoveFromQueue: () => void | Promise<void>;
};

export function WorkCard({
  item,
  selected,
  onSelect,
  onControl,
  onMove,
  onPromote,
  onRemoveFromQueue,
}: WorkCardProps) {
  const progress = progressIndex(item);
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
        <span
          className="grid min-w-0 grid-cols-4 gap-1"
          aria-label={progress < 0 ? "Not started" : "Workflow progress: " + current}
        >
          {["Plan", "Build", "Verify", "PR"].map((step, index) => (
            <span
              key={step}
              className={
                "flex min-w-0 items-center gap-1 whitespace-nowrap text-[10px] " +
                (index < progress
                  ? "text-primary"
                  : index === progress
                    ? "text-primary font-medium"
                    : "text-muted-foreground")
              }
            >
              <i
                className={
                  "h-1.5 w-1.5 shrink-0 rounded-full " +
                  (index < progress || index === progress ? "bg-primary" : "bg-border") +
                  (index === progress && !isClosed && !attention(item)
                    ? " motion-safe:animate-pulse"
                    : "")
                }
              />
              {step}
            </span>
          ))}
        </span>
        <span className="flex min-w-0 items-center justify-between gap-2 border-t border-border pt-2 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">{current}</span>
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
            size="sm"
            className="w-full"
            aria-label={"Promote " + item.key + " to To Do"}
            onClick={onPromote}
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
          <Button
            variant="ghost"
            size="xs"
            title="Start or resume"
            aria-label="Start or resume workstream"
            disabled={
              !item.paused && !item.stopped && item.stage !== "blocked" && item.stage !== "queued"
            }
            onClick={() => onControl(item.stage === "blocked" ? "retry" : "start")}
          >
            <Play />
            <span>Start</span>
          </Button>
          <Button
            variant="ghost"
            size="xs"
            title="Pause at the next safe checkpoint"
            aria-label="Pause workstream"
            disabled={item.paused || item.stopped}
            onClick={() => onControl("pause")}
          >
            <Pause />
            <span>Pause</span>
          </Button>
          <Button
            variant="ghost"
            size="xs"
            title="Stop and preserve the checkpoint"
            aria-label="Stop workstream"
            disabled={item.stopped}
            onClick={() => onControl("stop")}
          >
            <Square />
            <span>Stop</span>
          </Button>
          {item.inQueue && (
            <span className="ml-auto flex shrink-0 items-center gap-1">
              <Button
                variant="ghost"
                size="icon-xs"
                title="Move earlier in queue"
                aria-label="Move ticket earlier in queue"
                onClick={() => onMove(-1)}
              >
                <ChevronUp />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                title="Move later in queue"
                aria-label="Move ticket later in queue"
                onClick={() => onMove(1)}
              >
                <ChevronDown />
              </Button>
            </span>
          )}
          {item.inQueue && (
            <Button
              variant="ghost"
              size="xs"
              title="Remove from To Do"
              aria-label={"Remove " + item.key + " from To Do"}
              onClick={onRemoveFromQueue}
            >
              <X />
              <span>Remove from To Do</span>
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}
