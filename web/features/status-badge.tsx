import { Badge as ShadcnBadge } from "../components/ui/badge";
import { title } from "./model";

export function Badge({ state }: { state: string }) {
  const needsAttention = ["waiting", "retrying", "blocked", "paused", "operator-paused", "stopped"].includes(state);
  const variant = state === "offline" || state === "stopped" ? "destructive" : needsAttention ? "secondary" : state === "done" || state === "closed" ? "outline" : "default";
  const tone = needsAttention ? "bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-100" : ["done", "closed"].includes(state) ? "bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100" : "";
  return <ShadcnBadge variant={variant} className={tone}>
    <span aria-hidden="true" className={"size-1.5 rounded-full bg-current " + (state === "running" ? "motion-safe:animate-pulse" : "")} />
    {needsAttention ? "Needs attention" : state === "running" ? "Running" : title(state)}
  </ShadcnBadge>;
}
