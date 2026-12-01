// Transitions are recorded with the aggregate and its evidence in one journal transaction.
export type Phase =
  | "plan"
  | "approval"
  | "build"
  | "checks"
  | "review"
  | "publish"
  | "receipt"
  | "message";
const transitions: Record<Phase, readonly Phase[]> = {
  plan: ["approval", "build", "message"],
  approval: ["build", "plan", "message"],
  build: ["checks", "message"],
  checks: ["review", "build", "message"],
  review: ["publish", "build", "message"],
  publish: ["receipt"],
  receipt: [],
  message: [],
};

export function transition(operation: { phase: Phase }, next: Phase) {
  if (!transitions[operation.phase]?.includes(next)) {
    throw Error("Invalid workflow transition from phase " + operation.phase + " to " + next);
  }
  operation.phase = next;
}
