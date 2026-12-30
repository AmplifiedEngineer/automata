/** Names shown for the work an agent does. Other tools keep the name their CLI gives them. */
export const TOOL_NAMES = {
  read: "Read",
  edit: "Edit",
  write: "Write",
  shell: "Shell",
  search: "Search",
  web: "Web",
  mcp: "MCP",
} as const;

export type TokenUsage = {
  /** Input tokens that did not come from the provider's cache. */
  input: number;
  cached: number;
  output: number;
};

/** One thing an agent CLI reported, in the shape every provider maps to. */
export type AgentEvent =
  | { type: "session-started" }
  | { type: "text"; text: string }
  | { type: "tool-started"; call: string; tool: string; target: string }
  | {
      type: "tool-ended";
      call: string;
      failed: boolean;
      output: string;
      /** Present when the CLI may report the end of a call without its start. */
      tool?: string;
      target?: string;
    }
  | { type: "usage"; usage: TokenUsage }
  | { type: "failed"; message: string }
  | { type: "result"; value: unknown };

export type ToolOutputMode = "short" | "full";
export const SHORT_OUTPUT_LIMIT = 4000;
export const SHORT_OUTPUT_DAYS = 30;
export const TARGET_LIMIT = 500;

/** The part of a tool's output to store. Mask the text first, so a cut cannot expose half a secret. */
export function storedOutput(masked: string, mode: ToolOutputMode): string {
  return mode === "full" ? masked : masked.slice(-SHORT_OUTPUT_LIMIT);
}
