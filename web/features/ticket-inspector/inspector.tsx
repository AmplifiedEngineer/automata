import { useState } from "react";
import { Button } from "#/web/components/ui/button";
import { Card } from "#/web/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/web/components/ui/tabs";
import { Badge } from "#/web/features/status-badge";
import { usePoll } from "#/web/features/queries";
import { Composer } from "./messages";
import { PlanReview, TicketCommentApproval } from "./reviews";
import { TrackerUpdateApproval } from "./tracker-update-approval";
import { clock, elapsed, title } from "#/web/features/helpers";
import { detail } from "#/web/features/schemas";

export function Inspector({ ticket, expanded }: { ticket: string; expanded: boolean }) {
  const { data: d, error } = usePoll("/api/tickets/" + ticket, detail);
  const [tab, setTab] = useState("Activity");
  if (!d)
    return (
      <aside
        className={`flex min-w-0 flex-col gap-4 bg-card text-card-foreground ${expanded ? "min-h-full p-5 sm:p-8" : "rounded-xl border p-4 shadow-sm"}`}
      >
        <p>{error ?? "Loading ticket…"}</p>
      </aside>
    );
  return (
    <aside
      className={`flex min-w-0 flex-col gap-4 bg-card text-card-foreground ${expanded ? "min-h-full p-5 sm:p-8" : "rounded-xl border p-4 shadow-sm"}`}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="font-mono text-xs font-semibold text-primary">{d.key}</span>
        <Badge state={d.stage} />
      </div>
      <h2 className="text-xl font-semibold tracking-tight">{d.summary}</h2>
      <div className="flex flex-wrap gap-3 text-sm font-medium">
        {d.issueUrl && (
          <a
            className="text-primary underline-offset-4 hover:underline"
            href={d.issueUrl}
            target="_blank"
            rel="noreferrer"
          >
            Open issue ↗
          </a>
        )}
        {d.pr && (
          <a
            className="text-primary underline-offset-4 hover:underline"
            href={d.pr.url}
            target="_blank"
            rel="noreferrer"
          >
            PR #{d.pr.number} ↗
          </a>
        )}
      </div>
      <dl className="grid grid-cols-[90px_minmax(0,1fr)] gap-x-3 gap-y-2 border-y py-4 text-sm">
        <dt className="text-muted-foreground">Repository</dt>
        <dd className="m-0 break-all font-mono text-xs">{d.repo}</dd>
        <dt className="text-muted-foreground">
          {d.agentRuns.length ? "Latest agent" : "Default agent"}
        </dt>
        <dd className="m-0">
          {(d.agentRuns[0]?.provider ?? d.provider) === "claude" ? "Claude Code" : "Codex"}
        </dd>
        <dt className="text-muted-foreground">Branch</dt>
        <dd className="m-0 break-all font-mono text-xs">{d.branch}</dd>
        {d.worktree && (
          <>
            <dt className="text-muted-foreground">Worktree</dt>
            <dd className="m-0 break-all font-mono text-xs">{d.worktree}</dd>
          </>
        )}
      </dl>
      {(d.approval || d.questions.length > 0) && (
        <section className="space-y-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-foreground">
          <h3 className="text-sm font-semibold">Needs your input</h3>
          {[d.approval, ...d.questions].filter(Boolean).map((q, i) => (
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed" key={i}>
              {q}
            </p>
          ))}
        </section>
      )}
      {d.pendingTicketComment && (
        <TicketCommentApproval ticket={ticket} action={d.pendingTicketComment} />
      )}
      {d.pendingTrackerUpdates.map((update) => (
        <TrackerUpdateApproval key={update.id} ticket={ticket} update={update} />
      ))}
      {d.checkpoint === "approval" && d.planMarkdown && (
        <PlanReview ticket={ticket} markdown={d.planMarkdown} reviewQueued={!!d.dashboardReview} />
      )}
      {d.blockedReason && (
        <section className="space-y-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-foreground">
          <h3 className="text-sm font-semibold">
            {d.blockedReason.includes("time budget was reached")
              ? "Run budget reached"
              : "Action required before retry"}
          </h3>
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
            {d.blockedReason}
          </p>
          {d.blockedReason.includes("time budget was reached") ? (
            <>
              <p>
                Base budget: {Math.round(d.runBudgets.totalSeconds / 60)} minutes. Added this run:{" "}
                {Math.round(d.runBudgets.extraSeconds / 60)} minutes.
              </p>
              <Button
                onClick={async () => {
                  const r = await fetch("/api/tickets/" + ticket + "/budget", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ seconds: 1800 }),
                  });
                  if (r.ok) location.reload();
                }}
              >
                Add 30 minutes &amp; resume
              </Button>
              {d.blockedReason.includes("older run did not retain") && (
                <p>This earlier run has no saved checkpoint; resuming will restart planning.</p>
              )}
            </>
          ) : (
            <p>
              Resolve the issue described above, then send <code>/retry</code> in Conversation.
            </p>
          )}
        </section>
      )}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Ticket views" className="grid w-full grid-cols-3">
          {["Activity", "Conversation", "Agent output"].map((t) => (
            <TabsTrigger key={t} value={t}>
              {t}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent key={tab} value={tab}>
          {error && <p role="alert">{error}</p>}
          {tab === "Activity" ? (
            <ol className="max-h-[500px] list-none space-y-0 overflow-auto p-0">
              {[
                ...d.events.map((e) => ({
                  id: "event-" + e.id,
                  at: new Date(e.at).getTime(),
                  label: e.kind === "command" ? "Command" : title(e.kind),
                  detail: e.detail,
                  terminal: e.kind === "command" ? e : null,
                })),
                ...d.agentRuns.map((r) => ({
                  id: "run-" + r.id,
                  at: r.started,
                  label:
                    (r.provider === "claude" ? "Claude Code" : "Codex") + " · " + title(r.stage),
                  detail:
                    (r.outcome ?? "Awaiting completion") +
                    (r.ended == null ? "" : " · " + Math.round((r.ended - r.started) / 1000) + "s"),
                  terminal: undefined,
                })),
              ]
                .sort((a, b) => b.at - a.at)
                .map((row) => (
                  <li
                    className="grid grid-cols-[55px_minmax(0,1fr)] gap-3 border-b py-3 text-sm last:border-0"
                    key={row.id}
                  >
                    <time className="font-mono text-xs text-muted-foreground">{clock(row.at)}</time>
                    <div>
                      <strong>{row.label}</strong>
                      {row.terminal ? (
                        <details className="mt-2 overflow-hidden rounded-md border bg-muted text-foreground">
                          <summary className="flex items-center gap-3 p-3 font-mono text-xs">
                            <code className="truncate">{row.terminal.command}</code>
                            <span
                              className={
                                "ml-auto shrink-0 " +
                                (row.terminal.exitCode === 0
                                  ? "text-green-600 dark:text-green-400"
                                  : "text-destructive")
                              }
                            >
                              {row.terminal.exitCode === 0
                                ? "exit 0"
                                : "exit " + row.terminal.exitCode}
                            </span>
                          </summary>
                          <div className="break-all px-3 pb-2 font-mono text-[11px] text-muted-foreground">
                            {row.terminal.cwd}
                          </div>
                          {row.terminal.stdout && (
                            <>
                              <small className="block px-3 pt-2 font-mono text-[10px] uppercase text-muted-foreground">
                                stdout
                              </small>
                              <pre className="max-h-[280px] overflow-auto whitespace-pre-wrap break-words p-3 pt-1 font-mono text-[11px] leading-relaxed">
                                {row.terminal.stdout}
                              </pre>
                            </>
                          )}
                          {row.terminal.stderr && (
                            <>
                              <small className="block px-3 pt-2 font-mono text-[10px] uppercase text-muted-foreground">
                                stderr
                              </small>
                              <pre className="max-h-[280px] overflow-auto whitespace-pre-wrap break-words p-3 pt-1 font-mono text-[11px] leading-relaxed text-destructive">
                                {row.terminal.stderr}
                              </pre>
                            </>
                          )}
                          {!row.terminal.stdout && !row.terminal.stderr && (
                            <pre className="p-3 pt-1 font-mono text-xs">(no output)</pre>
                          )}
                        </details>
                      ) : (
                        row.detail && (
                          <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
                            {row.detail}
                          </p>
                        )
                      )}
                    </div>
                  </li>
                ))}
            </ol>
          ) : tab === "Conversation" ? (
            <>
              <p>
                Checkpoint · {title(d.checkpoint ?? "watching")}
                {d.control.paused ? " · Paused" : ""}
              </p>
              <div className="max-h-[500px] space-y-3 overflow-auto">
                {[
                  ...d.conversation.map((t) => ({
                    id: "old-" + t.id,
                    at: t.at,
                    label: "Question",
                    text: t.question,
                    reply: t.answer,
                    files: [],
                  })),
                  ...d.messages.map((m) => ({
                    id: "msg-" + m.id,
                    at: m.at,
                    label: title(m.kind) + " · " + m.status,
                    text: m.text,
                    reply: m.reply,
                    files: m.files,
                  })),
                ]
                  .sort((a, b) => a.at.localeCompare(b.at))
                  .map((m) => (
                    <article className="space-y-2 border-b pb-3 last:border-0" key={m.id}>
                      <small className="text-xs text-muted-foreground">
                        {m.label} · {m.at} UTC
                      </small>
                      {m.text && (
                        <p className="whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-sm leading-relaxed">
                          <b>You</b> · {m.text}
                        </p>
                      )}
                      {m.files.map((f, i) => (
                        <small className="block text-xs text-muted-foreground" key={i}>
                          {f.name} ({Math.ceil(f.size / 1024)} KiB){" "}
                        </small>
                      ))}
                      {m.reply && (
                        <p className="whitespace-pre-wrap break-words rounded-md bg-accent p-3 text-sm leading-relaxed">
                          <b>Agent</b> · {m.reply}
                        </p>
                      )}
                    </article>
                  ))}
              </div>
              <Composer ticket={ticket} closed={d.stage === "closed"} />
            </>
          ) : (
            <section aria-label="Agent output" className="max-h-[65vh] space-y-4 overflow-auto">
              {d.agentRuns.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No agent runs recorded for this ticket yet.
                </p>
              ) : (
                d.agentRuns.map((run) => {
                  const runtime = Math.max(0, (run.ended ?? Date.now()) - run.started),
                    budget = run.budgetMs ?? 0,
                    budgetPercent = budget
                      ? Math.min(100, Math.round((runtime / budget) * 100))
                      : 0,
                    responseBytes =
                      run.output == null
                        ? null
                        : new TextEncoder().encode(JSON.stringify(run.output)).length;
                  return (
                    <article
                      aria-label={`${title(run.stage)} agent transcript`}
                      className="overflow-hidden rounded-md border bg-card text-card-foreground"
                      key={run.id}
                    >
                      <header className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/50 px-3 py-2 font-mono text-xs">
                        <div className="flex items-center gap-2">
                          <span
                            aria-hidden="true"
                            className={`size-2 rounded-full ${run.ended == null ? "motion-safe:animate-pulse bg-amber-500" : run.outcome === "failed" ? "bg-destructive" : "bg-green-600 dark:bg-green-400"}`}
                          />
                          <h3 className="font-semibold">
                            {run.provider === "claude" ? "claude" : "codex"} · {run.stage}
                          </h3>
                        </div>
                        <span className="text-muted-foreground">
                          {run.ended == null ? (
                            <span role="status" aria-live="polite">
                              RUNNING · waiting for response
                            </span>
                          ) : (
                            `${(run.outcome ?? "completed").toUpperCase()} · ${clock(run.ended)}`
                          )}
                        </span>
                      </header>
                      <div className="space-y-3 p-3 font-mono text-xs leading-relaxed">
                        <p className="text-muted-foreground">
                          $ agent run #{run.id} · started {clock(run.started)}
                        </p>
                        <section
                          aria-label={
                            run.stage === "implement" ? "Build metrics" : "Agent run metrics"
                          }
                          className="space-y-2 rounded border bg-muted/50 p-2"
                        >
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                            <div>
                              <span className="block text-muted-foreground">Elapsed</span>
                              <strong>{elapsed(runtime)}</strong>
                            </div>
                            <div>
                              <span className="block text-muted-foreground">Stage budget</span>
                              <strong>{budget ? elapsed(budget) : "Not recorded"}</strong>
                            </div>
                            <div>
                              <span className="block text-muted-foreground">Response size</span>
                              <strong>
                                {responseBytes == null
                                  ? "Pending"
                                  : `${responseBytes.toLocaleString()} bytes`}
                              </strong>
                            </div>
                          </div>
                          {budget > 0 && (
                            <div
                              role="progressbar"
                              aria-label="Stage budget used"
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={budgetPercent}
                              className="h-1 overflow-hidden rounded bg-muted"
                            >
                              <div
                                className={`h-full bg-primary ${run.ended == null ? "motion-safe:animate-pulse" : ""}`}
                                style={{ width: budgetPercent + "%" }}
                              />
                            </div>
                          )}
                        </section>
                        {run.skillTrace.skills.length > 0 && (
                          <details className="rounded border">
                            <summary className="cursor-pointer px-2 py-1.5 text-foreground">
                              $ skills and guides supplied ({run.skillTrace.skills.length} skills,{" "}
                              {run.skillTrace.guides.length} guides)
                            </summary>
                            <div className="grid gap-3 border-t p-2 sm:grid-cols-2">
                              <div>
                                <h4 className="text-muted-foreground">Skills</h4>
                                <ul className="mt-1 list-inside list-disc">
                                  {run.skillTrace.skills.map((skill) => (
                                    <li className="break-all" key={skill}>
                                      {skill}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                              <div>
                                <h4 className="text-muted-foreground">Guides</h4>
                                <ul className="mt-1 list-inside list-disc">
                                  {run.skillTrace.guides.map((guide) => (
                                    <li className="break-all" key={guide}>
                                      {guide}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            </div>
                          </details>
                        )}
                        {run.stream && (
                          <div>
                            <p className="mb-1 text-primary">$ live agent output</p>
                            <pre
                              aria-live="polite"
                              className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded border bg-muted p-3 text-foreground"
                            >
                              {run.stream}
                            </pre>
                          </div>
                        )}
                        {run.ended == null && !run.stream && (
                          <p
                            role="status"
                            aria-live="polite"
                            className="text-amber-700 dark:text-amber-400"
                          >
                            Agent process is running. Waiting for output.
                          </p>
                        )}
                        {run.ended != null && run.output == null && !run.stream && (
                          <p className="text-muted-foreground">
                            No output was captured for this run.
                          </p>
                        )}
                        {run.output != null && (
                          <div>
                            <p className="mb-1 text-green-700 dark:text-green-400">
                              $ structured agent response
                            </p>
                            <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded border bg-muted p-3 text-foreground">
                              {JSON.stringify(run.output, null, 2)}
                            </pre>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })
              )}
            </section>
          )}
        </TabsContent>
      </Tabs>
    </aside>
  );
}
