import type { TicketDetail, WorkItem } from "../../web/features/schemas";

export function backlogTicket(): WorkItem {
  return {
    key: "DEMO-1",
    summary: "Make the dashboard easier to scan",
    repo: "owner/project",
    stage: "queued",
    inBacklog: true,
    queuePriority: null,
    issueUrl: null,
    pr: null,
  };
}

export function queuedTicket(): WorkItem {
  return {
    key: "DEMO-2",
    summary: "Keep the queue actions close at hand",
    repo: "owner/project",
    stage: "queued",
    inBacklog: false,
    queuePriority: 1,
    issueUrl: null,
    pr: null,
  };
}

export function overviewWith(jobs: WorkItem[]) {
  return {
    tenant: "test-tenant",
    tracker: "jira",
    activeStatus: "In Progress",
    capacity: 2,
    checkCapacity: 1,
    globalMode: "running" as const,
    preferences: { contentWidth: "centered" as const },
    daemon: {
      status: "running",
      error: null,
      lastPoll: Date.now(),
      active: [],
      queued: [],
      checks: { active: 0, waiting: 0, capacity: 1 },
    },
    notifications: [],
    jobs,
  };
}

export function detailFor(job: WorkItem): TicketDetail {
  return {
    ...job,
    messages: [],
    pendingTicketComment: null,
    pendingTrackerUpdates: [],
    blockedReason: null,
    runBudgets: { totalSeconds: 900, extraSeconds: 0 },
    conversation: [],
    agentRuns: [],
    control: { paused: false, stopped: false, revision: 0, retryRevision: 0, notes: [] },
    checkpoint: "implement",
    provider: "codex",
    branch: "feature/dashboard",
    worktree: null,
    questions: [],
    approval: null,
    dashboardReview: null,
    planMarkdown: null,
    events: [],
  };
}
