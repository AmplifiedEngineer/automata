# Implement

Implement agreed software changes in a repository, verify the result and provide a traceable handover.

Install this directory as implement under .claude/skills/, .agents/skills/, or ~/.agents/skills/. Read SKILL.md first and load only relevant workflows and references.

Keep edits within the requested scope. Report the exact verification performed.

The skill works through a ledger, `.ae/ledger/<plan-file-name>`: one line per item with its files and its check, and one row per pull request. It marks each item as soon as it is done, so a new session can continue from the same place. The plan skill creates the ledger when you approve a plan. Without one, this skill creates it from the plan.
