import { test } from "node:test";
import assert from "node:assert/strict";
import { blockersFor, normalisePath, pathsOverlap } from "../src/domain/dependency.ts";

const ticket = (key, over = {}) => ({
  key,
  queuePriority: 1,
  firstEventId: 1,
  expectedPaths: [],
  changedPaths: [],
  ...over,
});
const keys = (result) => result.map((x) => x.blocker);

test("pathsOverlap matches identical files", () => {
  // Arrange
  const a = "src/a.ts";
  // Act
  const result = pathsOverlap(a, "src/a.ts");
  // Assert
  assert.equal(result, true);
});

test("pathsOverlap matches a folder prefix only on a path boundary", () => {
  // Arrange / Act / Assert
  assert.equal(pathsOverlap("src/a/", "src/a/x.ts"), true);
  assert.equal(pathsOverlap("src/a/x.ts", "src/a/"), true);
  assert.equal(pathsOverlap("src/a/", "src/ab/x.ts"), false);
  assert.equal(pathsOverlap("src/a/", "src/a"), false);
});

test("pathsOverlap matches nested folders in either direction", () => {
  // Arrange / Act / Assert
  assert.equal(pathsOverlap("src/", "src/a/"), true);
  assert.equal(pathsOverlap("src/a/", "src/"), true);
});

test("pathsOverlap never matches a bare slash", () => {
  // Arrange / Act / Assert
  assert.equal(pathsOverlap("/", "src/a.ts"), false);
  assert.equal(pathsOverlap("src/a.ts", "/"), false);
  assert.equal(pathsOverlap("/", "/"), false);
});

test("a newer ticket waits on an older one sharing an exact file", () => {
  // Arrange
  const older = ticket("A-1", { expectedPaths: ["src/a.ts"] });
  const self = ticket("A-2", { firstEventId: 2, expectedPaths: ["src/a.ts"] });
  // Act
  const result = blockersFor(self, [older], []);
  // Assert
  assert.deepEqual(result, [{ blocker: "A-1", sharedPaths: ["src/a.ts"] }]);
});

test("a folder entry blocks a file under it and reports the file", () => {
  // Arrange
  const older = ticket("A-1", { expectedPaths: ["src/a/"] });
  const self = ticket("A-2", { firstEventId: 2, expectedPaths: ["src/a/x.ts", "src/ab/y.ts"] });
  // Act
  const result = blockersFor(self, [older], []);
  // Assert
  assert.deepEqual(result, [{ blocker: "A-1", sharedPaths: ["src/a/x.ts"] }]);
});

test("a folder entry does not block a sibling folder with the same prefix", () => {
  // Arrange
  const older = ticket("A-1", { expectedPaths: ["src/a/"] });
  const self = ticket("A-2", { firstEventId: 2, expectedPaths: ["src/ab/x.ts"] });
  // Act
  const result = blockersFor(self, [older], []);
  // Assert
  assert.deepEqual(result, []);
});

test("expected and changed paths are unioned on both sides", () => {
  // Arrange
  const older = ticket("A-1", { expectedPaths: ["x.ts"], changedPaths: ["shared.ts"] });
  const self = ticket("A-2", {
    firstEventId: 2,
    expectedPaths: ["shared.ts"],
    changedPaths: ["x.ts"],
  });
  // Act
  const result = blockersFor(self, [older], []);
  // Assert
  assert.deepEqual(result[0].sharedPaths.toSorted(), ["shared.ts", "x.ts"]);
});

test("disjoint paths give no blockers", () => {
  // Arrange
  const older = ticket("A-1", { expectedPaths: ["a.ts"] });
  const self = ticket("A-2", { firstEventId: 2, expectedPaths: ["b.ts"] });
  // Act
  const result = blockersFor(self, [older], []);
  // Assert
  assert.deepEqual(result, []);
});

test("a newer peer never blocks an older ticket", () => {
  // Arrange
  const newer = ticket("A-2", { firstEventId: 2, expectedPaths: ["a.ts"] });
  const self = ticket("A-1", { expectedPaths: ["a.ts"] });
  // Act
  const result = blockersFor(self, [newer], []);
  // Assert
  assert.deepEqual(result, []);
});

test("two tickets never block each other", () => {
  // Arrange
  const a = ticket("A-1", { expectedPaths: ["a.ts"] });
  const b = ticket("A-2", { firstEventId: 2, expectedPaths: ["a.ts"] });
  // Act
  const aOnB = blockersFor(a, [b], []);
  const bOnA = blockersFor(b, [a], []);
  // Assert
  assert.equal(aOnB.length + bOnA.length, 1);
});

test("released peers are ignored", () => {
  // Arrange
  const older = ticket("A-1", { expectedPaths: ["a.ts"] });
  const self = ticket("A-2", { firstEventId: 2, expectedPaths: ["a.ts"] });
  // Act
  const result = blockersFor(self, [older], ["A-1"]);
  // Assert
  assert.deepEqual(result, []);
});

test("empty path sets give no blockers", () => {
  // Arrange
  const older = ticket("A-1", { expectedPaths: ["a.ts"] });
  const emptySelf = ticket("A-2", { firstEventId: 2 });
  const emptyPeer = ticket("A-0", { firstEventId: 0 });
  const self = ticket("A-3", { firstEventId: 3, expectedPaths: ["a.ts"] });
  // Act / Assert
  assert.deepEqual(blockersFor(emptySelf, [older], []), []);
  assert.deepEqual(blockersFor(self, [emptyPeer], []), []);
});

