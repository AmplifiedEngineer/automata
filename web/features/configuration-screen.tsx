import { useEffect, useState } from "react";
import { ArrowLeft, Save } from "lucide-react";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { errorMessage } from "./error-message";

type Values = Record<string, string>;
type Field = readonly [string, string, options?: readonly string[]];
const groups: { title: string; fields: readonly Field[] }[] = [
  {
    title: "Issue tracker",
    fields: [
      ["tracker", "Tracker", ["jira", "linear", "github"]],
      ["trackerUrl", "Jira site URL"],
      ["status", "Pickup status or label"],
      ["jiraWorking", "Jira working status"],
      ["jiraInput", "Jira needs input status"],
      ["jiraReview", "Jira review status"],
      ["workStartedGate", "Work started update", ["manual", "automatic"]],
      ["needsInputGate", "Needs input update", ["manual", "automatic"]],
      ["readyForReviewGate", "Ready for review update", ["manual", "automatic"]],
      ["githubHost", "GitHub host"],
      ["githubOrg", "GitHub organization"],
    ],
  },
  {
    title: "Project",
    fields: [
      ["projectKey", "Project key"],
      ["repo", "Code repository"],
      ["issueRepo", "Issue repository"],
      ["base", "Base branch"],
      ["image", "Verification image"],
      ["checkCommand", "Verification command"],
    ],
  },
  {
    title: "Agents and containers",
    fields: [
      ["planProvider", "Planner", ["codex", "claude"]],
      ["implementProvider", "Implementer", ["codex", "claude"]],
      ["reviewProvider", "Reviewer", ["codex", "claude"]],
      ["writeProvider", "Writer", ["codex", "claude"]],
      ["askProvider", "Question agent", ["codex", "claude"]],
      ["container", "Container runtime", ["podman", "docker"]],
      ["agentExecution", "Agent execution", ["container", "host"]],
      ["agentImageSource", "Agent image source", ["build", "pull"]],
      ["agentImage", "Agent image"],
      ["agentContainerMemory", "Agent memory limit"],
      ["agentContainerCpus", "Agent CPU limit"],
      ["maxParallelWorkstreams", "Parallel workstreams"],
      ["maxConcurrentChecks", "Parallel verification containers"],
    ],
  },
  {
    title: "Local services and storage",
    fields: [
      ["tenant", "Tenant ID"],
      ["registryUrl", "Configuration database"],
      ["stateDir", "State directory"],
      ["liamBinary", "Liam executable"],
      ["dashboardPort", "Dashboard port"],
    ],
  },
] as const;
const selectFields = new Set([
  "tracker",
  "planProvider",
  "implementProvider",
  "reviewProvider",
  "writeProvider",
  "askProvider",
  "container",
  "agentExecution",
  "agentImageSource",
  "workStartedGate",
  "needsInputGate",
  "readyForReviewGate",
]);

