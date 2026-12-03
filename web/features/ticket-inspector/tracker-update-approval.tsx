import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "#/web/components/ui/button";
import { Card } from "#/web/components/ui/card";
import { errorMessage } from "#/web/features/error-message";

type Update = {
  id: string;
  event: "workStarted" | "needsInput" | "readyForReview";
  status: string;
  source: string;
};
const eventNames: Record<Update["event"], string> = {
  workStarted: "Work started",
  needsInput: "Needs input",
  readyForReview: "Ready for review",
};

export function TrackerUpdateApproval({ ticket, update }: { ticket: string; update: Update }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function decide(decision: "approve" | "reject") {
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(`/api/tickets/${ticket}/tracker-update-approval`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: update.id, decision }),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error ?? "Could not save tracker update decision");
      await queryClient.invalidateQueries({ queryKey: ["/api/tickets/" + ticket] });
      await queryClient.invalidateQueries({ queryKey: ["/api/overview"] });
      setNotice(
        decision === "approve" ? "Tracker status updated." : "Tracker status update rejected.",
      );
    } catch (error) {
      setNotice(errorMessage(error, "Could not save tracker update decision."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="gap-3 border-amber-500/50 p-4" aria-labelledby={`tracker-update-${update.id}`}>
      <div>
        <h3 id={`tracker-update-${update.id}`} className="font-semibold">
          {eventNames[update.event]} status update needs approval
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Approve changing the issue tracker status from “{update.source}” to “{update.status}”.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => decide("approve")}>
          Approve status update
        </Button>
        <Button disabled={busy} variant="outline" onClick={() => decide("reject")}>
          Reject
        </Button>
      </div>
      {notice && (
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
    </Card>
  );
}
