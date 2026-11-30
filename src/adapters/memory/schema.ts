import { z } from "zod";
export const msg = z.looseObject({ id: z.string(), body: z.string(), actor: z.string().nullish() });
export const rpc = z.looseObject({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string()]).nullish(),
  method: z.string().min(1).optional(),
  error: z.object({ message: z.string() }).optional(),
});
