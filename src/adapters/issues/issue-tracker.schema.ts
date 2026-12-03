import { z } from "zod";
import { text, key, projectKey } from "#/src/adapters/configuration/schema.ts";
export const discovered = z.array(
  z.object({
    key,
    project: projectKey,
    id: text,
    summary: z.string(),
    url: z.url({ protocol: /^https$/ }),
    status: z.string().nullish(),
  }),
);
export const issue = z.object({
  key,
  project: projectKey,
  summary: z.string(),
  description: z.string(),
  url: z.url({ protocol: /^https$/ }),
  status: z.string().nullable(),
  assignee: text.nullish(),
  reporter: text.nullish(),
  comments: z.array(z.object({ id: text, actor: text.nullish(), body: z.string() })),
});
const msg = z.looseObject({ id: z.string(), body: z.string(), actor: z.string().nullish() });
export const pull = z.discriminatedUnion("state", [
  z.looseObject({
    state: z.literal("OPEN"),
    url: z.url({ protocol: /^https$/ }),
    headRefOid: text,
    mergeable: z.enum(["MERGEABLE", "UNKNOWN", "CONFLICTING"]),
    general: z.array(msg),
    threads: z.array(
      z.looseObject({
        id: text,
        path: z.string().optional(),
        line: z.number().nullish(),
        outdated: z.boolean().optional(),
        hunk: z.string().optional(),
        comments: z.array(msg),
      }),
    ),
  }),
  z.looseObject({ state: z.enum(["CLOSED", "MERGED"]) }),
]);
export function parse<S extends z.ZodType>(schema: S, value: unknown, source: string): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success)
    throw Error(
      source + ": " + result.error.issues.map((e) => e.path.join(".") + " " + e.message).join(", "),
    );
  return result.data;
}
