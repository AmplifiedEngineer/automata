import { Bell, Terminal } from "lucide-react";
import { Button } from "../components/ui/button";
import { Badge } from "./status-badge";

export function WorkbenchHeader({ theme, setTheme, notifications, daemon, error, onOpenTicket, onOpenWorkerOutput }) {
  return       <header className="flex items-center justify-between gap-4 border-b bg-background px-4 py-3 md:px-8">
        <div className="flex items-center gap-3 text-sm font-semibold tracking-tight">
          <span className="grid size-8 place-items-center rounded-md bg-primary text-xs font-bold text-primary-foreground">AE</span>
          <strong>AMPLIFIED ENGINEER <span className="font-normal text-muted-foreground">/ WORKBENCH</span></strong>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">Theme<select className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" aria-label="Theme" value={theme} onChange={e => setTheme(e.target.value)}><option value="system">System default</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
          <details className="relative text-sm">
            <summary className="inline-flex cursor-pointer list-none items-center gap-2 rounded-md border px-3 py-2 text-foreground hover:bg-accent"><Bell size={15} aria-hidden="true"/> Notifications
              {notifications.length ? " (" + notifications.length + ")" : ""}
            </summary>
            <div className="absolute right-0 top-full z-20 mt-2 max-h-[55vh] w-[min(320px,85vw)] overflow-auto rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg">
              {!notifications.length && <p className="p-2 text-sm text-muted-foreground">No recent notifications.</p>}
              {notifications.map((n) => (
                <button
                  key={n.id}
                  className="block w-full border-b py-3 text-left text-sm last:border-0 hover:bg-accent"
                  onClick={(e) => {
                    onOpenTicket(n.key);
                    e.currentTarget.closest("details")?.removeAttribute("open");
                  }}
                >
                  <strong>{n.key}</strong> ·{" "}
                  {
                    {
                      question: "Needs your input",
                      "approval-requested": "Plan approval needed",
                      published: "PR updated",
                      "completed-change": "PR ready for review",
                      error: "Workstream failed",
                      blocked: "Operator action required",
                    }[n.kind]
                  }
                  <small className="mt-1 block text-xs text-muted-foreground">{n.at} UTC</small>
                </button>
              ))}
            </div>
          </details>
          <span className="hidden font-mono text-xs text-muted-foreground sm:inline">Worker</span>
          <Badge state={error ? "offline" : daemon.status} />
          <Button variant="outline" size="sm" onClick={(event) => onOpenWorkerOutput(event.currentTarget)}><Terminal size={14}/>Worker output</Button>
        </div>
      </header>;
}
