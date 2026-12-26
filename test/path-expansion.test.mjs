import { test } from "node:test";
import assert from "node:assert/strict";
import { expandHomePath } from "../src/adapters/configuration/paths.ts";

test("expands home shorthand at the start of a path", () => {
  assert.equal(
    expandHomePath("~/settings/config.db", "/Users/operator"),
    "/Users/operator/settings/config.db",
  );
  assert.equal(
    expandHomePath("$HOME/settings/config.db", "/Users/operator"),
    "/Users/operator/settings/config.db",
  );
  assert.equal(
    expandHomePath("${HOME}/settings/config.db", "/Users/operator"),
    "/Users/operator/settings/config.db",
  );
  assert.equal(
    expandHomePath("relative/$HOME/settings", "/Users/operator"),
    "relative//Users/operator/settings",
  );
  assert.equal(expandHomePath("~other/settings", "/Users/operator"), "~other/settings");
});
