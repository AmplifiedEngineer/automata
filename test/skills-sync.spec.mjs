import { describe, expect, test } from "bun:test";
import { latestTagFromRefs } from "../scripts/sync-ae-skills.mjs";

describe("latestTagFromRefs", () => {
  test("selects the highest stable version numerically", () => {
    const sha = "a".repeat(40);
    const refs = [
      `${sha} refs/tags/v0.9.0`,
      `${sha} refs/tags/v0.15.0`,
      `${sha} refs/tags/v0.10.0`,
      `${sha} refs/tags/v0.16.0-rc.1`,
      `${sha} refs/heads/main`,
    ].join("\n");

    expect(latestTagFromRefs(refs)).toBe("v0.15.0");
  });

  test("fails when no stable version tags exist", () => {
    const sha = "a".repeat(40);
    expect(() => latestTagFromRefs(`${sha} refs/tags/v0.16.0-rc.1`)).toThrow(
      "Upstream has no stable version tags",
    );
  });
});
