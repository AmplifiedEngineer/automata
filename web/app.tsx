import {Button} from "./components/ui/button";
import {Tabs,TabsList,TabsTrigger,TabsContent} from "./components/ui/tabs";
import {Input} from "./components/ui/input";
import {Textarea} from "./components/ui/textarea";
import {Card} from "./components/ui/card";
import {Activity,ListTodo,CircleAlert,CheckCircle2,Bell,Search,X,ArrowUpRight,Play,Pause,Square,ChevronUp,ChevronDown} from "lucide-react";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import "./style.css";

const title = (s) => s.replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase());
const clock = (s: string | number | null) =>
  s ? new Date(s).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—";
const job = z.object({
  key: z.string(),
  summary: z.string(),
  repo: z.string(),
  stage: z.string(),
  trackerStatus: z.string().nullable().optional(),
  trackerEligible: z.boolean().optional(),
  inQueue: z.boolean().optional(),
  inBacklog: z.boolean().optional(),
  checkpoint: z.string().nullable().optional(),
  assignedToMe: z.boolean().optional(),
  queuePriority: z.number().nullable().optional(),
  paused: z.boolean().optional(),
  stopped: z.boolean().optional(),
  issueUrl: z.url({ protocol: /^https$/ }).nullish(),
  pr: z.object({ number: z.number(), url: z.url({ protocol: /^https$/ }) }).nullable(),
});
const overview = z.object({
  tenant: z.string(),
  tracker: z.string(),
  activeStatus: z.string(),
  capacity: z.number(),
  checkCapacity: z.number(),
  globalMode: z.enum(["running", "paused", "stopped"]),
  daemon: z.object({
    status: z.string(),
    error: z.string().nullish(),
    lastPoll: z.number().nullish(),
    active: z.array(z.string()),
    queued: z.array(z.string()),
    checks: z.object({ active: z.number(), waiting: z.number(), capacity: z.number() }).optional(),
  }),
  notifications: z.array(
    z.object({ id: z.number(), key: z.string(), kind: z.string(), at: z.string() }),
  ),
  jobs: z.array(job),
});
const operatorState = z.object({
  paused: z.boolean(),
  stopped: z.boolean(),
  revision: z.number(),
  retryRevision: z.number(),
  notes: z.array(
    z.object({ id: z.number(), kind: z.enum(["context", "request"]), body: z.string() }),
  ),
});
const queuedMessage=z.object({id:z.number(),at:z.string(),kind:z.string(),text:z.string(),status:z.string(),reply:z.string().nullable(),files:z.array(z.object({name:z.string(),type:z.string(),size:z.number()}))});
const detail = job.extend({messages:z.array(queuedMessage),
  blockedReason: z.string().nullable(),
  runBudgets: z.object({ stageSeconds: z.record(z.string(), z.number()).optional(), totalSeconds: z.number(), extraSeconds: z.number() }),
  conversation: z.array(
    z.object({ id: z.number(), at: z.string(), question: z.string(), answer: z.string() }),
  ),
  agentRuns: z.array(
    z.object({
      id: z.number(),
      stage: z.string(),
      provider: z.string(),
      started: z.number(),
      ended: z.number().nullable(),
      outcome: z.string().nullable(),
    }),
  ),
  control: operatorState,
  checkpoint: z.string().nullable(),
  provider: z.string(),
  branch: z.string(),
  worktree: z.string().nullable(),
  questions: z.array(z.string()),
  approval: z.string().nullish(),
  events: z.array(
    z.object({ at: z.string(), kind: z.string(), id: z.number(), detail: z.string().nullish(), command:z.string().nullish(), exitCode:z.number().nullable().nullish(), stdout:z.string().nullable().nullish(), stderr:z.string().nullable().nullish(), cwd:z.string().nullable().nullish() }),
  ),
});
const attention = (j) => ["waiting", "retrying", "blocked", "paused", "operator-paused", "stopped"].includes(j.stage);
const done = (j) => ["done", "closed"].includes(j.stage);
const filterNames = ["All", "Active", "Attention", "Done"];
function progressIndex(j) {
  const phase = j.checkpoint ?? (j.stage === "review" ? "receipt" : j.stage);
  return ({ running: 0, plan: 0, approval: 0, build: 1, checks: 2, review: 2, publish: 3, receipt: 3, closed: 4 })[phase] ?? -1;
}
function WorkCard({ item, selected, onSelect, onControl, onMove }) {
  const progress = progressIndex(item);
  const current = attention(item) ? (item.checkpoint ? title(item.checkpoint) : title(item.stage)) : title(item.checkpoint ?? item.stage);
  const isClosed = item.stage === "closed" || item.stage === "done";
  return <Card className={"gap-3 p-3 py-3 transition-colors hover:border-ring " + (selected ? "border-primary ring-2 ring-primary/20" : "")}>
    <button className="card-select grid w-full gap-2 border-0 bg-transparent p-0 text-left text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" onClick={onSelect} aria-label={item.key + ": " + item.summary + ", " + current} aria-pressed={selected}>
      <span className="card-top flex w-full items-center justify-between gap-2"><span className="mono key">{item.key}</span><Badge state={item.stage}/></span>
      <strong className="card-title line-clamp-3 text-sm font-semibold leading-5">{item.summary}</strong>
      <span className="card-repo truncate text-xs text-muted-foreground">{item.repo}</span>
      <span className="progress-steps grid grid-cols-4 gap-1" aria-label={progress < 0 ? "Not started" : "Workflow progress: " + current}>
        {["Plan", "Build", "Verify", "PR"].map((step, index) => <span key={step} className={"flex min-w-0 items-center gap-1 whitespace-nowrap text-[10px] " + (index < progress ? "text-primary" : index === progress ? "text-primary font-medium" : "text-muted-foreground")}><i className={"h-1.5 w-1.5 shrink-0 rounded-full " + (index < progress || index === progress ? "bg-primary" : "bg-border")}/>{step}</span>)}
      </span>
      <span className="card-bottom flex items-center justify-between gap-2 border-t border-border pt-2 text-xs text-muted-foreground"><span>{current}</span>{item.pr && <span className="inline-flex items-center gap-1 text-primary">PR #{item.pr.number} <ArrowUpRight size={12}/></span>}</span>
    </button>
    {!isClosed && !item.inBacklog && <div className="card-actions flex items-center gap-1 border-t border-border pt-2" aria-label={"Controls for " + item.key}>
      <Button variant="ghost" size="xs" title="Start or resume" aria-label="Start or resume workstream" disabled={!item.paused && !item.stopped && item.stage !== "blocked" && item.stage !== "queued"} onClick={() => onControl(item.stage === "blocked" ? "retry" : "start")}><Play/><span>Start</span></Button>
      <Button variant="ghost" size="xs" title="Pause at the next safe checkpoint" aria-label="Pause workstream" disabled={item.paused || item.stopped} onClick={() => onControl("pause")}><Pause/><span>Pause</span></Button>
      <Button variant="ghost" size="xs" title="Stop and preserve the checkpoint" aria-label="Stop workstream" disabled={item.stopped} onClick={() => onControl("stop")}><Square/><span>Stop</span></Button>
      {item.inQueue && <span className="move-actions ml-auto flex items-center gap-1"><Button variant="ghost" size="icon-xs" title="Move earlier in queue" aria-label="Move ticket earlier in queue" onClick={() => onMove(-1)}><ChevronUp/></Button><Button variant="ghost" size="icon-xs" title="Move later in queue" aria-label="Move ticket later in queue" onClick={() => onMove(1)}><ChevronDown/></Button></span>}
    </div>}
  </Card>;
}
async function get<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
  const r = await fetch(path, { signal });
  if (!r.ok) throw Error("Dashboard data unavailable");
  return schema.parse(await r.json());
}
function usePoll<T>(path: string, schema: z.ZodType<T>) {
  const [state, set] = useState<{ path: string; data: T | null; error: string | null }>({
    path,
    data: null,
    error: null,
  });
  useEffect(() => {
    if (!path) return;
    let live = true,
      timer;
    const ctrl = new AbortController();
    const run = async () => {
      try {
        const data = await get(path, schema, ctrl.signal);
        if (live) set({ path, data, error: null });
      } catch {
        if (live)
          set((old) => ({
            path,
            data: old.path === path ? old.data : null,
            error: "Connection lost. Retrying…",
          }));
      } finally {
        if (live) timer = setTimeout(run, 3000);
      }
    };
    run();
    return () => {
      live = false;
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [path, schema]);
  return state.path === path ? state : { data: null, error: null };
}
function Badge({ state }: { state: string }) {
  const needsAttention = ["waiting", "retrying", "blocked", "paused", "operator-paused", "stopped"].includes(state);
  return (
    <span className={"badge " + (needsAttention ? "needs-attention" : state)}>
      <i />
      {needsAttention ? "Needs attention" : state === "running" ? "Running" : title(state)}
    </span>
  );
}
function Composer({ticket,closed}:{ticket:string;closed:boolean}){
  const [kind,setKind]=useState(closed?'ask':'request'),[text,setText]=useState(''),[files,setFiles]=useState<File[]>([]),[busy,setBusy]=useState(false),[feedback,setFeedback]=useState('');
  const token=React.useRef(crypto.randomUUID());
  function change(){token.current=crypto.randomUUID();setFeedback('');}
  function attach(incoming:File[]){const all=[...files,...incoming];if(all.length>8||all.reduce((n,f)=>n+f.size,0)>8*1024*1024){setFeedback('Attach up to eight files totalling 8 MiB.');return;}change();setFiles(all);}
  async function send(e){e.preventDefault();if(busy)return;
    const command=text.trim().match(/^\/(start|pause|resume|stop|retry)$/)?.[1]??kind;
    const control=['start','pause','resume','stop','retry'].includes(command);
    if(control&&files.length){setFeedback('Remove attachments before pausing or resuming.');return;}
    setBusy(true);try{
      const uploads=await Promise.all(files.map(async f=>({name:f.name,type:f.type,base64:await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(Error('Could not read '+f.name));reader.readAsDataURL(f);})})));
      const r=await fetch('/api/tickets/'+ticket+'/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:token.current,kind:command,text:control?'':text,files:uploads})});
      if(!r.ok)throw Error((await r.json()).error);change();setText('');setFiles([]);setFeedback(command==='ask'?'Question queued.':command==='retry'?'Retry requested.':control?'Control recorded.':'Direction recorded.');
    }catch(err){setFeedback(err.message);}finally{setBusy(false);}
  }
  return <form onSubmit={send}><fieldset disabled={busy}><label>Message intent <select value={kind} onChange={e=>{change();setKind(e.target.value);}}>{!closed&&<><option value="request">Steer the work</option><option value="context">Add context</option></>}<option value="ask">Ask a question</option></select></label>
    <Textarea aria-label="Message" placeholder="Write a message, paste a file, or type /start, /pause, /stop or /retry…" value={text} maxLength={4000} onChange={e=>{change();setText(e.target.value);}} onPaste={e=>{const items=Array.from(e.clipboardData.files);if(items.length){e.preventDefault();attach(items);}}}/>
    <label>Attach files <input type="file" multiple onChange={e=>{attach(Array.from(e.target.files??[]));e.target.value='';}}/></label>
    {files.map((f,i)=><button type="button" key={i} onClick={()=>{change();setFiles(files.filter((_,n)=>n!==i));}}>{f.name} ×</button>)}
    <Button disabled={busy||(!text.trim()&&!files.length)}>Send message</Button></fieldset>
    <p role="status">{feedback}</p></form>;
}
function Inspector({ ticket }: { ticket: string }) {
  const { data: d, error } = usePoll("/api/tickets/" + ticket, detail);
  const [tab,setTab]=useState("Activity");
  if (!d)
    return (
      <aside className="panel inspector">
        <p>{error ?? "Loading ticket…"}</p>
      </aside>
    );
  return (
    <aside className="panel inspector">
      <div className="row">
        <span className="mono key">{d.key}</span>
        <Badge state={d.stage} />
      </div>
      <h2>{d.summary}</h2>
      <div className="links">
        {d.issueUrl && (
          <a href={d.issueUrl} target="_blank" rel="noreferrer">
            Open issue ↗
          </a>
        )}
        {d.pr && (
          <a href={d.pr.url} target="_blank" rel="noreferrer">
            PR #{d.pr.number} ↗
          </a>
        )}
      </div>
      <dl>
        <dt>Repository</dt>
        <dd>{d.repo}</dd>
        <dt>{d.agentRuns.length?"Latest agent":"Default agent"}</dt>
        <dd>{(d.agentRuns[0]?.provider??d.provider) === "claude" ? "Claude Code" : "Codex"}</dd>
        <dt>Branch</dt>
        <dd>{d.branch}</dd>
        {d.worktree && (
          <>
            <dt>Worktree</dt>
            <dd>{d.worktree}</dd>
          </>
        )}
      </dl>
      {(d.approval || d.questions.length > 0) && (
        <section className="question">
          <h3>Needs your input</h3>
          {[d.approval, ...d.questions].filter(Boolean).map((q, i) => (
            <p key={i}>{q}</p>
          ))}
        </section>
      )}
      {d.blockedReason && <section className="question blocked-notice"><h3>{d.blockedReason.includes("time budget was reached") ? "Run budget reached" : "Action required before retry"}</h3><p>{d.blockedReason}</p>{d.blockedReason.includes("time budget was reached") ? <><p>Base budget: {Math.round(d.runBudgets.totalSeconds/60)} minutes. Added this run: {Math.round(d.runBudgets.extraSeconds/60)} minutes.</p><Button onClick={async()=>{const r=await fetch('/api/tickets/'+ticket+'/budget',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({seconds:1800})});if(r.ok)location.reload();}}>Add 30 minutes &amp; resume</Button>{d.blockedReason.includes("older run did not retain")&&<p>This earlier run has no saved checkpoint; resuming will restart planning.</p>}</> : <p>Resolve the issue described above, then send <code>/retry</code> in Conversation.</p>}</section>}
      <Tabs value={tab} onValueChange={setTab}><TabsList aria-label="Ticket views" className="ticket-tabs">
        {["Activity","Conversation"].map(t=><TabsTrigger key={t} value={t}>{t}</TabsTrigger>)}
      </TabsList><TabsContent key={tab} value={tab}>
      {error && <p role="alert">{error}</p>}
      {tab==="Activity"?<ol className="timeline">{[
        ...d.events.map(e=>({id:'event-'+e.id,at:new Date(e.at).getTime(),label:e.kind==='command'?'Command':title(e.kind),detail:e.detail,terminal:e.kind==='command'?e:null})),
        ...d.agentRuns.map(r=>({id:'run-'+r.id,at:r.started,label:(r.provider==='claude'?'Claude Code':'Codex')+' · '+title(r.stage),detail:(r.outcome??'Awaiting completion')+(r.ended==null?'':' · '+Math.round((r.ended-r.started)/1000)+'s')}))
      ].sort((a,b)=>b.at-a.at).map(row=><li key={row.id}><time>{clock(row.at)}</time><div><strong>{row.label}</strong>{row.terminal?<details className="terminal"><summary><code>{row.terminal.command}</code><span className={row.terminal.exitCode===0?'terminal-ok':'terminal-failed'}>{row.terminal.exitCode===0?'exit 0':'exit '+row.terminal.exitCode}</span></summary><div className="terminal-meta">{row.terminal.cwd}</div>{row.terminal.stdout&&<><small>stdout</small><pre>{row.terminal.stdout}</pre></>}{row.terminal.stderr&&<><small>stderr</small><pre className="terminal-stderr">{row.terminal.stderr}</pre></>}{!row.terminal.stdout&&!row.terminal.stderr&&<pre>(no output)</pre>}</details>:row.detail&&<p>{row.detail}</p>}</div></li>)}</ol>:<>
        <p>Checkpoint · {title(d.checkpoint??'watching')}{d.control.paused?' · Paused':''}</p>
        <div className="history transcript">{[
          ...d.conversation.map(t=>({id:'old-'+t.id,at:t.at,label:'Question',text:t.question,reply:t.answer,files:[]})),
          ...d.messages.map(m=>({id:'msg-'+m.id,at:m.at,label:title(m.kind)+' · '+m.status,text:m.text,reply:m.reply,files:m.files})),
        ].sort((a,b)=>a.at.localeCompare(b.at)).map(m=><article key={m.id}><small>{m.label} · {m.at} UTC</small>{m.text&&<p><b>You</b> · {m.text}</p>}{m.files.map((f,i)=><small key={i}>{f.name} ({Math.ceil(f.size/1024)} KiB) </small>)}{m.reply&&<p><b>Agent</b> · {m.reply}</p>}</article>)}</div>
        <Composer ticket={ticket} closed={d.stage==='closed'}/>
      </>}
      </TabsContent></Tabs>
    </aside>
  );
}
function App() {
  const { data, error } = usePoll("/api/overview", overview);
  const [theme, setTheme] = useState(() => localStorage.getItem("ae-theme") || localStorage.getItem("ae-setup-theme") || "system");
  useEffect(() => {
    const root = document.documentElement, media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => { root.dataset.theme = theme; root.classList.toggle("dark", theme === "dark" || (theme === "system" && media.matches)); };
    sync(); localStorage.setItem("ae-theme", theme);
    if (theme === "system") { media.addEventListener("change", sync); return () => media.removeEventListener("change", sync); }
  }, [theme]);
  const [filter, setFilter] = useState("All"),
    [search, searchFor] = useState(""),
    [selection, select] = useState<string | null>(null),
    [inspectorOpen, setInspectorOpen] = useState(false),
    [controlMessage, setControlMessage] = useState("");
  const jobs = data?.jobs ?? [],
    daemon = data?.daemon ?? { active: [], queued: [], status: "connecting" };
  const isBacklog = (j) => !done(j) && !j.pr &&
    (j.trackerEligible === undefined ? !!j.trackerStatus && j.trackerStatus !== data?.activeStatus : !j.trackerEligible);
  const isOrdered = (j) => !done(j) && !isBacklog(j) && j.stage === "queued";
  const isInProgress = (j) => !done(j) && !isBacklog(j) && !isOrdered(j);
  const list = jobs.filter((j) => {
    const matchesFilter = filter === "All" ||
      (filter === "Active" && (isOrdered(j) || isInProgress(j))) ||
      (filter === "Attention" && attention(j)) ||
      (filter === "Done" && done(j));
    return matchesFilter && [j.key, j.repo, j.summary].join(" ").toLowerCase().includes(search.toLowerCase());
  });
  const selected = list.some((j) => j.key === selection) ? selection : null;
  async function ticketControl(key: string, kind: string) {
    try {
      const r = await fetch("/api/tickets/" + key + "/control", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, token: crypto.randomUUID() }) });
      if (!r.ok) throw Error((await r.json()).error ?? "Could not update workstream");
      setControlMessage(key + " · " + (kind === "retry" ? "Retry started" : title(kind) + " recorded"));
    } catch (e) { setControlMessage(e.message); }
  }
  async function globalControl(mode: "running" | "paused" | "stopped") {
    try {
      const r = await fetch("/api/workstreams/control", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }) });
      if (!r.ok) throw Error((await r.json()).error ?? "Could not update all workstreams");
      setControlMessage("All workstreams · " + (mode === "running" ? "Start" : title(mode)));
    } catch (e) { setControlMessage(e.message); }
  }
  async function moveQueued(key: string, direction: number) {
    const queued = jobs.filter((j) => isOrdered(j));
    const index = queued.findIndex((j) => j.key === key), target = Math.max(0, Math.min(queued.length - 1, index + direction));
    if (index < 0 || target === index) return;
    [queued[index], queued[target]] = [queued[target], queued[index]];
    try {
      const r = await fetch("/api/queue/reorder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys: queued.map((j) => j.key) }) });
      if (!r.ok) throw Error((await r.json()).error ?? "Could not reorder the queue");
      setControlMessage("Queue order saved");
    } catch (e) { setControlMessage(e.message); }
  }
  return (
    <>
      <header>
        <div className="brand">
          <span className="mark">AE</span>
          <strong>AMPLIFIED ENGINEER <span className="brand-sub">/ WORKBENCH</span></strong>
        </div>
        <div className="headright">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">Theme<select className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" aria-label="Theme" value={theme} onChange={e => setTheme(e.target.value)}><option value="system">System default</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
          <details className="alerts">
            <summary><Bell size={15} aria-hidden="true"/> Notifications
              {data?.notifications.length ? " (" + data.notifications.length + ")" : ""}
            </summary>
            <div>
              {!data?.notifications.length && <p>No recent notifications.</p>}
              {data?.notifications.map((n) => (
                <button
                  key={n.id}
                  onClick={(e) => {
                    setFilter("All");
                    searchFor("");
                    select(n.key);
                    setInspectorOpen(true);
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
                  <small>{n.at} UTC</small>
                </button>
              ))}
            </div>
          </details>
          <span className="tenant">Worker</span>
          <Badge state={error ? "offline" : daemon.status} />
        </div>
      </header>
      <main>
        <div className="heading">
          <div>
            <h1>Workstreams</h1>
            <p>
              {data
                ? { jira: "Jira", linear: "Linear", github: "GitHub Issues" }[data.tracker]
                : "Issue tracker"}{" "}
              <span> / </span> {data?.tenant ?? "Workspace"}
            </p>
          </div>
        </div>
        {(error || daemon.status === "retrying" || daemon.status === "needs-attention") && (
          <div role="alert" className="notice">
            {error ?? daemon.error ?? "Retrying connection to the issue tracker."}
          </div>
        )}
        <div className="metrics">
          {[
            ["Backlog", jobs.filter(isBacklog).length, ""],
            ["Ordered queue", jobs.filter(isOrdered).length, ""],
            ["In Progress", jobs.filter(isInProgress).length, jobs.filter((j) => isInProgress(j) && attention(j)).length + " need attention"],
            ["Done", jobs.filter(done).length, ""],
          ].map(([name, n, extra],index) => (
            <div key={name}>
              <span className="metric-label">{React.createElement([ListTodo,Activity,CircleAlert,CheckCircle2][index],{size:16})}{name}</span>
              <strong>
                {data ? n : "—"}
                <small>{extra}</small>
              </strong>
            </div>
          ))}
        </div>
        <p className="capacity-note">Verification containers · {daemon.checks?.active ?? 0} active, {daemon.checks?.waiting ?? 0} waiting / {data?.checkCapacity ?? "—"} allowed</p>
        <section className="board-shell" aria-label="Workstream kanban board">
          <div className="board-toolbar">
            <div className="section-heading"><div><h2>Ticket flow</h2><p>Assigned tickets only. Tickets start when moved to {data?.activeStatus ?? "In Progress"} in the tracker; reorder the queue here.</p></div><span className="count">{list.length} {list.length === 1 ? "ticket" : "tickets"}</span></div>
            <div className="global-controls" aria-label="Workstream controls">
              <span className="global-label">All workstreams <Badge state={data?.globalMode ?? "offline"}/></span>
              <Button variant="outline" size="sm" onClick={() => globalControl("running")} disabled={data?.globalMode === "running" && !jobs.some((j) => j.paused || j.stopped)}><Play size={14}/>Start all</Button>
              <Button variant="outline" size="sm" onClick={() => globalControl("paused")} disabled={data?.globalMode === "paused"}><Pause size={14}/>Pause all</Button>
              <Button variant="outline" size="sm" onClick={() => globalControl("stopped")} disabled={data?.globalMode === "stopped"}><Square size={13}/>Stop all</Button>
            </div>
            {controlMessage && <p className="control-feedback" role="status">{controlMessage}</p>}
            <div className="board-controls"><div className="searchbox"><Search size={16} aria-hidden="true"/><Input
              type="search"
              aria-label="Filter tickets"
              placeholder="Filter by ticket, title or repository…"
              value={search}
              onChange={(e) => searchFor(e.target.value)}
            />
            </div><div className="tabs filters">
              {filterNames.map((f) => (
                <button key={f} aria-pressed={filter === f} onClick={() => { setFilter(f); select(null); setInspectorOpen(false); }}>
                  {f}
                </button>
              ))}
            </div>
            </div>
          </div>
          {!jobs.length && <div className="board-empty"><h3>{data ? "No tickets yet" : "Loading workstreams…"}</h3><p>Assigned tickets appear here when the daemon detects them.</p></div>}
          {jobs.length > 0 && !list.length && <div className="board-empty"><h3>No matching tickets</h3><p>Adjust your search or status filter.</p></div>}
          <div className="overflow-x-auto overscroll-x-contain pb-3"><div className="grid min-w-[1050px] grid-cols-4 gap-3">
            {[{id:"backlog",label:"Backlog",hint:"Assigned to you, not yet in progress",accepts:isBacklog},{id:"queue",label:"Ordered queue",hint:"In progress, waiting for an agent slot",accepts:isOrdered},{id:"progress",label:"In Progress",hint:"Running until done or input is needed",accepts:isInProgress},{id:"done",label:"Done",hint:"Already satisfied or completed",accepts:done}].map((column) => {
              const items = list.filter(column.accepts).sort((a,b) => (a.queuePriority ?? 999999)-(b.queuePriority ?? 999999));
              return <Card className="flex min-h-[450px] max-h-[calc(100vh-310px)] min-w-0 flex-col overflow-hidden rounded-xl bg-muted p-3 py-3 shadow-none max-[800px]:max-h-[calc(100dvh-360px)] max-[520px]:max-h-[calc(100dvh-380px)]" key={column.id} aria-label={column.label}>
                <div className="flex items-start justify-between gap-2 border-b border-border px-1 pb-3"><div><h3 className="text-sm font-medium text-foreground">{column.label}</h3><p className="mt-1 max-w-[215px] text-xs leading-4 text-muted-foreground">{column.hint}</p></div><span className="inline-flex shrink-0 items-center rounded-full border bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">{items.length}</span></div>
                <div className="grid min-h-0 content-start gap-2 overflow-y-auto pt-3">{items.map((item) => <WorkCard key={item.key} item={{...item,inQueue:column.id==="queue",inBacklog:column.id==="backlog"}} selected={item.key === selection} onSelect={() => { select(item.key); setInspectorOpen(true); }} onControl={async (kind) => { if (kind === "start" && item.stage === "queued") await moveQueued(item.key, -9999); if (kind === "retry" && item.stopped) await ticketControl(item.key, "start"); await ticketControl(item.key, kind); }} onMove={(direction) => moveQueued(item.key, direction)}/>)}</div>
              </Card>;
            })}
          </div></div>
        </section>
        {inspectorOpen && selected && <div className="drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setInspectorOpen(false); }}>
          <section className="detail-drawer" role="dialog" aria-modal="true" aria-label={"Ticket details: " + selected}>
            <button className="drawer-close" aria-label="Close ticket details" onClick={() => setInspectorOpen(false)}><X size={18}/></button>
            <Inspector key={selected} ticket={selected}/>
          </section>
        </div>}
        <footer>
          Last successful poll <time>{clock(daemon.lastPoll)}</time>
        </footer>
      </main>
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
