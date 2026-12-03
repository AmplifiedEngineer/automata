import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Button } from "#/web/components/ui/button";
import { Input } from "#/web/components/ui/input";
import { Textarea } from "#/web/components/ui/textarea";
import { errorMessage } from "#/web/features/error-message";

export function Composer({ ticket, closed }: { ticket: string; closed: boolean }) {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState(closed ? "ask" : "request"),
    [text, setText] = useState(""),
    [files, setFiles] = useState<File[]>([]),
    [busy, setBusy] = useState(false),
    [feedback, setFeedback] = useState("");
  const token = React.useRef(crypto.randomUUID());
  function change() {
    token.current = crypto.randomUUID();
    setFeedback("");
  }
  function attach(incoming: File[]) {
    const all = [...files, ...incoming];
    if (all.length > 8 || all.reduce((n, f) => n + f.size, 0) > 8 * 1024 * 1024) {
      setFeedback("Attach up to eight files totalling 8 MiB.");
      return;
    }
    change();
    setFiles(all);
  }
  async function send(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const command = text.trim().match(/^\/(start|pause|resume|stop|retry)$/)?.[1] ?? kind;
    const control = ["start", "pause", "resume", "stop", "retry"].includes(command);
    if (control && files.length) {
      setFeedback("Remove attachments before pausing or resuming.");
      return;
    }
    setBusy(true);
    try {
      const uploads = await Promise.all(
        files.map(async (f) => ({
          name: f.name,
          type: f.type,
          base64: await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(",")[1]);
            reader.onerror = () => reject(Error("Could not read " + f.name));
            reader.readAsDataURL(f);
          }),
        })),
      );
      const r = await fetch("/api/tickets/" + ticket + "/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: token.current,
          kind: command,
          text: control ? "" : text,
          files: uploads,
        }),
      });
      if (!r.ok) throw Error((await r.json()).error);
      void queryClient.invalidateQueries({ queryKey: ["/api/overview"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/tickets/" + ticket] });
      change();
      setText("");
      setFiles([]);
      setFeedback(
        command === "ask"
          ? "Question queued."
          : command === "retry"
            ? "Retry requested."
            : control
              ? "Control recorded."
              : "Direction recorded.",
      );
    } catch (err) {
      setFeedback(errorMessage(err, "Could not send the message."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={send} className="space-y-3 border-t border-border pt-4">
      <fieldset disabled={busy} className="space-y-3">
        <label className="grid gap-2 text-sm font-medium">
          Message intent{" "}
          <select
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm font-normal text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            value={kind}
            onChange={(e) => {
              change();
              setKind(e.target.value);
            }}
          >
            {!closed && (
              <>
                <option value="request">Steer the work</option>
                <option value="context">Add context</option>
              </>
            )}
            <option value="ask">Ask a question</option>
          </select>
        </label>
        <Textarea
          aria-label="Message"
          placeholder="Write a message, paste a file, or type /start, /pause, /stop or /retry…"
          value={text}
          maxLength={4000}
          onChange={(e) => {
            change();
            setText(e.target.value);
          }}
          onPaste={(e) => {
            const items = Array.from(e.clipboardData.files);
            if (items.length) {
              e.preventDefault();
              attach(items);
            }
          }}
        />
        <label className="grid gap-2 text-sm font-medium">
          Attach files{" "}
          <Input
            type="file"
            multiple
            onChange={(e) => {
              attach(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
        </label>
        {files.map((f, i) => (
          <Button
            variant="outline"
            size="sm"
            type="button"
            key={i}
            onClick={() => {
              change();
              setFiles(files.filter((_, n) => n !== i));
            }}
          >
            {f.name} <X />
          </Button>
        ))}
        <Button disabled={busy || (!text.trim() && !files.length)}>Send message</Button>
      </fieldset>
      <p role="status">{feedback}</p>
    </form>
  );
}
