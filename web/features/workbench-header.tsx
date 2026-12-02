import { Bell, Expand, Moon, Settings2, Sun, Terminal } from "lucide-react";
import { Button } from "../components/ui/button";
import { Badge } from "./status-badge";

export function WorkbenchHeader({
  theme,
  setTheme,
  notifications,
  daemon,
  error,
  contentWidth,
  onContentWidth,
  onOpenConfiguration,
  onOpenTicket,
  onOpenWorkerOutput,
}) {
  return (
    <header className="flex items-center justify-between gap-4 border-b bg-background px-4 py-3 md:px-8">
      <div className="flex items-center gap-3 text-sm font-semibold tracking-tight">
        <span className="grid size-8 place-items-center rounded-md bg-primary text-xs font-bold text-primary-foreground">
          AE
        </span>
        <strong>
          AMPLIFIED ENGINEER <span className="font-normal text-muted-foreground">/ WORKBENCH</span>
        </strong>
      </div>
      <div className="ml-auto flex items-center gap-2">
        <div className="flex shrink-0 items-center gap-2 border-r pr-3">
          <span className="hidden font-mono text-xs text-muted-foreground sm:inline">Worker</span>
          <Badge state={error ? "offline" : daemon.status} />
        </div>
        <nav aria-label="Workbench controls" className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label={contentWidth === "full" ? "Use centered layout" : "Expand to full width"}
            aria-pressed={contentWidth === "full"}
            title={contentWidth === "full" ? "Use centered layout" : "Expand to full width"}
            onClick={onContentWidth}
          >
            <Expand size={17} />
          </Button>
          <details className="relative">
            <summary
              className="flex size-9 cursor-pointer list-none items-center justify-center rounded-md border hover:bg-accent"
              aria-label="Choose theme"
              title="Choose theme"
            >
              {theme === "dark" ? <Moon size={17} /> : <Sun size={17} />}
            </summary>
            <div className="absolute right-0 top-full z-30 mt-1 w-44 rounded-md border bg-popover p-1 shadow-lg">
              {[
                ["system", "System default"],
                ["light", "Light"],
                ["dark", "Dark"],
              ].map(([value, label]) => (
                <button
                  key={value}
                  className="block w-full rounded px-3 py-2 text-left text-sm hover:bg-accent"
                  aria-pressed={theme === value}
                  onClick={(event) => {
                    setTheme(value);
                    event.currentTarget.closest("details")?.removeAttribute("open");
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </details>
          <details className="relative text-sm">
            <summary
              className="inline-flex size-9 cursor-pointer list-none items-center justify-center rounded-md border text-foreground hover:bg-accent"
              aria-label="Notifications"
              title="Notifications"
            >
              <Bell size={17} aria-hidden="true" />
              {notifications.length > 0 && (
                <span className="absolute right-0.5 top-0.5 size-2 rounded-full bg-destructive" />
              )}
              <span className="sr-only">Notifications {notifications.length}</span>
            </summary>
            <div className="absolute right-0 top-full z-30 mt-2 max-h-[65vh] w-[min(360px,88vw)] overflow-auto rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg">
              {!notifications.length && (
                <p className="p-2 text-sm text-muted-foreground">No recent notifications.</p>
              )}
              {notifications.map((n) => (
                <button
                  key={n.id}
                  className="block w-full border-b py-3 text-left text-sm last:border-0 hover:bg-accent"
                  onClick={(event) => {
                    if (n.key !== "Dashboard") onOpenTicket(n.key);
                    event.currentTarget.closest("details")?.removeAttribute("open");
                  }}
                >
                  <strong>{n.key === "Dashboard" ? "Dashboard" : n.key}</strong> ·{" "}
                  {n.kind === "error"
                    ? "Error"
                    : ({
                        question: "Needs your input",
                        "approval-requested": "Plan approval needed",
                        published: "PR updated",
                        "completed-change": "PR ready for review",
                        blocked: "Operator action required",
                      }[n.kind] ?? n.kind)}
                  {n.message && (
                    <span className="mt-1 block text-xs text-muted-foreground">{n.message}</span>
                  )}
                  <small className="mt-1 block text-xs text-muted-foreground">{n.at} UTC</small>
                </button>
              ))}
            </div>
          </details>
          <Button
            variant="outline"
            size="icon"
            aria-label="Open master worker output"
            title="Worker output"
            onClick={(event) => onOpenWorkerOutput(event.currentTarget)}
          >
            <Terminal size={16} />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label="Open configuration"
            title="Configuration"
            onClick={onOpenConfiguration}
          >
            <Settings2 size={17} />
          </Button>
        </nav>
      </div>
    </header>
  );
}
