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
  /** Blocker keys the operator released this ticket from. */
  released: string[];
  notes: Direction[];
}
export interface CommandJournal {
  recordOperatorCommand(key: string, input: OperatorCommand): ControlState;
  control(key: string): ControlState;
  workMode(): "running" | "paused" | "stopped";
  setWorkMode(mode: "running" | "paused" | "stopped"): "running" | "paused" | "stopped";
}
