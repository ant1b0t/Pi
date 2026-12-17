#!/usr/bin/env bash
# Launch this checkout only; do not install extensions or change personal defaults.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
export PI_DEV_TIERS="$PWD/.pi/model-tiers.json"
export PONYTAIL_DEFAULT_MODE=off
export PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 PI_TELEMETRY=0
agent_dir="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
args=(--no-extensions --no-skills --no-mcp --no-prompt-templates
      -e "$PWD/extensions/base/base-tools.ts" -e "$PWD/extensions/base/base-agents.ts"
      -e "$PWD/extensions/examples/caveman.ts" --skill "$PWD/.pi/skills")
if [[ -d "$agent_dir/skills" ]]; then args+=(--skill "$agent_dir/skills"); fi
# The main Ponytail skill auto-matches every coding task. Register only its optional skills.
for name in audit review debt help; do
  dir="$agent_dir/git/github.com/DietrichGebert/ponytail/skills/ponytail-$name"
  if [[ -f "$dir/SKILL.md" ]]; then args+=(--skill "$dir"); fi
done
cli="${PI_CLI_PATH:-$(command -v pi)}"
# Child processes re-use this specific CLI, not a different installation on PATH.
export PI_CLI_PATH="$cli"
node_bin=${PI_DEV_NODE:-node}
if [[ -z ${PI_DEV_NODE:-} ]] && ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22 || a===22 && b>=19 ? 0 : 1)'; then
  node_bin=$(find "${NVM_DIR:-$HOME/.nvm}/versions/node" -path '*/bin/node' -maxdepth 3 -type f 2>/dev/null | sort -V | tail -1 || true)
  [[ -n "$node_bin" ]] || { echo 'Set PI_DEV_NODE to Node >=22.19' >&2; exit 1; }
fi
exec "$node_bin" "$cli" "${args[@]}" "$@"
