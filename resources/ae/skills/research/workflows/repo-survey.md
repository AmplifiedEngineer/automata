# Repo Survey

Learn how a repository works and return short, cited facts. Use it when someone starts on an unfamiliar repository or wants its conventions, history and decisions in one place.

This mode returns facts and saves them as one note for this checkout. The caller decides what to keep for longer, and where.

1. Confirm the repository and the question. With no narrower question, survey the whole repository. Then read [saved notes](../references/saved-notes.md) and look for a note that already covers it.
2. Check which sources you can reach: git, `gh`, the issue tracker and the documentation system. For Jira and Confluence, use the atlassian skill: `ae:atlassian` in Claude Code when installed as a plugin, `atlassian` when copied in by hand, `$atlassian` in Codex.
3. Read the history. Look at commit messages, the files that change most, tags and branch names. Check for a shallow clone with `git rev-parse --is-shallow-repository`, because its history is cut.
4. Read up to 200 recent pull requests, unless the user sets another limit: titles, labels and bodies first (`gh pr list --state all --limit 200 --json number,title,state,labels,body`), then the discussion of the few that record a decision.
5. Read the code by area: entry points, modules, build and test setup, CI, deployment, scripts and data models. With three or more independent areas, load the delegation skill (`ae:delegation`, `delegation` or `$delegation`, named the same way) and start one `ae:explorer` per area in the same turn. Explorers cannot run commands, so run `git` and `gh` yourself.
6. Write one fact per idea. Keep a fact when it would change how someone works in the repository. Drop what a quick look at the README or the file tree already shows.
7. Open the source of every fact before you keep it. Cite only what you opened, with `file:line` for a file and the exact words for a quote. Label a fact inferred when the sources suggest it but do not state it. When the documentation and the code disagree, report both.
8. Read [the repo facts template](../templates/repo-facts.md) and return the survey in that shape: every fact with its fact, why it matters, source and status. Put the path, the line and any quoted code in the `Source` line in the form `src/app.js:12`, in backticks.
9. Write the full survey to the note before you reply, and run the citation check on it. [Saved notes](../references/saved-notes.md) gives the path, the header and the command. Fix the note until the check has no `FAIL` line. The chat answer is a copy of the checked note, and ends with its path and the last line the check printed. Write to another path as well only when the user or the calling skill names one.

Suggested topics: architecture, conventions, decisions, setup, testing, operations, data and glossary. Use the ones that fit and leave out the rest.

Read only. Do not install, build or run the project. The note, and the `.ae/` line in git's local exclude file that keeps it out of git, are the only writes. Never copy a secret, a token or private personal data into a fact, even when a config file or a CI log shows it. Name every source you skipped and every limit that cut the data.
