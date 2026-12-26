import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { latestTagFromRefs, validateSnapshot } from "../scripts/sync-ae-skills.mjs";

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

    assert.equal(latestTagFromRefs(refs), "v0.15.0");
  });

  test("fails when no stable version tags exist", () => {
    const sha = "a".repeat(40);
    assert.throws(() => latestTagFromRefs(`${sha} refs/tags/v0.16.0-rc.1`), {
      message: "Upstream has no stable version tags",
    });
  });
});

describe("validateSnapshot", () => {
  const commit = "a".repeat(40);
  const manifest = { version: "0.15.0" };
  const validSnapshot = {
    pins: { skills: commit },
    commit,
    currentManifest: manifest,
    upstreamManifest: manifest,
    differences: [],
    tag: "v0.15.0",
  };

  test("accepts a matching pin, manifest, and snapshot", () => {
    assert.doesNotThrow(() => validateSnapshot(validSnapshot));
  });

  test("rejects a commit pin that does not match the tag", () => {
    assert.throws(() => validateSnapshot({ ...validSnapshot, pins: { skills: "b".repeat(40) } }), {
      message: `pins.json points to ${"b".repeat(40)}, but v0.15.0 resolves to ${commit}`,
    });
  });

  test("rejects a vendored manifest version that does not match", () => {
    assert.throws(
      () => validateSnapshot({ ...validSnapshot, currentManifest: { version: "0.14.0" } }),
      { message: "Vendored plugin version 0.14.0 does not match v0.15.0" },
    );
  });

  test("rejects snapshot content differences", () => {
    assert.throws(
      () => validateSnapshot({ ...validSnapshot, differences: ["skills/example/SKILL.md"] }),
      { message: "resources/ae differs from v0.15.0: skills/example/SKILL.md" },
    );
  });
});
