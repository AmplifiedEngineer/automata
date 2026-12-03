import { useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2, X } from "lucide-react";
import { Button } from "#/web/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "#/web/components/ui/dialog";
import { z } from "zod";
import { usePoll } from "./queries";
import { clock } from "./helpers";

const workerOutput = z.object({
  text: z.string(),
  updated: z.number().nullable(),
  status: z.string(),
});

export function WorkerOutput({ onClose }: { onClose: () => void }) {
  const { data, error } = usePoll("/api/worker-output", workerOutput);
  const [expanded, setExpanded] = useState(false);
  const output = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [data?.text]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={
          expanded
            ? "max-w-none border-0 md:max-w-none"
            : "md:left-1/2 md:right-auto md:top-1/2 md:h-[90dvh] md:w-[90vw] md:max-w-6xl md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-xl"
        }
      >
        <header className="flex items-center justify-between border-b bg-muted/50 px-4 py-3 font-mono text-sm">
          <div>
            <DialogTitle className="font-mono text-sm">Master orchestrator · terminal</DialogTitle>
            <p className="text-xs text-muted-foreground">
              {data
                ? `${data.status.toUpperCase()} · updated ${clock(data.updated)}`
                : (error ?? "Connecting…")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={expanded ? "Restore worker output size" : "Expand worker output"}
              aria-pressed={expanded}
              className="text-foreground"
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Close worker output"
              className="text-foreground"
              onClick={onClose}
            >
              <X />
            </Button>
          </div>
        </header>
        <p className="sr-only">
          {data?.updated
            ? `Worker output updated at ${clock(data.updated)}`
            : "Waiting for worker output"}
        </p>
        <pre
          ref={output}
          tabIndex={0}
          aria-label="Master worker terminal output"
          className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed"
        >
          {data?.text || "Waiting for worker output…"}
        </pre>
      </DialogContent>
    </Dialog>
  );
}
