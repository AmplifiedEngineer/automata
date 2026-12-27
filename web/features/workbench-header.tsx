import { useEffect } from "react";
import { Bell, Maximize2, Minimize2, Moon, Settings2, Sun, Terminal } from "lucide-react";
import { Button } from "#/web/components/ui/button";
import { Badge } from "./status-badge";
import type { Notification, Overview } from "./schemas";

type WorkbenchHeaderProps = {
  theme: string;
  setTheme: (theme: string) => void;
  notifications: Notification[];
  daemon: Pick<Overview["daemon"], "status">;
  error: string | null;
  contentWidth: "centered" | "full";
  layoutPending: boolean;
  onContentWidth: () => void;
  onOpenConfiguration: () => void;
  onOpenNotification: (notification: Notification, trigger: HTMLElement) => void;
  onOpenWorkerOutput: (trigger: HTMLElement) => void;
};

const notificationKindLabels: Record<string, string> = {
  question: "Needs your input",
  "approval-requested": "Plan approval needed",
  published: "PR updated",
  "completed-change": "PR ready for review",
  blocked: "Operator action required",
  "dependency-wait": "Waiting on another ticket",
  "dependency-cleared": "Dependency cleared",
};

export function WorkbenchHeader({
  theme,
  setTheme,
  notifications,
  daemon,
  error,
  contentWidth,
  layoutPending,
  onContentWidth,
  onOpenConfiguration,
  onOpenNotification,
  onOpenWorkerOutput,
}: WorkbenchHeaderProps) {
  useEffect(() => {
    const closeMenus = (event: PointerEvent) => {
      document.querySelectorAll<HTMLDetailsElement>("header details[open]").forEach((menu) => {
        if (!(event.target instanceof Node) || !menu.contains(event.target)) menu.open = false;
      });
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape")
        document.querySelectorAll<HTMLDetailsElement>("header details[open]").forEach((menu) => {
          menu.open = false;
        });
    };
    document.addEventListener("pointerdown", closeMenus);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeMenus);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);

  return (
    <header className="flex items-center justify-between gap-4 border-b bg-background px-4 py-3 md:px-8">
      <div className="flex items-center gap-3 text-sm font-semibold tracking-tight">
        <span className="grid size-8 place-items-center rounded-md bg-primary text-xs font-bold text-primary-foreground">
          AE
        </span>
        <strong className="hidden sm:inline">
          AMPLIFIED ENGINEER <span className="font-normal text-muted-foreground">/ WORKBENCH</span>
        </strong>
      </div>
      <div className="ml-auto flex items-center gap-2">
        <div className="hidden shrink-0 items-center gap-2 border-r pr-3 sm:flex">
          <span className="font-mono text-xs text-muted-foreground">Worker</span>
          <Badge state={error ? "offline" : daemon.status} />
        </div>
        <span
          className={
            "mr-1 inline-flex size-2 shrink-0 rounded-full sm:hidden " +
            (error || daemon.status === "offline"
              ? "bg-destructive"
              : daemon.status === "running"
                ? "bg-emerald-500 motion-safe:animate-pulse"
                : "bg-amber-500")
          }
          role="status"
          aria-label={`Worker ${error ? "offline" : daemon.status}`}
          title={`Worker ${error ? "offline" : daemon.status}`}
        />
        <nav aria-label="Workbench controls" className="flex items-center gap-1 sm:gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label={contentWidth === "full" ? "Use centered layout" : "Expand to full width"}
            aria-pressed={contentWidth === "full"}
            disabled={layoutPending}
            title={contentWidth === "full" ? "Use centered layout" : "Expand to full width"}
            onClick={onContentWidth}
          >
            {contentWidth === "full" ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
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
            <div className="absolute right-0 top-full z-30 mt-2 max-h-[65vh] w-[min(360px,88vw)] overflow-x-hidden overflow-y-auto rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg">
              {!notifications.length && (
                <p className="p-2 text-sm text-muted-foreground">No recent notifications.</p>
              )}
              {notifications.map((n) => (
                <button
                  key={n.id}
                  className="flex w-full min-w-0 flex-col items-start overflow-hidden border-b py-3 text-left text-sm last:border-0 hover:bg-accent"
                  onClick={(event) => {
                    event.currentTarget.closest("details")?.removeAttribute("open");
                    onOpenNotification(n, event.currentTarget);
                  }}
                >
                  <span className="w-full min-w-0 truncate font-semibold">{n.key}</span>
                  <span className="w-full min-w-0 truncate text-muted-foreground">
                    {n.kind === "error" ? "Error" : (notificationKindLabels[n.kind] ?? n.kind)}
                  </span>
                  {n.message && (
                    <span className="mt-1 block w-full min-w-0 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {n.message}
                    </span>
                  )}
                  <small className="mt-1 block w-full min-w-0 truncate text-xs text-muted-foreground">
                    {n.at} UTC
                  </small>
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
