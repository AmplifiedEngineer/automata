---
name: install-agents
description: Installs the ae Codex agents (explorer, reviewer, critic, builder and the others in the plugin's agents folder) into the Codex agents folder, for subagent work in Codex. Use when the user asks to install, update or set up the ae agents or parallel subagents in Codex.
model: haiku
effort: low
---

# Install agents

Copy the ae custom agents into Codex's agents folder. Run this once per machine, and again after the plugin updates.

## Steps

1. On macOS and Linux, run `sh <skill-folder>/scripts/install.sh`. On Windows, run `powershell -NoProfile -ExecutionPolicy Bypass -File <skill-folder>\scripts\install.ps1`, or the same command with `pwsh` for PowerShell 7. Here `<skill-folder>` is the folder that holds this SKILL.md. Pass `--force` (or `-Force` on Windows) only when the user asks to replace agent files they edited.
   Keep `-ExecutionPolicy Bypass` in the Windows command, and tell the user why it is there. Windows PowerShell 5.1 blocks every script file by default on desktop Windows, so the installer would not start without it. The flag applies only to this one run and does not change the machine's setting. A policy that an administrator set through Group Policy still wins. If the script is blocked anyway, report that and stop. Do not change the policy with `Set-ExecutionPolicy`.
2. Read the output. The script prints one line per file: `installed`, `removed` (an agent that no longer ships), `refused` (the user edited it) or `kept` (an edited agent that no longer ships). It replaces an older shipped version on its own. Report that list in one line per file.
3. When the script refuses or keeps a file, name that file and ask the user whether to replace or delete it. Do not pass `--force` on your own.
4. Tell the user how to run them. Each agent is named `ae:<name>`, such as `ae:explorer` or `ae:reviewer`, the same names Claude Code uses. Codex starts subagents only when asked. For example: "Spawn one ae:explorer per module in parallel, then summarize their answers."

The agents live in the plugin's `agents` folder, one Markdown file for Claude Code and one TOML file for Codex per agent, with the same instructions. The Codex agents follow their tool limits by instruction only, because Codex does not let a custom agent set its own sandbox. Claude Code loads the ae agents from the plugin itself, so this skill is for Codex only.
