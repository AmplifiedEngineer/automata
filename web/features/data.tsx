import { useQuery } from "@tanstack/react-query";
import { ResultAsync } from "neverthrow";
import { z } from "zod";
import { pollIntervalMs } from "./model";

async function get<TSchema extends z.ZodType>(
  path: string,
  schema: TSchema,
  signal: AbortSignal,
): Promise<z.infer<TSchema>> {
  const request = fetch(path, { signal }).then(async (response) => {
    if (!response.ok) throw Error("Dashboard data unavailable");
    return schema.parse(await response.json());
  });
  const result = await ResultAsync.fromPromise(request, (error) =>
    error instanceof Error ? error : Error("Dashboard data unavailable"),
  );
  return result.match(
    (data) => data,
    (error) => {
      throw error;
    },
  );
}

export function usePoll<TSchema extends z.ZodType>(path: string, schema: TSchema) {
  const query = useQuery<z.infer<TSchema>, Error>({
    queryKey: [path],
    queryFn: ({ signal }) => get(path, schema, signal),
    enabled: Boolean(path),
    refetchInterval: pollIntervalMs,
    refetchIntervalInBackground: true,
    retry: false,
  });
  return {
    data: query.data ?? null,
    error: query.error ? "Connection lost. Retrying…" : null,
  };
}
