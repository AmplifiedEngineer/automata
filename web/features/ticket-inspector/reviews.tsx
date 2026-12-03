import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "#/web/components/ui/button";
import { Card } from "#/web/components/ui/card";
import { Textarea } from "#/web/components/ui/textarea";
import { errorMessage } from "#/web/features/error-message";

export function PlanReview({
  ticket,
  markdown,
  reviewQueued = false,
}: {
  ticket: string;
  markdown: string;
  reviewQueued?: boolean;
}) {
  const queryClient = useQueryClient();
  const [comment, setComment] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviewSaved, setReviewSaved] = useState(reviewQueued);
  useEffect(() => {
    if (reviewQueued) {
      setReviewSaved(true);
      setStatus(
        "Your decision is saved. The worker will update this ticket when it picks up the review.",
      );
    }
  }, [reviewQueued]);
  async function decide(action: "approve" | "request-changes" | "reject") {
    if (action !== "approve" && !comment.trim()) {
      setStatus("Add a comment before requesting changes or rejecting this plan.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(`/api/tickets/${ticket}/plan-review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, comment: comment.trim() }),
      });
      if (!response.ok)
        throw Error((await response.json()).error ?? "Plan review could not be saved");
      void queryClient.invalidateQueries({ queryKey: ["/api/overview"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/tickets/" + ticket] });
      setStatus(
        action === "approve"
          ? "Plan approved. The worker will update this ticket when it picks up the review."
          : action === "reject"
            ? "Plan rejected and the workstream paused."
            : "Changes requested. The planner will revise the plan.",
      );
      setReviewSaved(true);
      setComment("");
    } catch (error) {
      setStatus(errorMessage(error, "Plan review could not be saved."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="gap-4 p-4" aria-labelledby="plan-review-heading">
      <div>
        <h3 id="plan-review-heading" className="text-base font-semibold">
          Plan review
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Review the proposed work before the implementer starts.
        </p>
      </div>
      <div className="max-h-[55vh] overflow-auto rounded-md border bg-background p-4 text-sm leading-6">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            h1: ({ children }) => (
              <h1 className="mb-4 text-2xl font-bold tracking-tight">{children}</h1>
            ),
            h2: ({ children }) => (
              <h2 className="mb-2 mt-6 text-lg font-semibold tracking-tight">{children}</h2>
            ),
            h3: ({ children }) => <h3 className="mb-2 mt-4 font-semibold">{children}</h3>,
            p: ({ children }) => <p className="my-2">{children}</p>,
            ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-6">{children}</ul>,
            ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-6">{children}</ol>,
            li: ({ children }) => <li className="pl-1">{children}</li>,
            table: ({ children }) => (
              <div className="my-3 overflow-x-auto">
                <table className="w-full border-collapse text-left">{children}</table>
              </div>
            ),
            th: ({ children }) => <th className="border px-2 py-1 font-semibold">{children}</th>,
            td: ({ children }) => <td className="border px-2 py-1 align-top">{children}</td>,
            code: ({ children }) => (
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">
                {children}
              </code>
            ),
            a: ({ href, children }) => (
              <a
                className="text-primary underline underline-offset-4"
                href={href}
                target="_blank"
                rel="noreferrer"
              >
                {children}
              </a>
            ),
          }}
        >
          {markdown}
        </ReactMarkdown>
      </div>
      <label className="grid gap-2 text-sm font-medium">
        Review comment{" "}
        <Textarea
          value={comment}
          maxLength={4000}
          onChange={(event) => setComment(event.target.value)}
          placeholder="Required when requesting changes or rejecting"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || reviewSaved} onClick={() => decide("approve")}>
          {busy ? "Saving…" : reviewSaved ? "Decision saved" : "Approve plan"}
        </Button>
        <Button
          variant="outline"
          disabled={busy || reviewSaved || !comment.trim()}
          onClick={() => decide("request-changes")}
        >
          Request changes
        </Button>
        <Button
          variant="destructive"
          disabled={busy || reviewSaved || !comment.trim()}
          onClick={() => decide("reject")}
        >
          Reject plan
        </Button>
      </div>
      {status && (
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {status}
        </p>
      )}
    </Card>
  );
}
export function TicketCommentApproval({
  ticket,
  action,
}: {
  ticket: string;
  action: { id: string; action: string; details: string };
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false),
    [status, setStatus] = useState("");
  async function decide(decision: "approve" | "reject") {
    setBusy(true);
    setStatus("");
    try {
      const response = await fetch(`/api/tickets/${ticket}/comment-approval`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: action.id, decision }),
      });
      if (!response.ok)
        throw Error((await response.json()).error ?? "Could not save comment decision");
      void queryClient.invalidateQueries({ queryKey: ["/api/overview"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/tickets/" + ticket] });
      setStatus(
        decision === "approve"
          ? "Comment approved. The worker can now post it."
          : "Comment rejected. The worker will not post it.",
      );
    } catch (error) {
      setStatus(errorMessage(error, "Could not save the comment decision."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="gap-3 border-amber-500/50 p-4" aria-labelledby="ticket-comment-approval">
      <div>
        <h3 id="ticket-comment-approval" className="font-semibold">
          Ticket comment needs your approval
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          The harness will not post this comment until you approve it.
        </p>
      </div>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted p-3 text-sm">
        {action.details}
      </pre>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => decide("approve")}>
          Approve and post
        </Button>
        <Button disabled={busy} variant="outline" onClick={() => decide("reject")}>
          Reject comment
        </Button>
      </div>
      {status && (
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {status}
        </p>
      )}
    </Card>
  );
}
