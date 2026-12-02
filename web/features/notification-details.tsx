import { useEffect, useRef } from "react";
import { ExternalLink, X } from "lucide-react";
import { Button } from "../components/ui/button";

type Notification = {
  key: string;
  kind: string;
  at: string;
  message?: string | null;
  details?: Record<string, unknown> | null;
};

function label(value: string) {
  return value.replaceAll(/([a-z])([A-Z])/g, "$1 $2").replaceAll("-", " ");
}

function Value({ value }: { value: unknown }) {
  if (value == null || typeof value === "boolean" || typeof value === "number")
    return <span>{String(value)}</span>;
  if (typeof value === "string")
    return <p className="m-0 whitespace-pre-wrap break-words">{value}</p>;
  if (Array.isArray(value))
    return (
      <ul className="my-1 list-disc space-y-1 pl-5">
        {value.map((item, index) => (
          <li className="break-words" key={index}>
            <Value value={item} />
          </li>
        ))}
      </ul>
    );
  return (
    <dl className="my-1 space-y-2 border-l pl-3">
      {Object.entries(value).map(([key, item]) => (
        <div className="min-w-0" key={key}>
          <dt className="text-xs capitalize text-muted-foreground">{label(key)}</dt>
          <dd className="m-0 break-words text-sm">
            <Value value={item} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function NotificationDetails({
  notification,
  onClose,
  onOpenTicket,
}: {
  notification: Notification;
  onClose: () => void;
  onOpenTicket: (key: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);

  const details = notification.details ?? {};
  const kindLabel =
    notification.kind === "error"
      ? "Error"
      : notification.kind === "approval-requested"
        ? "Plan approval needed"
        : notification.kind === "completed-change"
          ? "PR ready for review"
          : notification.kind === "blocked"
            ? "Operator action required"
            : notification.kind === "question"
              ? "Needs your input"
              : label(notification.kind);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="notification-detail-title"
      className="m-0 h-dvh w-screen max-h-dvh max-w-none overflow-hidden bg-transparent p-0 text-foreground backdrop:bg-black/40 backdrop:backdrop-blur-sm sm:m-auto sm:h-[90dvh] sm:w-[90vw] sm:max-h-[90dvh] sm:rounded-xl sm:border sm:bg-card"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === dialog.current) onClose();
      }}
    >
      <section className="flex h-full min-h-0 flex-col bg-card text-card-foreground">
        <header className="flex items-start justify-between gap-4 border-b bg-muted/50 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <p className="m-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {kindLabel} · {notification.key}
            </p>
            <h2 id="notification-detail-title" className="mt-1 break-words text-lg font-semibold">
              {notification.message || kindLabel}
            </h2>
            <time className="mt-1 block text-xs text-muted-foreground">
              {new Date(notification.at).toLocaleString()}
            </time>
          </div>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Close notification details"
            onClick={onClose}
          >
            <X />
          </Button>
        </header>
        <div className="min-h-0 flex-1 space-y-5 overflow-auto p-4 sm:p-6">
          {Object.entries(details).length ? (
            <dl className="space-y-4">
              {Object.entries(details).map(([key, value]) => (
                <div className="min-w-0 border-b pb-3 last:border-0" key={key}>
                  <dt className="mb-1 text-xs font-medium capitalize text-muted-foreground">
                    {label(key)}
                  </dt>
                  <dd className="m-0 break-words text-sm leading-relaxed">
                    <Value value={value} />
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">No additional details were recorded.</p>
          )}
          {notification.key !== "Dashboard" && (
            <Button
              onClick={() => {
                onClose();
                onOpenTicket(notification.key);
              }}
            >
              Open ticket <ExternalLink />
            </Button>
          )}
        </div>
      </section>
    </dialog>
  );
}
