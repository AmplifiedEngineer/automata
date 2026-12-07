#!/bin/sh
# Copies the ae Codex agents into Codex's agent folder. It keeps a copy of each file it installs, so
# on the next run it can tell an older shipped version (replaced) from a user's edit (kept unless
# --force). Agents that no longer ship are removed when the user has not edited them.
set -eu

force=0
case "${1:-}" in
  --force) force=1 ;;
  "") ;;
  *) echo "usage: install.sh [--force]" >&2; exit 2 ;;
esac

# Codex reads every agent from one shared folder, so the prefix keeps ours apart from the user's.
# check.mjs fails when this differs from INSTALL_FILE_PREFIX in .github/scripts/codex-agents.mjs.
prefix="ae-"
here=$(cd "$(dirname "$0")" && pwd)
src="$here/../../../agents"
codex_home="${CODEX_HOME:-$HOME/.codex}"
dest="$codex_home/agents"
record_dir="$codex_home/ae-agents-installed"
if [ ! -d "$src" ]; then
  echo "agents folder not found: $src. Install the ae plugin and run this script from it." >&2
  exit 1
fi
mkdir -p "$dest" "$record_dir"

# True when the user changed the installed file since this script last wrote it.
edited() {
  [ -f "$1" ] && ! { [ -f "$2" ] && cmp -s "$1" "$2"; }
}

status=0
for file in "$src"/*.toml; do
  [ -e "$file" ] || continue
  name="$prefix$(basename "$file")"
  target="$dest/$name"
  record="$record_dir/$name"
  if ! cmp -s "$file" "$target" 2>/dev/null && edited "$target" "$record" && [ "$force" -eq 0 ]; then
    echo "refused: $target was edited. Run with --force to replace it." >&2
    status=1
    continue
  fi
  cp "$file" "$target"
  cp "$file" "$record"
  echo "installed: $target"
done

for record in "$record_dir/$prefix"*.toml; do
  [ -e "$record" ] || continue
  name=$(basename "$record")
  [ -f "$src/${name#"$prefix"}" ] && continue
  target="$dest/$name"
  if edited "$target" "$record" && [ "$force" -eq 0 ]; then
    echo "kept: $target no longer ships but was edited. Delete it by hand or run with --force." >&2
    continue
  fi
  rm -f "$target" "$record"
  echo "removed: $target"
done
exit "$status"
