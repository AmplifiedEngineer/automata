import { z } from "zod";
export const attachmentLimit = 8 * 1024 * 1024;
export const message = z
  .object({
    token: z.uuid(),
    kind: z.enum(["ask", "context", "request", "start", "pause", "resume", "stop", "retry"]),
    text: z.string().trim().max(4000),
    files: z
      .array(
        z.object({
          name: z.string().min(1).max(180),
          type: z.string().max(120),
          base64: z.base64().max(Math.ceil(attachmentLimit / 3) * 4),
        }),
      )
      .max(8),
  })
  .superRefine((v, ctx) => {
    const control = ["start", "pause", "resume", "stop", "retry"].includes(v.kind);
    if (control ? !!v.text || !!v.files.length : !v.text && !v.files.length)
      ctx.addIssue({ code: "custom", message: "Invalid message contents" });
    if (v.files.reduce((n, f) => n + Buffer.byteLength(f.base64, "base64"), 0) > attachmentLimit)
      ctx.addIssue({ code: "custom", message: "Attachments exceed 8 MiB" });
  });
export type Message = z.infer<typeof message>;
