# Stacked pull requests

Read this when the PR you review may be part of a stack: a chain of PRs where each one targets the branch of the PR below it. A stack made with `gh stack`, with GitHub's stacked PRs or by hand has the same shape, so detect it with plain `gh`. Do not require the `gh stack` extension.

## 1. Detect

Run these steps after you know the PR number.

1. Get the default branch: `gh repo view --json defaultBranchRef -q .defaultBranchRef.name`.
2. Get the PR: `gh pr view <n> --json number,title,state,baseRefName,headRefName,headRefOid,additions,deletions,mergedAt`.
3. Walk down. While the lowest PR's base is not the default branch, run `gh pr list --state all --head <base> --json number,title,state,baseRefName,headRefName,headRefOid,additions,deletions,mergedAt --limit 20` and put the match below it.
4. Walk up. Run the same command with `--base <head of the topmost PR>` and put the match above it.
5. Stop a walk when the list comes back empty, a PR repeats, or the chain holds 25 PRs. When several PRs match, follow the open one with the lowest number, then a merged one, then a closed one, and say which you followed.

With fewer than 2 PRs in the chain, the PR is not in a stack. Say nothing about stacks and review it as usual.

Give each PR in the chain a role:

- **review:** open. Read it in full. Findings may go to it.
- **context:** merged. Read it for background. Never review it and never comment on it.
- **skip:** closed without a merge. Do not read it and do not comment on it.

## 2. Choose the scope

When the walk finds a stack, tell the user and offer to review the whole stack. Do this before any review work starts. Say it in two lines. Line one: `Stack of <n> PRs (<open> open, <merged> merged), <lines> changed lines in the open PRs.` Line two names this PR's place: `This is #<number>. Below: #<a>. Above: #<b>, #<c>.` Write `none` for an empty side. Then ask once:

1. This PR only (default).
2. Whole stack.

An empty answer means this PR only. Skip the question when the request already settles the scope: "review the stack" or "review all the PRs" means the whole stack, and a request that says "only this PR" means this PR only. When no one can answer (a run with no user, such as CI), take this PR only and say so.

When the user picks the whole stack and more than 6 PRs are open, review only the PR you started from and say the stack is too large for one review.

## 3. This PR only

- Read the PR's own diff with `gh pr diff <n>`. It compares the PR with its own base, the branch of the PR below. Never diff against the default branch: that pulls the lower PRs' changes into this review.
- Tell every reviewer the base branch and that the lower PRs are out of scope. A defect in code the lower PRs added is not a finding on this PR, unless this PR's diff touches it.
- A finding that needs another PR in the stack to make sense is a `question:` that names that PR.
- Count changed lines for the sizing rule from this PR's diff only, never from the stack's total.
- Read what the open PRs above change. For each one, run `gh pr diff <m>` and note the old-side line range of each hunk, per file (the `-a,b` part of `@@ -a,b +c,d @@`). Do not read their full files. Give these ranges to the sweep.

## 4. Whole stack

Review each open PR on its own, bottom first. Each gets its own diff, its own sizing, its own lenses and its own report.

1. Write a short context once: for every PR in the chain, its number, title, role, base and head branch, and the first paragraph of its description. Pass it to every reviewer, with the rule that merged PRs are background only.
2. Before each PR, run `gh pr view <n> --json state,headRefOid`. Skip a PR that is no longer open and list it.
3. Apply section 3 to each PR, with the PRs above it as "above".
4. End with one line: `Reviewed: #a, #b. Skipped: #c (merged).`

## 5. Fixed above

This rule runs in the sweep, for every finding on a PR that has an open PR above it. Check whether an open PR above changes or removes the same lines: its old-side hunk range, from section 3, holds the finding's `file:line`. If it does, drop the finding and list it in the report as `fixed above in #<n>`. Post nothing for it.

Do not drop a finding because the PR above only adds lines near it. A finding that still holds in the final state of the stack stays on the PR that owns the code. Line numbers drift by the lines that the PRs in between add or remove, so when a range is close but not exact, keep the finding and add `also touched in #<n>` to it.

## 6. Post

Post each finding on the PR whose diff changes that line. Never post on a merged or closed PR. Do not post a finding with no line in any open PR's diff. Show it to the user.

Before you post to a PR, run `gh pr view <n> --json state,headRefOid,baseRefName` again. When the PR is no longer open, or its head or base moved since the review began, post nothing to it and say so. Offer to run the review again.

Each PR has its own verdict and its own author, so ask which findings to post, and with which verdict, once for each PR.
