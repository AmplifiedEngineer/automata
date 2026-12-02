import { z } from "zod";
export const controlCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.enum(["start", "pause", "resume", "stop", "retry"]), token: z.uuid() }),
  z.strictObject({
    kind: z.enum(["context", "request"]),
    token: z.uuid(),
    text: z.string().trim().min(1).max(4000),
  }),
]);
export const question = z.strictObject({ question: z.string().trim().min(1).max(4000) });
