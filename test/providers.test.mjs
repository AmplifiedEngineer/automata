import test from "bun:test";
import assert from "node:assert/strict";
import { Jira } from "../src/adapters/issues/jira-cli.adapter.ts";
import { Github } from "../src/adapters/issues/github-cli.adapter.ts";
import { inputs } from "../src/domain/discussion.ts";
test("Jira cursor pagination uses the current user, project routing and exact configured status", async () => {
  const j = new Jira({
    projects: {
      CLIP: {},
    },
    status: "In Progress",
  });
  const calls = [];
  j.api = async (path, body) => {
    calls.push({
      path,
      body,
    });
    return body.nextPageToken
      ? {
          issues: [2],
        }
      : {
          issues: [1],
          nextPageToken: "next",
        };
  };
  assert.deepEqual(await j.discover(), [1, 2]);
  assert.equal(calls[0].path, "search/jql");
  assert.match(calls[0].body.jql, /assignee = currentUser\(\) AND status = "In Progress"/);
  assert.equal(calls[1].body.nextPageToken, "next");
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
                  comments: {
                    nodes: [c],
                    pageInfo: {
                      hasNextPage: true,
                    },
                  },
                },
              ],
              pageInfo: {
                hasNextPage: false,
              },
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
            ? {
                hasNextPage: false,
              }
            : {
                hasNextPage: true,
                endCursor: "next",
              },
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
            conclusion: "failure",
            output: {
              summary: "bad",
            },
          },
        ]
      : [
          {
            context: "lint",
            state: "success",
          },
          {
            context: "lint",
            state: "failure",
          },
          {
            context: "e2e",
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
