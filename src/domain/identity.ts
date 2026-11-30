import { createHash } from "node:crypto";
export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const limited = (value: unknown, max = 12000) => String(value).slice(-max);
