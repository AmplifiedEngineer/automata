export type OperatorCommand =
  | { kind: "pause" | "resume" | "retry"; token: string }
  | { kind: "context" | "request"; token: string; text: string };
export interface Direction {
  id: number;
  kind: "context" | "request";
  body: string;
}
export interface ControlState {
  paused: boolean;
  revision: number;
  retryRevision: number;
  notes: Direction[];
}
export interface CommandJournal {
  recordOperatorCommand(key: string, input: OperatorCommand): ControlState;
  control(key: string): ControlState;
}
