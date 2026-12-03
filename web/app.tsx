import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { z } from "zod";
import { Maximize2, Minimize2, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "./components/ui/dialog";
import { WorkbenchHeader } from "./features/workbench-header";
import { WorkstreamBoard } from "./features/workstream-board/board";
import { usePoll } from "./features/queries";
import { Inspector } from "./features/ticket-inspector/inspector";
import { WorkerOutput } from "./features/worker-output";
import { ConfigurationScreen } from "./features/configuration-screen";
import { NotificationDetails } from "./features/notification-details";
import { errorMessage } from "./features/error-message";
import {
  attention,
  clock,
  done,
  isReadyForReview,
  type WorkstreamFilter,
  title,
} from "./features/helpers";
import { overview, type Notification, type WorkItem } from "./features/schemas";
import "./style.css";

async function postControl(path: string, body: object) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.ok) return;
  const payload: unknown = await response.json().catch(() => null);
  const parsed = z.object({ error: z.string().optional() }).passthrough().safeParse(payload);
  throw Error(
    parsed.success
      ? (parsed.data.error ?? "Could not update workstream")
      : "Could not update workstream",
  );
}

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
    [pendingTarget, setPendingTarget] = useState<string | null>(null);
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
  const jobs: WorkItem[] = data?.jobs ?? [],
    daemon = data?.daemon ?? { active: [], queued: [], status: "connecting" };
  const contentWidth = data?.preferences.contentWidth ?? "centered";
  const controlMutation = useMutation({
    mutationFn: ({ path, body }: { path: string; body: object; ticketKey?: string }) =>
      postControl(path, body),
    onSuccess: async (_result, variables) => {
      const invalidations = [queryClient.invalidateQueries({ queryKey: ["/api/overview"] })];
      if (variables.ticketKey)
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: ["/api/tickets/" + variables.ticketKey] }),
        );
      await Promise.all(invalidations);
    },
  });
  const isBacklog = (j: WorkItem) => !done(j) && !j.pr && (j.inBacklog ?? j.queuePriority == null);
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
  useEffect(() => {
    if (selection && !list.some((item) => item.key === selection)) {
      selectionTrigger.current = null;
    }
  }, [list, selection]);
  const selected = selection;
  async function runControl(
    path: string,
    body: object,
    target: string,
    successMessage: string,
    ticketKey?: string,
  ) {
    if (controlMutation.isPending) return;
    setPendingTarget(target);
    try {
      await controlMutation.mutateAsync({ path, body, ticketKey });
      setControlMessage(successMessage);
    } catch (error) {
      setControlMessage(errorMessage(error, "Could not update workstream"));
    } finally {
      setPendingTarget(null);
    }
  }
  async function ticketControl(key: string, kind: string) {
    await runControl(
      "/api/tickets/" + key + "/control",
      { kind, token: crypto.randomUUID() },
      key,
      key + " · " + (kind === "retry" ? "Retry started" : title(kind) + " recorded"),
      key,
    );
  }
  async function globalControl(mode: "running" | "paused" | "stopped") {
    await runControl(
      "/api/workstreams/control",
      { mode },
      "all",
      "All workstreams · " + (mode === "running" ? "Start" : title(mode)),
    );
  }
  async function saveContentWidth(value: "centered" | "full") {
    await runControl(
      "/api/preferences/layout",
      { contentWidth: value },
      "layout",
      "Layout preference saved",
    );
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
    await runControl(
      "/api/queue/reorder",
      { keys: queued.map((j) => j.key) },
      key,
      "Queue order saved",
    );
  }
  async function promoteToQueue(key: string) {
    const keys = [...jobs.filter((j) => isOrdered(j)).map((j) => j.key), key];
    await runControl("/api/queue/reorder", { keys }, key, key + " added to To Do");
  }
  async function removeFromQueue(key: string) {
    await runControl("/api/queue/remove", { key }, key, key + " removed from To Do");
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
        layoutPending={controlMutation.isPending}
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
          "space-y-4 px-4 py-5 md:px-6 md:py-6 xl:px-8"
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
          error={error}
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
          pendingTarget={pendingTarget}
          actionsPending={controlMutation.isPending}
          selection={selection}
          onSelectTicket={(item) => {
            selectionTrigger.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
            select(item.key);
            setInspectorExpanded(false);
            setInspectorOpen(true);
          }}
        />
        <Dialog open={inspectorOpen && Boolean(selected)} onOpenChange={setInspectorOpen}>
          {selected && (
            <DialogContent
              className={inspectorExpanded ? "max-w-none border-0 md:max-w-none" : ""}
              initialFocus={() => dialogRef.current?.querySelector<HTMLElement>("button") ?? null}
              finalFocus={() =>
                selectionTrigger.current?.isConnected
                  ? selectionTrigger.current
                  : document.getElementById("ticket-flow-heading")
              }
            >
              <DialogTitle className="sr-only">Ticket details: {selected}</DialogTitle>
              <section
                ref={dialogRef}
                className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
              >
                <div className="sticky top-0 z-10 flex justify-end gap-2 border-b bg-card/95 px-4 py-3 backdrop-blur">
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
                  className={`min-h-full px-4 pb-6 pt-4 sm:px-6 ${inspectorExpanded ? "sm:px-8" : ""}`}
                >
                  <Inspector key={selected} ticket={selected} expanded={inspectorExpanded} />
                </div>
              </section>
            </DialogContent>
          )}
        </Dialog>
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