test("a bare slash entry matches nothing", () => {
  // Arrange
  const older = ticket("A-1", { expectedPaths: ["/"] });
  const self = ticket("A-2", { firstEventId: 2, expectedPaths: ["a.ts"] });
  // Act
  const result = blockersFor(self, [older], []);
  // Assert
  assert.deepEqual(result, []);
});

test("queue priority orders first and undefined sorts last", () => {
  // Arrange
  const paths = { expectedPaths: ["a.ts"] };
  const high = ticket("A-9", { queuePriority: 1, firstEventId: 9, ...paths });
  const none = ticket("A-1", { queuePriority: undefined, firstEventId: 1, ...paths });
  // Act / Assert
  assert.deepEqual(keys(blockersFor(none, [high], [])), ["A-9"]);
  assert.deepEqual(keys(blockersFor(high, [none], [])), []);
});

test("a reorder swaps which ticket waits", () => {
  // Arrange
  const paths = { expectedPaths: ["a.ts"] };
  const first = ticket("A-1", { queuePriority: 1, firstEventId: 1, ...paths });
  const second = ticket("A-2", { queuePriority: 2, firstEventId: 2, ...paths });
  const reordered = { ...second, queuePriority: 0 };
  // Act / Assert
  assert.deepEqual(keys(blockersFor(second, [first], [])), ["A-1"]);
  assert.deepEqual(keys(blockersFor(first, [reordered], [])), ["A-2"]);
  assert.deepEqual(keys(blockersFor(reordered, [first], [])), []);
});

test("equal priority falls back to the first event id", () => {
  // Arrange
  const paths = { expectedPaths: ["a.ts"] };
  const early = ticket("A-9", { firstEventId: 3, ...paths });
  const late = ticket("A-1", { firstEventId: 4, ...paths });
  // Act / Assert
  assert.deepEqual(keys(blockersFor(late, [early], [])), ["A-9"]);
  assert.deepEqual(keys(blockersFor(early, [late], [])), []);
});

test("full ties on priority and event id fall back to the key", () => {
  // Arrange
  const paths = { expectedPaths: ["a.ts"] };
  const a = ticket("A-1", { firstEventId: 5, ...paths });
  const b = ticket("A-2", { firstEventId: 5, ...paths });
  // Act / Assert
  assert.deepEqual(keys(blockersFor(b, [a], [])), ["A-1"]);
  assert.deepEqual(keys(blockersFor(a, [b], [])), []);
});

test("a ticket with no event sorts after tickets with events", () => {
  // Arrange
  const paths = { expectedPaths: ["a.ts"] };
  const started = ticket("A-9", { firstEventId: 7, ...paths });
  const fresh = ticket("A-1", { firstEventId: undefined, ...paths });
  // Act / Assert
  assert.deepEqual(keys(blockersFor(fresh, [started], [])), ["A-9"]);
  assert.deepEqual(keys(blockersFor(started, [fresh], [])), []);
});

test("in a chain of three each ticket waits only on older overlapping ones", () => {
  // Arrange
  const a = ticket("A-1", { firstEventId: 1, expectedPaths: ["a.ts"] });
  const b = ticket("A-2", { firstEventId: 2, expectedPaths: ["a.ts", "b.ts"] });
  const c = ticket("A-3", { firstEventId: 3, expectedPaths: ["b.ts"] });
  // Act
  const forA = blockersFor(a, [b, c], []);
  const forB = blockersFor(b, [a, c], []);
  const forC = blockersFor(c, [a, b], []);
  // Assert
  assert.deepEqual(forA, []);
  assert.deepEqual(keys(forB), ["A-1"]);
  assert.deepEqual(forC, [{ blocker: "A-2", sharedPaths: ["b.ts"] }]);
});

test("blockersFor treats ./ and leading slashes as the same path and ignores empty entries", () => {
  // Arrange
  const self = ticket("DEMO-2", { expectedPaths: ["./src/a.ts", ""] });
  const peers = [ticket("DEMO-1", { expectedPaths: ["/src/a.ts", " "] })];
  // Act
  const result = blockersFor(self, peers, []);
  // Assert
  assert.deepEqual(keys(result), ["DEMO-1"]);
  assert.deepEqual(result[0].sharedPaths, ["src/a.ts"]);
});

test("blockersFor does not treat two empty plan entries as a shared path", () => {
  // Arrange
  const self = ticket("DEMO-2", { expectedPaths: [""] });
  const peers = [ticket("DEMO-1", { expectedPaths: [""] })];
  // Act
  const result = blockersFor(self, peers, []);
  // Assert
  assert.deepEqual(result, []);
});

test("normalisePath trims surrounding whitespace and strips leading ./ and / in any mix", () => {
  // Arrange
  const paths = [" src/a.ts ", " ./src/a.ts ", "/src/a.ts", "././src/a.ts"];
  // Act
  const result = paths.map(normalisePath);
  // Assert
  assert.deepEqual(result, ["src/a.ts", "src/a.ts", "src/a.ts", "src/a.ts"]);
});
