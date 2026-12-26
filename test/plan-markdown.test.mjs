import { test } from "node:test";
import assert from "node:assert/strict";
import { planFilePath } from "../src/domain/plan-markdown.ts";

test("plan file path stays platform independent and trims root separators", () => {
  assert.equal(
    planFilePath("/tmp/checkout/", "DEMO-1", "v2"),
    "/tmp/checkout/.ae/plans/demo-1-v2.md",
  );
});
