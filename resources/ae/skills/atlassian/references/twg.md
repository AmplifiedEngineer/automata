# twg (Atlassian Teamwork Graph CLI)

Sources: [overview](https://developer.atlassian.com/cloud/twg-cli/), [install and setup](https://developer.atlassian.com/cloud/twg-cli/getting-started/installation/), [FAQ](https://developer.atlassian.com/cloud/twg-cli/faq/) and the [command catalog](https://developer.atlassian.com/cloud/twg-cli/commands/commands-catalog/). The author did not run `twg` locally. Command names come from those pages. Run `twg --help`, `twg jira --help` and `twg confluence --help` to confirm on your machine. Anything the pages do not state is tagged [unverified].

`twg` is a command line interface to the Atlassian Teamwork Graph and cloud services. It covers Jira, Confluence, Bitbucket, Jira Service Management, Assets, Atlas goals and projects, teams and more, with cross-product graph queries.

## Install and auth

- Install (macOS, Linux): `curl -fsSL --retry 2 https://teamwork-graph.atlassian.com/cli/install | bash`. It signs in through the browser with OAuth and runs `twg doctor`. Repair later with `twg setup`. Ask the user before you install anything.
- Auth is OAuth 2.1 only. Bitbucket is out of scope for this skill, so do not set it up or use it, and do not ask for a token.
- Check: `twg doctor` verifies auth, connectivity and build info. `twg whoami` shows the signed-in user.
- Permissions match the signed-in user's own Atlassian permissions.
- Syntax help: `twg --help`, `twg help describe <command>`.

## Cost

Commands labeled `[Enriched]` in `twg help <command>` spend Rovo credits (for example `twg context ...`, `twg docs ...`, `twg collaborators`, `twg jira workitem similar`). Connecting, metadata and writes are free. Basic single-product reads are included with the plan. Prefer plain reads unless you need graph context.

## Commands by job

| Job | Command |
|---|---|
| Jira work item by key | `twg jira workitem get` |
| Jira fuzzy text search | `twg jira workitem search` |
| Jira structured JQL | `twg jira workitem query` |
| Confluence content by reference | `twg confluence content get` |
| Confluence list in a space | `twg confluence content list` |
| Confluence search, natural text | `twg confluence search text` |
| Confluence search, CQL | `twg confluence search query` |
| Confluence spaces | `twg confluence space list`, `twg confluence space get` |
| Cross-product context (Enriched) | `twg context get`, `twg context jira workitem`, `twg context confluence page` |

Writes exist (for example `twg confluence content create`, `twg confluence content comments create`, `twg confluence space delete`). Reads without confirmation: the auth and status checks (`twg doctor`, `twg whoami`), the help commands (`twg --help`, `twg help describe <command>`), and any `similar` command (for example `twg jira workitem similar`). `twg setup` repairs auth and is a write, so confirm with the user before you run it. Treat any other command outside the table above as a write until its help says otherwise. Confirm with the user before you run a write, unless they asked for that write. Written text follows the writing-style skill.
