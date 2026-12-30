export type OperatorCommand =
  | { kind: "start" | "pause" | "resume" | "stop" | "retry"; token: string }
  | { kind: "context" | "request" | "release"; token: string; text: string };
export interface Direction {
  id: number;
  kind: "context" | "request";
  body: string;
}
export interface ControlState {
  paused: boolean;
  stopped: boolean;
  revision: number;
  retryRevision: number;
  /** Id of the newest command for the ticket, or 0 when there is none. */
  commandRevision: number;
  /** Blocker keys released since the current operation started. */
  released: string[];
  notes: Direction[];
}
export interface CommandJournal {
  recordOperatorCommand(key: string, input: OperatorCommand): ControlState;
  control(key: string): ControlState;
  workMode(): "running" | "paused" | "stopped";
  setWorkMode(mode: "running" | "paused" | "stopped"): "running" | "paused" | "stopped";
}
