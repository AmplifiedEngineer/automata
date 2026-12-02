// Explicit live smoke test. Uses its own repository scope and leaves one diagnostic memory in Liam.
import { randomUUID } from "node:crypto";
import { Liam, repoScope } from "./adapters/memory/liam.ts";
import { configuration as config } from "./adapters/configuration/libsql-config.ts";
import { automataConfigPath } from "./adapters/configuration/paths.ts";
import { loadConfigurationEnvironment } from "./adapters/configuration/environment.ts";

const path = process.env.AE_CONFIG || automataConfigPath();
await loadConfigurationEnvironment(path);
const c = await config(path);
const memory = new Liam(c);
const scope = repoScope("diagnostics/" + randomUUID());
const text = "A diagnostic parser preserves empty input.";
try {
  await memory.call("remember", {
    scope,
    kind: "fact",
    subject: "smoke/" + scope,
    label: "Diagnostic parser",
    content: text,
  });
  const result = await memory.call("recall", {
    scope,
    query: "diagnostic parser empty input",
    k: 1,
  });
  if (!/diagnostic parser/i.test(result.text))
    throw Error("Liam did not return the diagnostic memory");
  console.log(
    "Liam stored and recalled the diagnostic memory." +
      (result.degraded.length ? " Retrieval reported " + result.degraded.join(", ") + "." : ""),
  );
} finally {
  memory.close();
}
