import { useQuery } from "@tanstack/react-query";
import { ResultAsync } from "neverthrow";
import { z } from "zod";
import { pollIntervalMs } from "./model";

async function get<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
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

export function usePoll<T>(path: string, schema: z.ZodType<T>) {
  const query = useQuery({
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
