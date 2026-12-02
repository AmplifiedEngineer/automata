import { useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2, X } from "lucide-react";
import { Button } from "../components/ui/button";
import { usePoll } from "./data";
import { clock } from "./model";
import { z } from "zod";

const workerOutput = z.object({
  text: z.string(),
  updated: z.number().nullable(),
  status: z.string(),
});

export function WorkerOutput({ onClose }: { onClose: () => void }) {
  const { data, error } = usePoll("/api/worker-output", workerOutput);
  const [expanded, setExpanded] = useState(false);
  const output = useRef<HTMLPreElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [data?.text]);

  useEffect(() => {
    const root = dialog.current;
    if (!root) return;
    const focusable = () =>
      Array.from(
        root.querySelectorAll<HTMLElement>("button:not([disabled]),[href],textarea,pre[tabindex]"),
      );
    focusable()[0]?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close.current();
      }
      if (event.key !== "Tab") return;
      const items = focusable(),
        first = items[0],
        last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, []);

  useEffect(() => {
    const body = document.body;
    const documentRoot = document.documentElement;
    const scrollY = window.scrollY;
    const previous = {
      position: body.style.position,
      top: body.style.top,
      width: body.style.width,
      overflow: body.style.overflow,
      rootOverflow: documentRoot.style.overflow,
    };
    body.style.position = "fixed";
    body.style.top = `-${scrollY}px`;
    body.style.width = "100%";
    body.style.overflow = "hidden";
    documentRoot.style.overflow = "hidden";
    return () => {
      body.style.position = previous.position;
      body.style.top = previous.top;
      body.style.width = previous.width;
      body.style.overflow = previous.overflow;
      documentRoot.style.overflow = previous.rootOverflow;
      window.scrollTo(0, scrollY);
    };
  }, []);

  return (
    <div
      className={`fixed inset-0 z-[60] flex h-dvh w-screen items-center justify-center bg-black/40 backdrop-blur-sm ${expanded ? "p-0" : "p-0 sm:p-4"}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Master worker output"
        className={`flex max-w-none flex-col overflow-hidden border bg-card text-card-foreground shadow-2xl ${expanded ? "h-full w-full" : "h-dvh w-full sm:h-[90dvh] sm:w-[90vw] sm:rounded-lg"}`}
      >
        <header className="flex items-center justify-between border-b bg-muted/50 px-4 py-3 font-mono text-sm">
          <div>
            <h2 className="font-semibold">Master orchestrator · terminal</h2>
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
        <p className="sr-only" role="status" aria-live="polite">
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
      </section>
    </div>
  );
}
