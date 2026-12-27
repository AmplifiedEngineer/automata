import { Badge as ShadcnBadge } from "#/web/components/ui/badge";
import { title } from "./helpers";

export function Badge({ state }: { state: string }) {
  const needsAttention = [
    "waiting",
    "retrying",
    "blocked",
    "paused",
    "operator-paused",
    "stopped",
  ].includes(state);
  const variant =
    state === "offline" || state === "stopped"
      ? "destructive"
      : needsAttention || state === "dependency-wait"
        ? "secondary"
        : state === "done" || state === "closed"
          ? "outline"
          : "default";
  const tone =
    needsAttention || state === "dependency-wait"
      ? "bg-warning/10 text-warning"
      : ["done", "closed"].includes(state)
        ? "bg-success/10 text-success"
        : "";
  return (
    <ShadcnBadge variant={variant} className={tone}>
      <span
        aria-hidden="true"
        className={
          "size-1.5 rounded-full bg-current " +
          (state === "running" ? "motion-safe:animate-pulse" : "")
        }
      />
      {needsAttention ? "Needs attention" : state === "running" ? "Running" : title(state)}
    </ShadcnBadge>
  );
}
