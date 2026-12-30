# Install agents

Copy the ae agents into the Codex agents folder. Run it once per machine, and again after each plugin update.

It needs the full `ae` plugin, because it reads the plugin's `agents` folder. Copying this directory on its own does not work. Claude Code loads the agents from the plugin and does not need this skill.

The skill runs `scripts/install.sh` on macOS and Linux, and `scripts/install.ps1` on Windows. The Windows script works on Windows PowerShell 5.1 and PowerShell 7. It keeps an agent file that you edited, unless you ask to replace it.
