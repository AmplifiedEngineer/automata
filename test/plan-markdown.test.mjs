import { test } from "node:test";
import assert from "node:assert/strict";
import { planFilePath, planMarkdown } from "../src/domain/plan-markdown.ts";

test("plan file path stays platform independent and trims root separators", () => {
  assert.equal(
    planFilePath("/tmp/checkout/", "DEMO-1", "v2"),
    "/tmp/checkout/.ae/plans/demo-1-v2.md",
  );
});

const storedPlan = { decision: "build", report: "Report.", optimisations: [], lesson: "" };

test("a stored plan without expected paths still renders", () => {
  // Arrange
  const plan = storedPlan;
  // Act
  const markdown = planMarkdown("DEMO-1", plan);
  // Assert
  assert.match(markdown, /## Expected paths\n- None identified\./);
});

test("expected paths are listed in the plan markdown", () => {
  // Arrange
  const plan = { ...storedPlan, expectedPaths: ["src/a.ts", "src/lib/"] };
  // Act
  const markdown = planMarkdown("DEMO-1", plan);
  // Assert
  assert.match(markdown, /## Expected paths\n- src\/a\.ts\n- src\/lib\//);
});
