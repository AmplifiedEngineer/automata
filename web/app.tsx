import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { Maximize2, Minimize2, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { WorkbenchHeader } from "./features/workbench-header";
import { WorkstreamBoard } from "./features/workstream-board";
import { usePoll } from "./features/data";
import { Inspector } from "./features/ticket-inspector";
import { WorkerOutput } from "./features/worker-output";
import { ConfigurationScreen } from "./features/configuration-screen";
import { NotificationDetails } from "./features/notification-details";
import { errorMessage } from "./features/error-message";
import {
  attention,
  clock,
  done,
  isReadyForReview,
  overview,
  title,
  type Notification,
  type WorkItem,
  type WorkstreamFilter,
} from "./features/model";
import "./style.css";

function App() {
  const queryClient = useQueryClient();
  const { data, error } = usePoll("/api/overview", overview);
  const [theme, setTheme] = useState(
    () => localStorage.getItem("ae-theme") || localStorage.getItem("ae-setup-theme") || "system",
  );
  useEffect(() => {
    const root = document.documentElement,
      media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      root.dataset.theme = theme;
      root.classList.toggle("dark", theme === "dark" || (theme === "system" && media.matches));
    };
    sync();
    localStorage.setItem("ae-theme", theme);
    if (theme === "system") {
      media.addEventListener("change", sync);
      return () => media.removeEventListener("change", sync);
    }
  }, [theme]);
  const [filter, setFilter] = useState<WorkstreamFilter>("All"),
    [search, searchFor] = useState(""),
    [selection, select] = useState<string | null>(null),
    [inspectorOpen, setInspectorOpen] = useState(false),
    [workerOutputOpen, setWorkerOutputOpen] = useState(false),
    [configurationOpen, setConfigurationOpen] = useState(false),
    [selectedNotification, setSelectedNotification] = useState<Notification | null>(null),
    [inspectorExpanded, setInspectorExpanded] = useState(false),
    [controlMessage, setControlMessage] = useState(""),
    [contentWidth, setContentWidth] = useState<"centered" | "full">("centered");
  const dialogRef = useRef<HTMLElement | null>(null);
  const selectionTrigger = useRef<HTMLElement | null>(null);
  const workerOutputTrigger = useRef<HTMLElement | null>(null);
  const notificationTrigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!workerOutputOpen) workerOutputTrigger.current?.focus();
  }, [workerOutputOpen]);
  useEffect(() => {
    if (!selectedNotification) {
      notificationTrigger.current?.focus();
      notificationTrigger.current = null;
    }
  }, [selectedNotification]);
  useEffect(() => {
    if (!inspectorOpen) return;
    const body = document.body;
    const root = document.documentElement;
    const scrollY = window.scrollY;
    const bodyStyles = {
      position: body.style.position,
      top: body.style.top,
      width: body.style.width,
      overflow: body.style.overflow,
    };
    const rootOverflow = root.style.overflow;
    body.style.position = "fixed";
    body.style.top = `-${scrollY}px`;
    body.style.width = "100%";
    body.style.overflow = "hidden";
    root.style.overflow = "hidden";
    return () => {
      body.style.position = bodyStyles.position;
      body.style.top = bodyStyles.top;
      body.style.width = bodyStyles.width;
      body.style.overflow = bodyStyles.overflow;
      root.style.overflow = rootOverflow;
      window.scrollTo(0, scrollY);
    };
  }, [inspectorOpen]);
  useEffect(() => {
    if (!inspectorOpen) {
      selectionTrigger.current?.focus();
      return;
    }
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = () =>
      Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])',
        ),
      );
    focusable()[0]?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setInspectorOpen(false);
      }
      if (event.key === "Tab") {
        const items = focusable();
        if (!items.length) return;
        const first = items[0],
          last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Node && !dialog.contains(event.target)) focusable()[0]?.focus();
    };
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [inspectorOpen]);
  const jobs: WorkItem[] = data?.jobs ?? [],
    daemon = data?.daemon ?? { active: [], queued: [], status: "connecting" };
  useEffect(() => {
    if (data) {
      setContentWidth(data.preferences.contentWidth);
    }
  }, [data?.preferences.contentWidth]);
  const isBacklog = (j: WorkItem) =>
    !done(j) &&
    !j.pr &&
    j.queuePriority == null &&
    (j.trackerEligible === undefined
      ? !!j.trackerStatus && j.trackerStatus !== data?.activeStatus
      : !j.trackerEligible);
  const isOrdered = (j: WorkItem) => !done(j) && !isBacklog(j) && j.stage === "queued";
  const isInProgress = (j: WorkItem) => !done(j) && !isBacklog(j) && !isOrdered(j);
  const list = jobs
    .filter((j) => !done(j))
    .filter((j) => {
      const matchesFilter =
        filter === "All" ||
        (filter === "Active" && (isOrdered(j) || isInProgress(j))) ||
        (filter === "Attention" && attention(j)) ||
        (filter === "Ready for review" && isReadyForReview(j));
      return (
        matchesFilter &&
        [j.key, j.repo, j.summary].join(" ").toLowerCase().includes(search.toLowerCase())
      );
    });
  const selected = list.some((j) => j.key === selection) ? selection : null;
  async function ticketControl(key: string, kind: string) {
    try {
      const r = await fetch("/api/tickets/" + key + "/control", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, token: crypto.randomUUID() }),
      });
      if (!r.ok) throw Error((await r.json()).error ?? "Could not update workstream");
      void queryClient.invalidateQueries({ queryKey: ["/api/overview"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/tickets/" + key] });
      setControlMessage(
        key + " · " + (kind === "retry" ? "Retry started" : title(kind) + " recorded"),
      );
    } catch (e) {
      setControlMessage(errorMessage(e, "Could not update workstream"));
    }
  }
  async function globalControl(mode: "running" | "paused" | "stopped") {
    try {
      const r = await fetch("/api/workstreams/control", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      if (!r.ok) throw Error((await r.json()).error ?? "Could not update all workstreams");
      void queryClient.invalidateQueries({ queryKey: ["/api/overview"] });
      setControlMessage("All workstreams · " + (mode === "running" ? "Start" : title(mode)));
    } catch (e) {
      setControlMessage(errorMessage(e, "Could not update all workstreams"));
    }
  }
  async function saveContentWidth(value: "centered" | "full") {
    try {
      const response = await fetch("/api/preferences/layout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contentWidth: value }),
      });
      if (!response.ok)
        throw Error((await response.json()).error ?? "Could not save layout preference");
      void queryClient.invalidateQueries({ queryKey: ["/api/overview"] });
      setContentWidth(value);
    } catch (error) {
      setControlMessage(errorMessage(error, "Could not save layout preference"));
    }
  }
  const notifications = [
    ...(data?.notifications ?? []),
    ...(error
      ? [
          {
            id: -1,
            key: "Dashboard",
            kind: "error",
            at: new Date().toISOString(),
            message: error,
            details: { message: error },
          },
        ]
      : []),
    ...(daemon.error && !error
      ? [
          {
            id: -2,
            key: "Dashboard",
            kind: "error",
            at: new Date().toISOString(),
            message: daemon.error,
            details: { message: daemon.error },
          },
        ]
      : []),
  ];
  async function moveQueued(key: string, direction: number) {
    const queued = jobs.filter((j) => isOrdered(j));
    const index = queued.findIndex((j) => j.key === key),
      target = Math.max(0, Math.min(queued.length - 1, index + direction));
    if (index < 0 || target === index) return;
    [queued[index], queued[target]] = [queued[target], queued[index]];
    try {
      const r = await fetch("/api/queue/reorder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keys: queued.map((j) => j.key) }),
      });
      if (!r.ok) throw Error((await r.json()).error ?? "Could not reorder the queue");
      void queryClient.invalidateQueries({ queryKey: ["/api/overview"] });
      setControlMessage("Queue order saved");
    } catch (e) {
      setControlMessage(errorMessage(e, "Could not reorder the queue"));
    }
  }
  async function promoteToQueue(key: string) {
    const keys = [...jobs.filter((j) => isOrdered(j)).map((j) => j.key), key];
    try {
      const r = await fetch("/api/queue/reorder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keys }),
      });
      if (!r.ok) throw Error((await r.json()).error ?? "Could not promote the ticket");
      void queryClient.invalidateQueries({ queryKey: ["/api/overview"] });
      setControlMessage(key + " added to To Do");
    } catch (e) {
      setControlMessage(errorMessage(e, "Could not promote the ticket"));
    }
  }
  async function removeFromQueue(key: string) {
    try {
      const response = await fetch("/api/queue/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key }),
      });
      if (!response.ok)
        throw Error((await response.json()).error ?? "Could not remove the ticket from To Do");
      void queryClient.invalidateQueries({ queryKey: ["/api/overview"] });
      setControlMessage(key + " removed from To Do");
    } catch (error) {
      setControlMessage(errorMessage(error, "Could not remove the ticket from To Do"));
    }
  }
  return (
    <>
      <WorkbenchHeader
        theme={theme}
        setTheme={setTheme}
        notifications={notifications}
        daemon={daemon}
        error={error}
        contentWidth={contentWidth}
        onContentWidth={() => saveContentWidth(contentWidth === "centered" ? "full" : "centered")}
        onOpenConfiguration={() => setConfigurationOpen(true)}
        onOpenNotification={(notification, trigger) => {
          notificationTrigger.current = trigger;
          setSelectedNotification(notification);
        }}
        onOpenWorkerOutput={(trigger) => {
          workerOutputTrigger.current = trigger;
          setWorkerOutputOpen(true);
        }}
      />
      <main
        className={
          (contentWidth === "centered" ? "mx-auto w-full max-w-7xl " : "w-full ") +
          "space-y-6 px-4 py-6 md:px-6 md:py-8 xl:px-8"
        }
      >
        {(error || daemon.status === "retrying" || daemon.status === "needs-attention") && (
          <div
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
          >
            {error ?? daemon.error ?? "Retrying connection to the issue tracker."}
          </div>
        )}
        <WorkstreamBoard
          jobs={jobs}
          list={list}
          data={data}
          daemon={daemon}
          isBacklog={isBacklog}
          isOrdered={isOrdered}
          isInProgress={isInProgress}
          isReadyForReview={isReadyForReview}
          attention={attention}
          filter={filter}
          onFilterChange={(next) => {
            setFilter(next);
            select(null);
            setInspectorOpen(false);
          }}
          search={search}
          searchFor={searchFor}
          controlMessage={controlMessage}
          globalControl={globalControl}
          moveQueued={moveQueued}
          promoteToQueue={promoteToQueue}
          removeFromQueue={removeFromQueue}
          ticketControl={ticketControl}
          selection={selection}
          onSelectTicket={(item) => {
            selectionTrigger.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
            select(item.key);
            setInspectorExpanded(false);
            setInspectorOpen(true);
          }}
        />
        {inspectorOpen && selected && (
          <div
            className={`fixed inset-0 z-50 flex h-dvh w-screen items-center justify-center overflow-hidden overscroll-none bg-black/40 backdrop-blur-sm ${inspectorExpanded ? "p-0" : "p-0 sm:p-4"}`}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setInspectorOpen(false);
            }}
          >
            <section
              ref={dialogRef}
              className={`relative ${inspectorExpanded ? "h-full w-full bg-card" : "h-dvh w-full bg-background sm:h-[90dvh] sm:w-[90vw] sm:rounded-lg"} overflow-y-auto overscroll-contain border shadow-2xl`}
              role="dialog"
              aria-modal="true"
              aria-label={"Ticket details: " + selected}
            >
              <div className="absolute right-3 top-3 flex gap-2">
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label={
                    inspectorExpanded
                      ? "Restore ticket panel size"
                      : "Expand ticket panel to full screen"
                  }
                  aria-pressed={inspectorExpanded}
                  onClick={() => setInspectorExpanded((expanded) => !expanded)}
                >
                  {inspectorExpanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
                </Button>
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label="Close ticket details"
                  onClick={() => setInspectorOpen(false)}
                >
                  <X size={18} />
                </Button>
              </div>
              <div
                className={`min-h-full ${inspectorExpanded ? "px-5 pb-6 pt-14 sm:px-8" : "px-5 pb-6 pt-14 max-sm:px-3"}`}
              >
                <Inspector key={selected} ticket={selected} expanded={inspectorExpanded} />
              </div>
            </section>
          </div>
        )}
        <footer className="text-xs text-muted-foreground">
          Last successful poll <time className="ml-1 font-mono">{clock(daemon.lastPoll)}</time>
        </footer>
      </main>
      {workerOutputOpen && <WorkerOutput onClose={() => setWorkerOutputOpen(false)} />}
      {selectedNotification && (
        <NotificationDetails
          notification={selectedNotification}
          onClose={() => setSelectedNotification(null)}
          onOpenTicket={(key) => {
            notificationTrigger.current = null;
            setSelectedNotification(null);
            setFilter("All");
            searchFor("");
            select(key);
            setInspectorExpanded(false);
            setInspectorOpen(true);
          }}
        />
      )}
      {configurationOpen && <ConfigurationScreen onClose={() => setConfigurationOpen(false)} />}
    </>
  );
}
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    },
  },
});

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Dashboard root element is missing");

createRoot(rootElement).render(
  <QueryClientProvider client={queryClient}>
    <App />
  </QueryClientProvider>,
);
