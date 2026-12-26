import { test } from "node:test";
import assert from "node:assert/strict";
import { Jira } from "../src/adapters/issues/jira-cli.adapter.ts";
import { Github } from "../src/adapters/issues/github.adapter.ts";
import { inputs } from "../src/domain/discussion.ts";
test("Jira discovery builds the configured project query and maps work items", async () => {
  const j = new Jira({ projects: { CLIP: {} }, status: "In Progress" });
  let twgArgs;
  let acliArgs;
  j.invoke = async (twg, acli) => {
    twgArgs = twg;
    acliArgs = acli;
    return {
      source: "twg",
      value: {
        issues: [
          {
            key: "CLIP-1",
            fields: {
              summary: "Fix the issue",
              project: { key: "CLIP" },
              status: { name: "In Progress" },
            },
          },
        ],
      },
    };
  };
  const [issue] = await j.discover();
  assert.equal(issue.key, "CLIP-1");
  assert.equal(issue.fields.project.key, "CLIP");
  assert.equal(issue.fields.summary, "Fix the issue");
  assert.match(twgArgs[twgArgs.indexOf("--jql") + 1], /project in \(CLIP\)/);
  assert.match(twgArgs[twgArgs.indexOf("--jql") + 1], /assignee = currentUser\(\)/);
  assert.ok(acliArgs.includes("--json"));
});
test("Jira reporter and configured decision makers can answer a planning question", () => {
  const i = {
    reporter: "product",
    comments: ["product", "me", "architect", "bystander"].map((actor) => ({
      actor,
      body: "answer",
    })),
  };
  const [e] = inputs({}, i, null, "me", "me", {
    jiraResponders: ["architect"],
  });
  assert.deepEqual(
    e.data.comments.map((c) => c.actor),
    ["product", "me", "architect"],
  );
});
test("nested GitHub review thread comments are paged past 100 entries", async () => {
  const gh = new Github();
  const calls = [];
  const c = {
    id: "first",
    body: "Please fix",
    author: {
      login: "author",
      __typename: "User",
    },
    authorAssociation: "MEMBER",
  };
  gh.gql = async (query, vars) => {
    calls.push([query, vars]);
    if (query.includes("headRefOid"))
      return {
        repository: {
          pullRequest: {
            state: "OPEN",
            url: "https://github.com/org/repo/pull/1",
            headRefOid: "fixture",
            mergeable: "MERGEABLE",
            headRepository: {
              nameWithOwner: "org/repo",
            },
            headRefName: "ae/test",
            baseRefName: "main",
          },
        },
      };
    if (query.includes("reviewThreads"))
      return {
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [
                {
                  id: "T",
                  isResolved: false,
                  isOutdated: false,
                  path: "src/example.ts",
                  line: 4,
                  comments: {
                    nodes: [c],
                    pageInfo: { hasNextPage: true, endCursor: "comment-1" },
                  },
                },
              ],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        },
      };
    return {
      node: {
        comments: {
          nodes: [
            {
              ...c,
              id: vars.after ? "last" : "first",
            },
          ],
          pageInfo: vars.after
            ? { hasNextPage: false, endCursor: null }
            : { hasNextPage: true, endCursor: "next" },
        },
      },
    };
  };
  gh.pages = async () => [];
  const pr = await gh.pr({
    repo: "org/repo",
    branch: "ae/test",
    base: "main",
    pr: 1,
  });
  assert.deepEqual(
    pr.threads[0].comments.map((c) => c.id),
    ["first", "last"],
  );
  assert.equal(calls.length, 4);
});
test("CI adapter ignores a superseded legacy failure and retains latest failing checks", async () => {
  const gh = new Github();
  gh.pages = async (path) =>
    path.includes("check-runs")
      ? [
          {
            id: 1,
            name: "build",
            html_url: "https://github.com/test/repo/actions/runs/1",
            conclusion: "failure",
            output: {
              summary: "bad",
            },
          },
        ]
      : [
          {
            context: "lint",
            id: 2,
            target_url: null,
            description: null,
            state: "success",
          },
          {
            context: "lint",
            id: 3,
            target_url: null,
            description: null,
            state: "failure",
          },
          {
            context: "e2e",
            id: 4,
            target_url: null,
            description: null,
            state: "error",
          },
        ];
  assert.deepEqual(
    (
      await gh.failedChecks(
        {
          repo: "test/repo",
        },
        "sha",
      )
    ).map((c) => c.name),
    ["build", "e2e"],
  );
});

test("public-text policy covers short commit links, long hashes, numbers and ordinary prose", async () => {
  const { checkProse } = await import("../src/domain/public-text.ts");
  for (const draft of [
    "See commit abcd.",
    "See https://github.com/org/repo/blob/123abc/src/q.",
    "Fixed in " + "e".repeat(40) + ".",
    "[ae-harness " + "1".repeat(64) + "]",
  ]) {
    assert.throws(() => checkProse(draft, "reply"));
  }
  assert.equal(
    checkProse("Fixed the empty file case in CLIP-1234567.", "reply"),
    "Fixed the empty file case in CLIP-1234567.",
  );
  assert.throws(() => checkProse("One. Two. Three.", "reply"));
});
