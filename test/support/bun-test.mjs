import { test as bunTest } from "bun:test";

export function test(name, optionsOrRun, maybeRun) {
  const run = typeof optionsOrRun === "function" ? optionsOrRun : maybeRun;
  const options = typeof optionsOrRun === "function" ? undefined : optionsOrRun;
  bunTest(
    name,
    async () => {
      const cleanups = [];
      try {
        return await run({ after: (cleanup) => cleanups.push(cleanup) });
      } finally {
        for (const cleanup of cleanups.reverse()) await cleanup();
      }
    },
    options,
  );
}