export function ConfigurationScreen({ onClose }: { onClose: () => void }) {
  const [values, setValues] = useState<Values>({}),
    [trackerStatuses, setTrackerStatuses] = useState<string[]>([]),
    [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false),
    [notice, setNotice] = useState("");
  useEffect(() => {
    let active = true;
    fetch("/api/configuration")
      .then(async (response) => {
        if (!response.ok) throw Error("Could not load configuration");
        return response.json();
      })
      .then((data) => {
        if (active)
          setValues(
            Object.fromEntries(
              Object.entries(data).map(([key, value]) => [key, String(value ?? "")]),
            ),
          );
      })
      .catch((error) => {
        if (active) setNotice(errorMessage(error, "Could not load configuration."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    const project = values.projectKey;
    if (!project) return;
    let active = true;
    fetch("/api/configuration/statuses?project=" + encodeURIComponent(project))
      .then(async (response) => {
        if (!response.ok) throw Error("Could not load tracker statuses");
        return response.json();
      })
      .then((result: { statuses?: unknown }) => {
        if (active && Array.isArray(result.statuses))
          setTrackerStatuses(
            result.statuses.filter((value): value is string => typeof value === "string"),
          );
      })
      .catch(() => {
        if (active) setTrackerStatuses([]);
      });
    return () => {
      active = false;
    };
  }, [values.projectKey, values.tracker]);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setNotice("");
    const payload: Record<string, string | number> = { ...values };
    for (const field of [
      "githubOrg",
      "issueRepo",
      "liamBinary",
      "trackerUrl",
      "jiraWorking",
      "jiraInput",
      "jiraReview",
      "workStartedGate",
      "needsInputGate",
      "readyForReviewGate",
    ])
      if (!payload[field]) delete payload[field];
    for (const field of [
      "agentContainerCpus",
      "maxParallelWorkstreams",
      "maxConcurrentChecks",
      "dashboardPort",
    ])
      payload[field] = Number(payload[field]);
    try {
      const response = await fetch("/api/configuration", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error ?? "Could not save configuration");
      setNotice("Configuration saved. Restart the worker and dashboard to apply runtime changes.");
    } catch (error) {
      setNotice(errorMessage(error, "Could not save configuration."));
    } finally {
      setSaving(false);
    }
  }
  return (
    <main
      className="fixed inset-0 z-50 overflow-y-auto bg-background"
      aria-labelledby="configuration-title"
    >
      <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-5 md:px-8 md:py-8">
        <div className="flex items-center justify-between gap-3">
          <Button variant="ghost" onClick={onClose}>
            <ArrowLeft size={16} />
            Back to workbench
          </Button>
          <span className="text-xs text-muted-foreground">Changes are stored locally</span>
        </div>
        <header>
          <p className="text-sm font-medium text-primary">AE WORKBENCH</p>
          <h1 id="configuration-title" className="mt-1 text-3xl font-semibold tracking-tight">
            Configuration
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
            Review and change the tracker, project, agent, container, and local service values from
            initial setup. Provider credentials stay in private local files and are never shown on
            this screen.
          </p>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
            Automata tracks its own queue and stage state. Choose whether each tracker status update
            waits for your approval or runs automatically. Available status choices are loaded from
            the configured tracker when supported.
          </p>
        </header>
        {loading ? (
          <p role="status">Loading configuration…</p>
        ) : (
          <form className="space-y-5" onSubmit={save}>
            {groups.map((group) => (
              <Card key={group.title} className="gap-4 p-5">
                <h2 className="text-lg font-semibold">{group.title}</h2>
                <div className="grid gap-4 sm:grid-cols-2">
                  {group.fields.map(([key, label, options]) => (
                    <label className="grid gap-2 text-sm" key={key}>
                      <span>{label}</span>
                      {selectFields.has(key) ? (
                        <select
                          className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                          aria-label={label}
                          value={values[key] ?? ""}
                          onChange={(event) => setValues({ ...values, [key]: event.target.value })}
                        >
                          {options?.map((option) => (
                            <option key={option} value={option}>
                              {option}
                            </option>
                          ))}
                        </select>
                      ) : ["status", "jiraWorking", "jiraInput", "jiraReview"].includes(key) &&
                        trackerStatuses.length ? (
                        <select
                          className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                          aria-label={label}
                          value={values[key] ?? ""}
                          onChange={(event) => setValues({ ...values, [key]: event.target.value })}
                        >
                          {!trackerStatuses.includes(values[key] ?? "") && values[key] && (
                            <option value={values[key]}>{values[key]} (current value)</option>
                          )}
                          {!values[key] && <option value="">Select a tracker status</option>}
                          {trackerStatuses.map((status) => (
                            <option key={status} value={status}>
                              {status}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Input
                          aria-label={label}
                          value={values[key] ?? ""}
                          required={
                            !new Set([
                              "githubOrg",
                              "issueRepo",
                              "liamBinary",
                              "trackerUrl",
                              "jiraWorking",
                              "jiraInput",
                              "jiraReview",
                            ]).has(key)
                          }
                          onChange={(event) => setValues({ ...values, [key]: event.target.value })}
                        />
                      )}
                    </label>
                  ))}
                </div>
              </Card>
            ))}
            <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t bg-background/95 py-4 backdrop-blur">
              <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
                {notice}
              </p>
              <Button type="submit" disabled={saving}>
                <Save size={16} />
                {saving ? "Saving…" : "Save configuration"}
              </Button>
            </div>
          </form>
        )}
      </div>
    </main>
  );
}
