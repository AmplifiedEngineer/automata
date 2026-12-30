import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { Button } from "#/web/components/ui/button";
import { Card } from "#/web/components/ui/card";
import { errorMessage } from "#/web/features/error-message";
import { elapsed, title } from "#/web/features/helpers";
import type { Dependency } from "#/web/features/schemas";

const errorBody = z.object({ error: z.string() });
const releaseFailure = "Could not release the ticket";
const stalledNotes: Record<NonNullable<Dependency["stalled"]>, string> = {
  "no-operation": "No operation is running for this blocker, so it may never finish.",
  unassigned: "This blocker is no longer assigned to you, so it may not make progress.",
};

async function postRelease(ticket: string, blocker: string): Promise<void> {
  const response = await fetch(`/api/tickets/${ticket}/release`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: crypto.randomUUID(), blocker }),
  });
  if (response.ok) return;
  const body: unknown = await response.json().catch(() => null);
  const parsed = errorBody.safeParse(body);
  throw Error(parsed.success ? parsed.data.error : releaseFailure);
}

function DependencyRow({
  dependency,
  pending,
  onRelease,
}: {
  dependency: Dependency;
  pending: boolean;
  onRelease: (blocker: string) => void;
}) {
  return (
    <li className="space-y-1 border-b pb-3 text-sm last:border-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="font-mono text-xs">{dependency.blocker}</strong>
        <Button
          size="sm"
          variant="outline"
          aria-disabled={pending}
          data-release=""
          aria-label={`Release ${dependency.blocker}`}
          onClick={() => onRelease(dependency.blocker)}
        >
          Release
        </Button>
      </div>
      <p className="text-muted-foreground">
        Stage: {dependency.stage ? title(dependency.stage) : "Unknown"} · Waiting{" "}
        {elapsed(dependency.waitingMs)}
      </p>
      <ul className="list-inside list-disc break-all font-mono text-xs">
        {dependency.sharedPaths.map((path) => (
          <li key={path}>{path}</li>
        ))}
      </ul>
      {dependency.stalled && <p className="text-warning">{stalledNotes[dependency.stalled]}</p>}
    </li>
  );
}

export function DependencyPanel({
  ticket,
  dependencies,
}: {
  ticket: string;
  dependencies: Dependency[];
}) {
  const queryClient = useQueryClient();
  const headingId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const inspector = useRef<HTMLElement | null>(null);
  const [released, setReleased] = useState<string | null>(null);
  // A ref, not release.isPending: two clicks in one tick both see the pre-click render.
  const releasing = useRef(false);
  const release = useMutation({
    mutationFn: (blocker: string) => postRelease(ticket, blocker),
    onSettled: () => {
      releasing.current = false;
    },
    // A refusal can mean the blocker already left the list, so the detail reloads.
    onError: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/tickets/" + ticket] });
    },
    onSuccess: async (_result, blocker) => {
      inspector.current = panel.current?.closest("aside") ?? null;
      await queryClient.invalidateQueries({ queryKey: ["/api/tickets/" + ticket] });
      setReleased(blocker);
    },
  });
  // The released row unmounts, so hand focus to the next Release control or the inspector.
  useEffect(() => {
    if (released === null || dependencies.some((d) => d.blocker === released)) return;
    const next = panel.current?.querySelector<HTMLElement>("button[data-release]");
    (next ?? inspector.current)?.focus();
    setReleased(null);
  }, [released, dependencies]);
  if (dependencies.length === 0) return null;
  // The alert describes the refused row, so it goes once that row is gone from the list.
  const refusedRowListed =
    !!release.error && dependencies.some((d) => d.blocker === release.variables);
  return (
    <Card
      ref={panel}
      role="region"
      aria-labelledby={headingId}
      className="gap-3 border-amber-500/50 p-4"
    >
      <h3 id={headingId} className="font-semibold">
        Waiting on other tickets
      </h3>
      <ul className="list-none space-y-3 p-0">
        {dependencies.map((dependency) => (
          <DependencyRow
            key={dependency.blocker}
            dependency={dependency}
            pending={release.isPending}
            onRelease={(blocker) => {
              if (releasing.current) return;
              releasing.current = true;
              release.mutate(blocker);
            }}
          />
        ))}
      </ul>
      {refusedRowListed && (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(release.error, releaseFailure)}
        </p>
      )}
    </Card>
  );
}
