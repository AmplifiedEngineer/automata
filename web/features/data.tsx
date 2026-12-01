import { useEffect, useState } from "react";
import { ResultAsync } from "neverthrow";
import { z } from "zod";
import { pollIntervalMs } from "./model";

export async function get<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
  const r = await fetch(path, { signal });
  if (!r.ok) throw Error("Dashboard data unavailable");
  return schema.parse(await r.json());
}
export function usePoll<T>(path: string, schema: z.ZodType<T>) {
  const [state, set] = useState<{ path: string; data: T | null; error: string | null }>({
    path,
    data: null,
    error: null,
  });
  useEffect(() => {
    if (!path) return;
    let live = true,
      timer;
    const ctrl = new AbortController();
    const run = async () => {
      const result = await ResultAsync.fromPromise(
        get(path, schema, ctrl.signal),
        () => Error("Dashboard data unavailable"),
      );
      try {
        if (!live) return;
        if (result.isOk()) {
          set({ path, data: result.value, error: null });
        } else {
          set((old) => ({
            path,
            data: old.path === path ? old.data : null,
            error: "Connection lost. Retrying…",
          }));
        }
      } finally {
        if (live) timer = setTimeout(run, pollIntervalMs);
      }
    };
    run();
    return () => {
      live = false;
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [path, schema]);
  return state.path === path ? state : { data: null, error: null };
}
