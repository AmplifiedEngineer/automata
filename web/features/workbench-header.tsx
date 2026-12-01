import { Bell, Expand, Menu, Moon, Settings2, Sun, Terminal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button";
import { Badge } from "./status-badge";

export function WorkbenchHeader({
  theme,
  setTheme,
  notifications,
  daemon,
  error,
  drawerSide,
  onDrawerSide,
  contentWidth,
  onContentWidth,
  onOpenConfiguration,
  onOpenTicket,
  onOpenWorkerOutput,
}) {
  const [open, setOpen] = useState(false);
  const drawer = useRef<HTMLElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) {
      trigger.current?.focus();
      return;
    }
    const node = drawer.current;
    if (!node) return;
    const focusable = () =>
      Array.from(
        node.querySelectorAll<HTMLElement>("button:not([disabled]),select:not([disabled]),a[href]"),
      );
    focusable()[0]?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      }
      if (event.key === "Tab") {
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
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);
  const menuButton = (
    <Button
      ref={trigger}
      variant="ghost"
      size="icon"
      aria-label="Open settings menu"
      aria-expanded={open}
      onClick={() => setOpen(true)}
    >
      <Menu size={20} />
    </Button>
  );
  return (
    <>
      <header className="flex items-center justify-between gap-4 border-b bg-background px-4 py-3 md:px-8">
        <div className="flex items-center gap-2">
          {drawerSide === "left" && menuButton}
          <div className="flex items-center gap-3 text-sm font-semibold tracking-tight">
            <span className="grid size-8 place-items-center rounded-md bg-primary text-xs font-bold text-primary-foreground">
              AE
            </span>
            <strong>
              AMPLIFIED ENGINEER{" "}
              <span className="font-normal text-muted-foreground">/ WORKBENCH</span>
            </strong>
          </div>
          {drawerSide === "right" && menuButton}
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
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
              className="flex size-9 cursor-pointer list-none items-center justify-center rounded-md hover:bg-accent"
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
          <span className="hidden font-mono text-xs text-muted-foreground sm:inline">Worker</span>
          <Badge state={error ? "offline" : daemon.status} />
          <Button
            variant="outline"
            size="icon"
            aria-label="Open master worker output"
            title="Worker output"
            onClick={(event) => onOpenWorkerOutput(event.currentTarget)}
          >
            <Terminal size={16} />
          </Button>
        </div>
      </header>
      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <aside
            ref={drawer}
            className={`fixed inset-y-0 ${drawerSide === "left" ? "left-0 border-r" : "right-0 border-l"} flex w-[min(360px,92vw)] flex-col gap-5 bg-background p-5 shadow-2xl`}
            role="dialog"
            aria-modal="true"
            aria-label="Workbench settings"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">Workbench menu</h2>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Close settings menu"
                onClick={() => setOpen(false)}
              >
                <X size={18} />
              </Button>
            </div>
            <section className="space-y-3">
              <h3 className="text-sm font-medium text-muted-foreground">Preferences</h3>
              <label className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm">
                <span>Menu position</span>
                <select
                  className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                  aria-label="Menu position"
                  value={drawerSide}
                  onChange={(event) => onDrawerSide(event.target.value)}
                >
                  <option value="left">Left</option>
                  <option value="right">Right</option>
                </select>
              </label>
            </section>
            <section className="space-y-3">
              <h3 className="text-sm font-medium text-muted-foreground">Workbench</h3>
              <Button
                className="w-full justify-start"
                variant="outline"
                onClick={() => {
                  setOpen(false);
                  onOpenConfiguration();
                }}
              >
                <Settings2 size={16} />
                Configuration
              </Button>
              <p className="text-xs leading-5 text-muted-foreground">
                Review and update tracker, project, agent, container, and local storage settings.
              </p>
            </section>
            <p className="mt-auto text-xs text-muted-foreground">
              Changes to runtime configuration take effect after restarting the worker and
              dashboard.
            </p>
          </aside>
        </div>
      )}
    </>
  );
}
