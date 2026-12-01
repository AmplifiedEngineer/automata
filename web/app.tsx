import {Button} from "./components/ui/button";
import {Badge as ShadcnBadge} from "./components/ui/badge";
import {Tabs,TabsList,TabsTrigger,TabsContent} from "./components/ui/tabs";
import {Input} from "./components/ui/input";
import {Textarea} from "./components/ui/textarea";
import {Card} from "./components/ui/card";
import {Activity,ListTodo,CircleAlert,CheckCircle2,Bell,Search,X,ArrowUpRight,Play,Pause,Square,ChevronUp,ChevronDown,Maximize2,Minimize2} from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ResultAsync } from "neverthrow";
import "./style.css";

const pollIntervalMs = 1000;
const title = (s) => s.replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase());
const clock = (s: string | number | null) =>
  s ? new Date(s).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "Not available";
const elapsed = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};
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
  preferences: z.object({ contentWidth: z.enum(["centered", "full"]) }),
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
  pendingTicketComment: z.object({id:z.string(),action:z.string(),details:z.string(),fingerprint:z.string()}).nullable(),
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
      budgetMs: z.number().nullable(),
      output: z.unknown().nullable(),
      stream: z.string(),
      streamUpdated: z.number().nullable(),
      skillTrace: z.object({ skills: z.array(z.string()), guides: z.array(z.string()) }),
    }),
  ),
  control: operatorState,
  checkpoint: z.string().nullable(),
  provider: z.string(),
  branch: z.string(),
  worktree: z.string().nullable(),
  questions: z.array(z.string()),
  approval: z.string().nullish(),
  dashboardReview: z.object({ action: z.enum(["approve", "request-changes", "reject"]), comment: z.string().optional() }).nullable(),
  planMarkdown: z.string().nullable(),
  events: z.array(
    z.object({ at: z.string(), kind: z.string(), id: z.number(), detail: z.string().nullish(), command:z.string().nullish(), exitCode:z.number().nullable().nullish(), stdout:z.string().nullable().nullish(), stderr:z.string().nullable().nullish(), cwd:z.string().nullable().nullish() }),
  ),
});
const attention = (j) => ["waiting", "retrying", "blocked", "paused", "operator-paused", "stopped"].includes(j.stage);
const done = (j) => ["done", "closed"].includes(j.stage);
function hasPullRequest(job) {
  return Boolean(job.pr);
}
function isUnfinished(job) {
  return !done(job);
}
function allOf(...predicates) {
  return function matchesAll(value) {
    return predicates.every((predicate) => predicate(value));
  };
}
const isReadyForReview = allOf(hasPullRequest, isUnfinished);
const filterNames = ["All", "Active", "Attention", "Ready for review"];
function progressIndex(j) {
  const phase = j.checkpoint ?? (j.stage === "review" ? "receipt" : j.stage);
  return ({ running: 0, plan: 0, approval: 0, build: 1, checks: 2, review: 2, publish: 3, receipt: 3, closed: 4 })[phase] ?? -1;
}
function WorkCard({ item, selected, onSelect, onControl, onMove, onPromote }) {
  const progress = progressIndex(item);
  const current = attention(item) ? (item.checkpoint ? title(item.checkpoint) : title(item.stage)) : title(item.checkpoint ?? item.stage);
  const isClosed = item.stage === "closed" || item.stage === "done";
  return <Card className={"gap-3 p-3 transition-colors hover:border-ring " + (selected ? "border-primary ring-2 ring-primary/20" : "")}>
    <button className="grid w-full gap-2 border-0 bg-transparent p-0 text-left text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" onClick={onSelect} aria-label={item.key + ": " + item.summary + ", " + current} aria-pressed={selected}>
      <span className="flex w-full items-center justify-between gap-2"><span className="font-mono text-xs font-semibold text-primary">{item.key}</span><Badge state={item.stage}/></span>
      <strong className="line-clamp-3 text-sm font-semibold leading-5">{item.summary}</strong>
      <span className="truncate text-xs text-muted-foreground">{item.repo}</span>
      <span className="grid grid-cols-4 gap-1" aria-label={progress < 0 ? "Not started" : "Workflow progress: " + current}>
        {["Plan", "Build", "Verify", "PR"].map((step, index) => <span key={step} className={"flex min-w-0 items-center gap-1 whitespace-nowrap text-[10px] " + (index < progress ? "text-primary" : index === progress ? "text-primary font-medium" : "text-muted-foreground")}><i className={"h-1.5 w-1.5 shrink-0 rounded-full " + (index < progress || index === progress ? "bg-primary" : "bg-border") + (index===progress && !isClosed && !attention(item) ? " motion-safe:animate-pulse" : "")}/>{step}</span>)}
      </span>
      <span className="flex items-center justify-between gap-2 border-t border-border pt-2 text-xs text-muted-foreground"><span>{current}</span>{item.pr && <span className="inline-flex items-center gap-1 text-primary">PR #{item.pr.number} <ArrowUpRight size={12}/></span>}</span>
    </button>
    {!isClosed && item.inBacklog && <div className="border-t border-border pt-2"><Button variant="outline" size="sm" className="w-full" aria-label={"Promote " + item.key + " to To Do"} onClick={onPromote}><ListTodo/><span>Promote to To Do</span></Button></div>}
    {!isClosed && !item.inBacklog && <div className="flex items-center gap-1 border-t border-border pt-2" aria-label={"Controls for " + item.key}>
      <Button variant="ghost" size="xs" title="Start or resume" aria-label="Start or resume workstream" disabled={!item.paused && !item.stopped && item.stage !== "blocked" && item.stage !== "queued"} onClick={() => onControl(item.stage === "blocked" ? "retry" : "start")}><Play/><span>Start</span></Button>
      <Button variant="ghost" size="xs" title="Pause at the next safe checkpoint" aria-label="Pause workstream" disabled={item.paused || item.stopped} onClick={() => onControl("pause")}><Pause/><span>Pause</span></Button>
      <Button variant="ghost" size="xs" title="Stop and preserve the checkpoint" aria-label="Stop workstream" disabled={item.stopped} onClick={() => onControl("stop")}><Square/><span>Stop</span></Button>
      {item.inQueue && <span className="ml-auto flex items-center gap-1"><Button variant="ghost" size="icon-xs" title="Move earlier in queue" aria-label="Move ticket earlier in queue" onClick={() => onMove(-1)}><ChevronUp/></Button><Button variant="ghost" size="icon-xs" title="Move later in queue" aria-label="Move ticket later in queue" onClick={() => onMove(1)}><ChevronDown/></Button></span>}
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
      const result = await ResultAsync.fromPromise(
        get(path, schema, ctrl.signal),
        () => Error("Dashboard data unavailable"),
      );
      try {
        if (!live) return;
        if (result.isOk()) {
          set({ path, data: result.value, error: null });
        } else {
          set((old) => ({
            path,
            data: old.path === path ? old.data : null,
            error: "Connection lost. Retrying…",
          }));
        }
      } finally {
        if (live) timer = setTimeout(run, pollIntervalMs);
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
  const variant = state === "offline" || state === "stopped" ? "destructive" : needsAttention ? "secondary" : state === "done" || state === "closed" ? "outline" : "default";
  const tone = needsAttention ? "bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-100" : ["done", "closed"].includes(state) ? "bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100" : "";
  return (
    <ShadcnBadge variant={variant} className={tone}>
      <span aria-hidden="true" className={"size-1.5 rounded-full bg-current " + (state === "running" ? "motion-safe:animate-pulse" : "")} />
      {needsAttention ? "Needs attention" : state === "running" ? "Running" : title(state)}
    </ShadcnBadge>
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
  return <form onSubmit={send} className="space-y-3 border-t border-border pt-4"><fieldset disabled={busy} className="space-y-3"><label className="grid gap-2 text-sm font-medium">Message intent <select className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm font-normal text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" value={kind} onChange={e=>{change();setKind(e.target.value);}}>{!closed&&<><option value="request">Steer the work</option><option value="context">Add context</option></>}<option value="ask">Ask a question</option></select></label>
    <Textarea aria-label="Message" placeholder="Write a message, paste a file, or type /start, /pause, /stop or /retry…" value={text} maxLength={4000} onChange={e=>{change();setText(e.target.value);}} onPaste={e=>{const items=Array.from(e.clipboardData.files);if(items.length){e.preventDefault();attach(items);}}}/>
    <label className="grid gap-2 text-sm font-medium">Attach files <Input type="file" multiple onChange={e=>{attach(Array.from(e.target.files??[]));e.target.value='';}}/></label>
    {files.map((f,i)=><Button variant="outline" size="sm" type="button" key={i} onClick={()=>{change();setFiles(files.filter((_,n)=>n!==i));}}>{f.name} <X/></Button>)}
    <Button disabled={busy||(!text.trim()&&!files.length)}>Send message</Button></fieldset>
    <p role="status">{feedback}</p></form>;
}
function PlanReview({ ticket, markdown, reviewQueued = false }: { ticket: string; markdown: string; reviewQueued?: boolean }) {
  const [comment, setComment] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviewSaved, setReviewSaved] = useState(reviewQueued);
  useEffect(() => { if (reviewQueued) { setReviewSaved(true); setStatus("Your decision is saved. The worker will update this ticket when it picks up the review."); } }, [reviewQueued]);
  async function decide(action: "approve" | "request-changes" | "reject") {
    if (action !== "approve" && !comment.trim()) { setStatus("Add a comment before requesting changes or rejecting this plan."); return; }
    setBusy(true);
    try {
      const response = await fetch(`/api/tickets/${ticket}/plan-review`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, comment: comment.trim() }),
      });
      if (!response.ok) throw Error((await response.json()).error ?? "Plan review could not be saved");
      setStatus(action === "approve" ? "Plan approved. The worker will update this ticket when it picks up the review." : action === "reject" ? "Plan rejected and the workstream paused." : "Changes requested. The planner will revise the plan.");
      setReviewSaved(true);
      setComment("");
    } catch (error) { setStatus(error.message); }
    finally { setBusy(false); }
  }
  return <Card className="gap-4 p-4" aria-labelledby="plan-review-heading">
    <div><h3 id="plan-review-heading" className="text-base font-semibold">Plan review</h3><p className="mt-1 text-sm text-muted-foreground">Review the proposed work before the implementer starts.</p></div>
    <div className="max-h-[55vh] overflow-auto rounded-md border bg-background p-4 text-sm leading-6">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
        h1: ({children}) => <h1 className="mb-4 text-2xl font-bold tracking-tight">{children}</h1>,
        h2: ({children}) => <h2 className="mb-2 mt-6 text-lg font-semibold tracking-tight">{children}</h2>,
        h3: ({children}) => <h3 className="mb-2 mt-4 font-semibold">{children}</h3>,
        p: ({children}) => <p className="my-2">{children}</p>,
        ul: ({children}) => <ul className="my-2 list-disc space-y-1 pl-6">{children}</ul>,
        ol: ({children}) => <ol className="my-2 list-decimal space-y-1 pl-6">{children}</ol>,
        li: ({children}) => <li className="pl-1">{children}</li>,
        table: ({children}) => <div className="my-3 overflow-x-auto"><table className="w-full border-collapse text-left">{children}</table></div>,
        th: ({children}) => <th className="border px-2 py-1 font-semibold">{children}</th>,
        td: ({children}) => <td className="border px-2 py-1 align-top">{children}</td>,
        code: ({children}) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">{children}</code>,
        a: ({href, children}) => <a className="text-primary underline underline-offset-4" href={href} target="_blank" rel="noreferrer">{children}</a>,
      }}>{markdown}</ReactMarkdown>
    </div>
    <label className="grid gap-2 text-sm font-medium">Review comment <Textarea value={comment} maxLength={4000} onChange={event => setComment(event.target.value)} placeholder="Required when requesting changes or rejecting" /></label>
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy || reviewSaved} onClick={() => decide("approve")}>{busy ? "Saving…" : reviewSaved ? "Decision saved" : "Approve plan"}</Button>
      <Button variant="outline" disabled={busy || reviewSaved || !comment.trim()} onClick={() => decide("request-changes")}>Request changes</Button>
      <Button variant="destructive" disabled={busy || reviewSaved || !comment.trim()} onClick={() => decide("reject")}>Reject plan</Button>
    </div>
    {status && <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{status}</p>}
  </Card>;
}
function TicketCommentApproval({ticket,action}:{ticket:string;action:{id:string;action:string;details:string}}){
  const [busy,setBusy]=useState(false),[status,setStatus]=useState('');
  async function decide(decision:'approve'|'reject'){
    setBusy(true);setStatus('');
    try{
      const response=await fetch(`/api/tickets/${ticket}/comment-approval`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:action.id,decision})});
      if(!response.ok)throw Error((await response.json()).error??'Could not save comment decision');
      setStatus(decision==='approve'?'Comment approved. The worker can now post it.':'Comment rejected. The worker will not post it.');
    }catch(error){setStatus(error.message);}finally{setBusy(false);}
  }
  return <Card className="gap-3 border-amber-500/50 p-4" aria-labelledby="ticket-comment-approval"><div><h3 id="ticket-comment-approval" className="font-semibold">Ticket comment needs your approval</h3><p className="mt-1 text-sm text-muted-foreground">The harness will not post this comment until you approve it.</p></div><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted p-3 text-sm">{action.details}</pre><div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={()=>decide('approve')}>Approve and post</Button><Button disabled={busy} variant="outline" onClick={()=>decide('reject')}>Reject comment</Button></div>{status&&<p role="status" aria-live="polite" className="text-sm text-muted-foreground">{status}</p>}</Card>;
}
function Inspector({ ticket, expanded }: { ticket: string; expanded: boolean }) {
  const { data: d, error } = usePoll("/api/tickets/" + ticket, detail);
  const [tab,setTab]=useState("Activity");
  if (!d)
    return (
      <aside className={`flex min-w-0 flex-col gap-4 bg-card text-card-foreground ${expanded ? "min-h-full p-5 sm:p-8" : "rounded-xl border p-4 shadow-sm"}`}>
        <p>{error ?? "Loading ticket…"}</p>
      </aside>
    );
  return (
    <aside className={`flex min-w-0 flex-col gap-4 bg-card text-card-foreground ${expanded ? "min-h-full p-5 sm:p-8" : "rounded-xl border p-4 shadow-sm"}`}>
      <div className="flex items-center justify-between gap-3">
        <span className="font-mono text-xs font-semibold text-primary">{d.key}</span>
        <Badge state={d.stage} />
      </div>
      <h2 className="text-xl font-semibold tracking-tight">{d.summary}</h2>
      <div className="flex flex-wrap gap-3 text-sm font-medium">
        {d.issueUrl && (
          <a className="text-primary underline-offset-4 hover:underline" href={d.issueUrl} target="_blank" rel="noreferrer">
            Open issue ↗
          </a>
        )}
        {d.pr && (
          <a className="text-primary underline-offset-4 hover:underline" href={d.pr.url} target="_blank" rel="noreferrer">
            PR #{d.pr.number} ↗
          </a>
        )}
      </div>
      <dl className="grid grid-cols-[90px_minmax(0,1fr)] gap-x-3 gap-y-2 border-y py-4 text-sm">
        <dt className="text-muted-foreground">Repository</dt>
        <dd className="m-0 break-all font-mono text-xs">{d.repo}</dd>
        <dt className="text-muted-foreground">{d.agentRuns.length?"Latest agent":"Default agent"}</dt>
        <dd className="m-0">{(d.agentRuns[0]?.provider??d.provider) === "claude" ? "Claude Code" : "Codex"}</dd>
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
        <section className="space-y-2 rounded-md border border-amber-500/30 bg-amber-50 p-3 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100">
          <h3 className="text-sm font-semibold">Needs your input</h3>
          {[d.approval, ...d.questions].filter(Boolean).map((q, i) => (
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed" key={i}>{q}</p>
          ))}
        </section>
      )}
      {d.pendingTicketComment && <TicketCommentApproval ticket={ticket} action={d.pendingTicketComment} />}
      {d.checkpoint === "approval" && d.planMarkdown && <PlanReview ticket={ticket} markdown={d.planMarkdown} reviewQueued={!!d.dashboardReview} />}
      {d.blockedReason && <section className="space-y-2 rounded-md border border-amber-500/30 bg-amber-50 p-3 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100"><h3 className="text-sm font-semibold">{d.blockedReason.includes("time budget was reached") ? "Run budget reached" : "Action required before retry"}</h3><p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{d.blockedReason}</p>{d.blockedReason.includes("time budget was reached") ? <><p>Base budget: {Math.round(d.runBudgets.totalSeconds/60)} minutes. Added this run: {Math.round(d.runBudgets.extraSeconds/60)} minutes.</p><Button onClick={async()=>{const r=await fetch('/api/tickets/'+ticket+'/budget',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({seconds:1800})});if(r.ok)location.reload();}}>Add 30 minutes &amp; resume</Button>{d.blockedReason.includes("older run did not retain")&&<p>This earlier run has no saved checkpoint; resuming will restart planning.</p>}</> : <p>Resolve the issue described above, then send <code>/retry</code> in Conversation.</p>}</section>}
      <Tabs value={tab} onValueChange={setTab}><TabsList aria-label="Ticket views" className="grid w-full grid-cols-3">
        {["Activity","Conversation","Agent output"].map(t=><TabsTrigger key={t} value={t}>{t}</TabsTrigger>)}
      </TabsList><TabsContent key={tab} value={tab}>
      {error && <p role="alert">{error}</p>}
      {tab==="Activity"?<ol className="max-h-[500px] list-none space-y-0 overflow-auto p-0">{[
        ...d.events.map(e=>({id:'event-'+e.id,at:new Date(e.at).getTime(),label:e.kind==='command'?'Command':title(e.kind),detail:e.detail,terminal:e.kind==='command'?e:null})),
        ...d.agentRuns.map(r=>({id:'run-'+r.id,at:r.started,label:(r.provider==='claude'?'Claude Code':'Codex')+' · '+title(r.stage),detail:(r.outcome??'Awaiting completion')+(r.ended==null?'':' · '+Math.round((r.ended-r.started)/1000)+'s')}))
      ].sort((a,b)=>b.at-a.at).map(row=><li className="grid grid-cols-[55px_minmax(0,1fr)] gap-3 border-b py-3 text-sm last:border-0" key={row.id}><time className="font-mono text-xs text-muted-foreground">{clock(row.at)}</time><div><strong>{row.label}</strong>{row.terminal?<details className="mt-2 overflow-hidden rounded-md border bg-zinc-950 text-zinc-100 dark:bg-zinc-900"><summary className="flex items-center gap-3 p-3 font-mono text-xs"><code className="truncate">{row.terminal.command}</code><span className={"ml-auto shrink-0 " + (row.terminal.exitCode===0?'text-emerald-300':'text-red-300')}>{row.terminal.exitCode===0?'exit 0':'exit '+row.terminal.exitCode}</span></summary><div className="break-all px-3 pb-2 font-mono text-[11px] text-zinc-400">{row.terminal.cwd}</div>{row.terminal.stdout&&<><small className="block px-3 pt-2 font-mono text-[10px] uppercase text-zinc-400">stdout</small><pre className="max-h-[280px] overflow-auto whitespace-pre-wrap break-words p-3 pt-1 font-mono text-[11px] leading-relaxed">{row.terminal.stdout}</pre></>}{row.terminal.stderr&&<><small className="block px-3 pt-2 font-mono text-[10px] uppercase text-zinc-400">stderr</small><pre className="max-h-[280px] overflow-auto whitespace-pre-wrap break-words p-3 pt-1 font-mono text-[11px] leading-relaxed text-red-200">{row.terminal.stderr}</pre></>}{!row.terminal.stdout&&!row.terminal.stderr&&<pre className="p-3 pt-1 font-mono text-xs">(no output)</pre>}</details>:row.detail&&<p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{row.detail}</p>}</div></li>)}</ol>:tab==="Conversation"?<>
        <p>Checkpoint · {title(d.checkpoint??'watching')}{d.control.paused?' · Paused':''}</p>
        <div className="max-h-[500px] space-y-3 overflow-auto">{[
          ...d.conversation.map(t=>({id:'old-'+t.id,at:t.at,label:'Question',text:t.question,reply:t.answer,files:[]})),
          ...d.messages.map(m=>({id:'msg-'+m.id,at:m.at,label:title(m.kind)+' · '+m.status,text:m.text,reply:m.reply,files:m.files})),
        ].sort((a,b)=>a.at.localeCompare(b.at)).map(m=><article className="space-y-2 border-b pb-3 last:border-0" key={m.id}><small className="text-xs text-muted-foreground">{m.label} · {m.at} UTC</small>{m.text&&<p className="whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-sm leading-relaxed"><b>You</b> · {m.text}</p>}{m.files.map((f,i)=><small className="block text-xs text-muted-foreground" key={i}>{f.name} ({Math.ceil(f.size/1024)} KiB) </small>)}{m.reply&&<p className="whitespace-pre-wrap break-words rounded-md bg-accent p-3 text-sm leading-relaxed"><b>Agent</b> · {m.reply}</p>}</article>)}</div>
        <Composer ticket={ticket} closed={d.stage==='closed'}/>
      </>:<section aria-label="Agent output" className="max-h-[65vh] space-y-4 overflow-auto">{d.agentRuns.length===0?<p className="text-sm text-muted-foreground">No agent runs recorded for this ticket yet.</p>:d.agentRuns.map(run=>{const runtime=Math.max(0,(run.ended??Date.now())-run.started),budget=run.budgetMs??0,budgetPercent=budget?Math.min(100,Math.round(runtime/budget*100)):0,responseBytes=run.output==null?null:new TextEncoder().encode(JSON.stringify(run.output)).length;return <article aria-label={`${title(run.stage)} agent transcript`} className="overflow-hidden rounded-md border bg-zinc-950 text-zinc-100 dark:bg-zinc-950" key={run.id}>
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-700 px-3 py-2 font-mono text-xs"><div className="flex items-center gap-2"><span aria-hidden="true" className={`size-2 rounded-full ${run.ended==null?'motion-safe:animate-pulse bg-amber-400':run.outcome==='failed'?'bg-red-400':'bg-emerald-400'}`}/><h3 className="font-semibold">{run.provider==='claude'?'claude':'codex'} · {run.stage}</h3></div><span className="text-zinc-400">{run.ended==null?<span role="status" aria-live="polite">RUNNING · waiting for response</span>:`${(run.outcome??'completed').toUpperCase()} · ${clock(run.ended)}`}</span></header>
        <div className="space-y-3 p-3 font-mono text-xs leading-relaxed"><p className="text-zinc-400">$ agent run #{run.id} · started {clock(run.started)}</p>
        <section aria-label={run.stage==='implement'?'Build metrics':'Agent run metrics'} className="space-y-2 rounded border border-zinc-700 bg-black/20 p-2"><div className="grid grid-cols-2 gap-2 sm:grid-cols-3"><div><span className="block text-zinc-500">Elapsed</span><strong>{elapsed(runtime)}</strong></div><div><span className="block text-zinc-500">Stage budget</span><strong>{budget?elapsed(budget):'Not recorded'}</strong></div><div><span className="block text-zinc-500">Response size</span><strong>{responseBytes==null?'Pending':`${responseBytes.toLocaleString()} bytes`}</strong></div></div>{budget>0&&<div role="progressbar" aria-label="Stage budget used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={budgetPercent} className="h-1 overflow-hidden rounded bg-zinc-700"><div className={`h-full bg-lime-400 ${run.ended==null?'motion-safe:animate-pulse':''}`} style={{width:budgetPercent+'%'}}/></div>}</section>
        {run.skillTrace.skills.length>0&&<details className="rounded border border-zinc-700"><summary className="cursor-pointer px-2 py-1.5 text-zinc-300">$ skills and guides supplied ({run.skillTrace.skills.length} skills, {run.skillTrace.guides.length} guides)</summary><div className="grid gap-3 border-t border-zinc-700 p-2 sm:grid-cols-2"><div><h4 className="text-zinc-400">Skills</h4><ul className="mt-1 list-inside list-disc">{run.skillTrace.skills.map(skill=><li className="break-all" key={skill}>{skill}</li>)}</ul></div><div><h4 className="text-zinc-400">Guides</h4><ul className="mt-1 list-inside list-disc">{run.skillTrace.guides.map(guide=><li className="break-all" key={guide}>{guide}</li>)}</ul></div></div></details>}
        {run.stream&&<div><p className="mb-1 text-sky-300">$ live agent output</p><pre aria-live="polite" className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded border border-zinc-700 bg-black/30 p-3 text-zinc-100">{run.stream}</pre></div>}
        {run.ended==null&&!run.stream&&<p role="status" aria-live="polite" className="text-amber-300">Agent process is running. Waiting for output.</p>}
        {run.ended!=null&&run.output==null&&!run.stream&&<p className="text-zinc-400">No output was captured for this run.</p>}
        {run.output!=null&&<div><p className="mb-1 text-emerald-300">$ structured agent response</p><pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded border border-zinc-700 bg-black/30 p-3 text-zinc-100">{JSON.stringify(run.output,null,2)}</pre></div>}
        </div></article>})}</section>}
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
    [inspectorExpanded, setInspectorExpanded] = useState(false),
    [controlMessage, setControlMessage] = useState(""),
    [contentWidth, setContentWidth] = useState<"centered" | "full">("centered"),
    [savingLayout, setSavingLayout] = useState(false);
  const dialogRef = useRef<HTMLElement | null>(null);
  const selectionTrigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!inspectorOpen) return;
    const body = document.body;
    const root = document.documentElement;
    const scrollY = window.scrollY;
    const bodyStyles = { position: body.style.position, top: body.style.top, width: body.style.width, overflow: body.style.overflow };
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
    if (!inspectorOpen) { selectionTrigger.current?.focus(); return; }
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = () => Array.from(dialog.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])'));
    focusable()[0]?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setInspectorOpen(false); }
      if (event.key === "Tab") {
        const items = focusable();
        if (!items.length) return;
        const first = items[0], last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Node && !dialog.contains(event.target)) focusable()[0]?.focus();
    };
    document.addEventListener("focusin", onFocusIn);
    return () => { document.removeEventListener("keydown", onKeyDown); document.removeEventListener("focusin", onFocusIn); };
  }, [inspectorOpen]);
  const jobs = data?.jobs ?? [],
    daemon = data?.daemon ?? { active: [], queued: [], status: "connecting" };
  useEffect(() => { if (data) setContentWidth(data.preferences.contentWidth); }, [data?.preferences.contentWidth]);
  const isBacklog = (j) => !done(j) && !j.pr &&
    (j.trackerEligible === undefined ? !!j.trackerStatus && j.trackerStatus !== data?.activeStatus : !j.trackerEligible);
  const isOrdered = (j) => !done(j) && !isBacklog(j) && j.stage === "queued";
  const isInProgress = (j) => !done(j) && !isBacklog(j) && !isOrdered(j);
  const list = jobs.filter((j) => !done(j)).filter((j) => {
    const matchesFilter = filter === "All" ||
      (filter === "Active" && (isOrdered(j) || isInProgress(j))) ||
      (filter === "Attention" && attention(j)) ||
      (filter === "Ready for review" && isReadyForReview(j));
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
  async function toggleContentWidth() {
    const next = contentWidth === "centered" ? "full" : "centered";
    setSavingLayout(true);
    try {
      const response = await fetch("/api/preferences/layout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contentWidth: next }) });
      if (!response.ok) throw Error((await response.json()).error ?? "Could not save layout preference");
      setContentWidth(next);
      setControlMessage(next === "full" ? "Full-width layout saved" : "Centered layout saved");
    } catch (error) { setControlMessage(error.message); }
    finally { setSavingLayout(false); }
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
  async function promoteToQueue(key: string) {
    const keys = [...jobs.filter((j) => isOrdered(j)).map((j) => j.key), key];
    try {
      const r = await fetch("/api/queue/reorder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys }) });
      if (!r.ok) throw Error((await r.json()).error ?? "Could not promote the ticket");
      setControlMessage(key + " added to To Do");
    } catch (e) { setControlMessage(e.message); }
  }
  return (
    <>
      <header className="flex items-center justify-between gap-4 border-b bg-background px-4 py-3 md:px-8">
        <div className="flex items-center gap-3 text-sm font-semibold tracking-tight">
          <span className="grid size-8 place-items-center rounded-md bg-primary text-xs font-bold text-primary-foreground">AE</span>
          <strong>AMPLIFIED ENGINEER <span className="font-normal text-muted-foreground">/ WORKBENCH</span></strong>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">Theme<select className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" aria-label="Theme" value={theme} onChange={e => setTheme(e.target.value)}><option value="system">System default</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
          <details className="relative text-sm">
            <summary className="inline-flex cursor-pointer list-none items-center gap-2 rounded-md border px-3 py-2 text-foreground hover:bg-accent"><Bell size={15} aria-hidden="true"/> Notifications
              {data?.notifications.length ? " (" + data.notifications.length + ")" : ""}
            </summary>
            <div className="absolute right-0 top-full z-20 mt-2 max-h-[55vh] w-[min(320px,85vw)] overflow-auto rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg">
              {!data?.notifications.length && <p className="p-2 text-sm text-muted-foreground">No recent notifications.</p>}
              {data?.notifications.map((n) => (
                <button
                  key={n.id}
                  className="block w-full border-b py-3 text-left text-sm last:border-0 hover:bg-accent"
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
                  <small className="mt-1 block text-xs text-muted-foreground">{n.at} UTC</small>
                </button>
              ))}
            </div>
          </details>
          <span className="hidden font-mono text-xs text-muted-foreground sm:inline">Worker</span>
          <Badge state={error ? "offline" : daemon.status} />
        </div>
      </header>
      <main className={(contentWidth === "centered" ? "mx-auto w-full max-w-[1800px] " : "w-full ") + "space-y-6 px-4 py-6 md:px-6 md:py-8 xl:px-8"}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">Workstreams</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {data
                ? { jira: "Jira", linear: "Linear", github: "GitHub Issues" }[data.tracker]
                : "Issue tracker"}{" "}
              <span className="px-1"> / </span> {data?.tenant ?? "Workspace"}
            </p>
          </div>
          <Button variant="outline" onClick={toggleContentWidth} disabled={savingLayout} aria-pressed={contentWidth === "full"}>
            {contentWidth === "full" ? "Use centered layout" : "Expand to full width"}
          </Button>
        </div>
        {(error || daemon.status === "retrying" || daemon.status === "needs-attention") && (
          <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
            {error ?? daemon.error ?? "Retrying connection to the issue tracker."}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            ["Backlog", jobs.filter(isBacklog).length, ""],
            ["To Do", jobs.filter(isOrdered).length, ""],
            ["In Progress", jobs.filter(isInProgress).length, jobs.filter((j) => isInProgress(j) && attention(j)).length + " need attention"],
            ["Ready for review", jobs.filter(isReadyForReview).length, ""],
          ].map(([name, n, extra],index) => (
            <Card className="gap-2 p-4" key={name}>
              <span className="flex items-center gap-2 text-sm text-muted-foreground">{React.createElement([ListTodo,Activity,CircleAlert,CheckCircle2][index],{size:16})}{name}</span>
              <strong className="text-3xl font-semibold tabular-nums">
                {data ? n : "Not available"}
                {extra && <small className="ml-2 text-xs font-normal text-muted-foreground">{extra}</small>}
              </strong>
            </Card>
          ))}
        </div>
        <p className="-mt-4 text-xs text-muted-foreground">Verification containers · {daemon.checks?.active ?? 0} active, {daemon.checks?.waiting ?? 0} waiting / {data?.checkCapacity ?? "Not available"} allowed</p>
        <section className="min-w-0 space-y-4" aria-label="Workstream kanban board">
          <div className="grid gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-semibold tracking-tight">Ticket flow</h2><p className="mt-1 text-sm text-muted-foreground">Assigned tickets only. Tickets start when moved to {data?.activeStatus ?? "In Progress"} in the tracker; reorder the queue here.</p></div><ShadcnBadge variant="secondary">{list.length} {list.length === 1 ? "ticket" : "tickets"}</ShadcnBadge></div>
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3" aria-label="Workstream controls">
              <span className="mr-auto flex items-center gap-2 text-sm font-medium">All workstreams <Badge state={data?.globalMode ?? "offline"}/></span>
              <Button variant="outline" size="sm" onClick={() => globalControl("running")} disabled={data?.globalMode === "running" && !jobs.some((j) => j.paused || j.stopped)}><Play size={14}/>Start all</Button>
              <Button variant="outline" size="sm" onClick={() => globalControl("paused")} disabled={data?.globalMode === "paused"}><Pause size={14}/>Pause all</Button>
              <Button variant="outline" size="sm" onClick={() => globalControl("stopped")} disabled={data?.globalMode === "stopped"}><Square size={13}/>Stop all</Button>
            </div>
            {controlMessage && <p className="w-full text-xs text-muted-foreground" role="status">{controlMessage}</p>}
            <div className="flex flex-wrap items-center justify-between gap-3"><div className="relative min-w-[220px] flex-1"><Search className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" size={16} aria-hidden="true"/><Input className="pl-9"
              type="search"
              aria-label="Filter tickets"
              placeholder="Filter by ticket, title or repository…"
              value={search}
              onChange={(e) => searchFor(e.target.value)}
            />
            </div><Tabs value={filter} onValueChange={f => { setFilter(f); select(null); setInspectorOpen(false); }}><TabsList className="grid h-9 grid-cols-4">
              {filterNames.map((f) => (
                <TabsTrigger key={f} value={f}>
                  {f}
                </TabsTrigger>
              ))}
            </TabsList></Tabs>
            </div>
          </div>
          {!jobs.length && <div className="rounded-lg border border-dashed bg-card px-5 py-16 text-center"><h3 className="font-medium">{data ? "No tickets yet" : "Loading workstreams…"}</h3><p className="mt-2 text-sm text-muted-foreground">Assigned tickets appear here when the daemon detects them.</p></div>}
          {jobs.length > 0 && !list.length && <div className="rounded-lg border border-dashed bg-card px-5 py-16 text-center"><h3 className="font-medium">No matching tickets</h3><p className="mt-2 text-sm text-muted-foreground">Adjust your search or status filter.</p></div>}
          <div className="overflow-x-auto overscroll-x-contain pb-3"><div className="grid min-w-[1080px] grid-cols-4 gap-3">
            {[{id:"backlog",label:"Backlog",hint:"Assigned to you, not yet in progress",accepts:isBacklog},{id:"queue",label:"To Do",hint:"Queued, waiting for an agent slot",accepts:isOrdered},{id:"progress",label:"In Progress",hint:"Running until done or input is needed",accepts:isInProgress},{id:"review",label:"Ready for review",hint:"Pull request open and waiting for review",accepts:isReadyForReview}].map((column) => {
              const items = list.filter(column.accepts).sort((a,b) => (a.queuePriority ?? 999999)-(b.queuePriority ?? 999999));
              return <Card className="max-h-[calc(100dvh-310px)] min-h-[450px] min-w-0 flex-col gap-3 overflow-hidden bg-muted p-3 shadow-none" key={column.id} aria-label={column.label}>
                <div className="flex items-start justify-between gap-2 border-b border-border px-1 pb-3"><div><h3 className="text-sm font-medium text-foreground">{column.label}</h3><p className="mt-1 max-w-[215px] text-xs leading-4 text-muted-foreground">{column.hint}</p></div><span className="inline-flex shrink-0 items-center rounded-full border bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">{items.length}</span></div>
              <div className="grid min-h-0 content-start gap-2 overflow-y-auto pt-3">{items.map((item) => <WorkCard key={item.key} item={{...item,inQueue:column.id==="queue",inBacklog:column.id==="backlog"}} selected={item.key === selection} onSelect={() => { selectionTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; select(item.key); setInspectorExpanded(false); setInspectorOpen(true); }} onControl={async (kind) => { if (kind === "start" && item.stage === "queued") await moveQueued(item.key, -9999); if (kind === "retry" && item.stopped) await ticketControl(item.key, "start"); await ticketControl(item.key, kind); }} onMove={(direction) => moveQueued(item.key, direction)} onPromote={() => promoteToQueue(item.key)}/>)}</div>
              </Card>;
            })}
          </div></div>
        </section>
        {inspectorOpen && selected && <div className="fixed inset-0 z-50 flex h-dvh w-screen justify-end overflow-hidden overscroll-none bg-black/40 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) setInspectorOpen(false); }}>
          <section ref={dialogRef} className={`relative ${inspectorExpanded ? "h-dvh w-screen bg-card" : "h-dvh w-[min(720px,94vw)] max-sm:w-full bg-background"} overflow-y-auto overscroll-contain shadow-2xl`} role="dialog" aria-modal="true" aria-label={"Ticket details: " + selected}>
            <div className="absolute right-3 top-3 flex gap-2">
              <Button variant="outline" size="icon-sm" aria-label={inspectorExpanded ? "Restore ticket panel size" : "Expand ticket panel to full screen"} aria-pressed={inspectorExpanded} onClick={() => setInspectorExpanded((expanded) => !expanded)}>{inspectorExpanded ? <Minimize2 size={18}/> : <Maximize2 size={18}/>}</Button>
              <Button variant="outline" size="icon-sm" aria-label="Close ticket details" onClick={() => setInspectorOpen(false)}><X size={18}/></Button>
            </div>
            <div className={`min-h-full ${inspectorExpanded ? "px-5 pb-6 pt-14 sm:px-8" : "px-5 pb-6 pt-14 max-sm:px-3"}`}><Inspector key={selected} ticket={selected} expanded={inspectorExpanded}/></div>
          </section>
        </div>}
        <footer className="text-xs text-muted-foreground">
          Last successful poll <time className="ml-1 font-mono">{clock(daemon.lastPoll)}</time>
        </footer>
      </main>
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
