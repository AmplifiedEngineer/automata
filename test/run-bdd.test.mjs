import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCucumberArgs } from "../scripts/bdd-args.mjs";

const TAGS_FLAG = "--tags";
const CALLER_TAG_EXPRESSION = "@queue-pending";

describe("buildCucumberArgs", () => {
  it("adds no tag filter when the caller passes no arguments", () => {
    // Arrange
    const callerArgs = [];

    // Act
    const args = buildCucumberArgs(callerArgs);

    // Assert
    assert.deepEqual(args, []);
  });

  it("keeps the caller's --tags", () => {
    // Arrange
    const callerArgs = [TAGS_FLAG, CALLER_TAG_EXPRESSION];

    // Act
    const args = buildCucumberArgs(callerArgs);

    // Assert
    assert.deepEqual(args, [TAGS_FLAG, CALLER_TAG_EXPRESSION]);
  });

  it("keeps a --tags=expression argument", () => {
    // Arrange
    const callerArgs = [`${TAGS_FLAG}=${CALLER_TAG_EXPRESSION}`];

    // Act
    const args = buildCucumberArgs(callerArgs);

    // Assert
    assert.deepEqual(args, callerArgs);
  });

  it("forwards other arguments unchanged", () => {
    // Arrange
    const callerArgs = ["--name", "Older goes first"];

    // Act
    const args = buildCucumberArgs(callerArgs);

    // Assert
    assert.deepEqual(args, callerArgs);
  });
});
