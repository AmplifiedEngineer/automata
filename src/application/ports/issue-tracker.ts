export interface DiscoveredIssue {
  id: string;
  key: string;
  project: string;
  summary: string;
  url: string;
  status?: string | null;
}
export interface TrackerIssue extends Omit<DiscoveredIssue, "id"> {
  description: string;
  status?: string | null;
  assignee?: string | null;
  reporter?: string | null;
  comments: Array<{ id: string; actor?: string; body: string }>;
}
export interface IssueTracker {
  readonly type: string;
  readonly namespace: string;
  currentUser(): Promise<string>;
  discover(): Promise<DiscoveredIssue[]>;
  statuses?(project: string): Promise<string[]>;
  issue(key: string): Promise<TrackerIssue>;
  transition?(
    key: string,
    status: string,
    expected: { assignee: string; source: string },
  ): Promise<void>;
  post(key: string, body: string): Promise<{ id: string | number }>;
}
