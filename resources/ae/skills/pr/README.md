# Pull request

Open a small, readable draft pull request for the current branch, and finish it on request: review, fix, mark ready and merge. Plain git and gh.

Install this directory as pr under .claude/skills/, .agents/skills/, or ~/.agents/skills/. Read SKILL.md first and load only the template a step names.

The skill needs git and the GitHub CLI (gh). It opens the pull request as a draft. It merges only when you ask, and only the exact commit that a review covered. It uses the only merge method the repository allows, or the first allowed one of squash, merge commit and rebase. It never uses `--admin`, `--delete-branch` or a force-push. To commit first, use the commit skill.
