import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCucumberArgs } from "../scripts/bdd-args.mjs";

const TAGS_FLAG = "--tags";
const DEFAULT_TAG_EXPRESSION = "not @queue-pending";
const CALLER_TAG_EXPRESSION = "@queue-pending";

describe("buildCucumberArgs", () => {
  it("excludes pending queue scenarios when the caller passes no arguments", () => {
    // Arrange
    const callerArgs = [];

    // Act
    const args = buildCucumberArgs(callerArgs);

    // Assert
    assert.deepEqual(args, [TAGS_FLAG, DEFAULT_TAG_EXPRESSION]);
  });

  it("replaces the default tag expression with the caller's --tags", () => {
    // Arrange
    const callerArgs = [TAGS_FLAG, CALLER_TAG_EXPRESSION];

    // Act
    const args = buildCucumberArgs(callerArgs);

    // Assert
    assert.deepEqual(args, [TAGS_FLAG, CALLER_TAG_EXPRESSION]);
  });

  it("replaces the default when the caller uses --tags=expression", () => {
    // Arrange
    const callerArgs = [`${TAGS_FLAG}=${CALLER_TAG_EXPRESSION}`];

    // Act
    const args = buildCucumberArgs(callerArgs);

    // Assert
    assert.deepEqual(args, callerArgs);
  });

  it("forwards other arguments after the default tag expression", () => {
    // Arrange
    const callerArgs = ["--name", "Older goes first"];

    // Act
    const args = buildCucumberArgs(callerArgs);

    // Assert
    assert.deepEqual(args, [TAGS_FLAG, DEFAULT_TAG_EXPRESSION, ...callerArgs]);
  });
});
