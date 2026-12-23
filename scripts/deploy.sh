#!/usr/bin/env bash
set -euo pipefail

# Deploy the declarative Pi config into an agent directory.
#
# Main mechanism: delete each managed entry in the target, then copy it fresh
# from this repository (`src/agent`). Runtime state (sessions, auth, logs,
# pi-board.json, pi-board-modes/, pi-model.json, installed packages, saved
# workflows) is not in ITEMS and is left untouched.

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
SRC="$REPO_ROOT/src/agent"

TARGET="${PI_CODING_AGENT_DIR:-${PI_AGENT_DIR:-$HOME/.pi/agent}}"
MODE="copy"
DRY_RUN=false

ITEMS=(
  AGENTS.md
  settings.json
  models.json
  mcp.json
  keybindings.json
  themes
  extensions/_shared
  extensions/pi-chat
  extensions/pi-copy
  extensions/pi-board
  extensions/pi-trim
  extensions/pi-messages
  extensions/pi-model
  extensions/pi-continue
  extensions/pi-compact
  extensions/pi-name
  extensions/pi-history
  extensions/pi-skill
  extensions/pi-guard
  extensions/pi-sandbox
  extensions/pi-float
  agents
  subagents.json
  pi-lsp.json
  skills
  prompts
)

WORKFLOW_ITEMS=(
  settings.json
  model-tiers.json
)

usage() {
  cat <<'EOF'
Деплой персонального Pi-конфига.

Использование:
  scripts/deploy.sh [опции]

Механизм по умолчанию — copy: управляемые файлы и каталоги удаляются в цели
и копируются заново из src/agent. Runtime-состояние (sessions, auth, logs,
pi-board.json, pi-board-modes/, pi-model.json, пакеты, сохранённые workflows)
не входит в список и не трогается.

Опции:
  -t, --target DIR   целевая директория (по умолчанию $PI_CODING_AGENT_DIR,
                     $PI_AGENT_DIR или ~/.pi/agent)
      --agent-dir DIR  алиас для --target
  -c, --copy         удалить и скопировать файлы (по умолчанию)
  -l, --link         удалить и создать символические ссылки вместо копий
  -n, --dry-run      показать действия, ничего не менять
  -f, --force        принято для совместимости (copy всегда заменяет)
  -h, --help         показать это сообщение

Примеры:
  scripts/deploy.sh
  scripts/deploy.sh --target /tmp/pi-agent --dry-run
  scripts/deploy.sh --copy --target ~/.pi/agent
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -t|--target|--agent-dir)
      [[ $# -ge 2 ]] || { echo "error: $1 requires a directory" >&2; exit 1; }
      TARGET="$2"
      shift 2
      ;;
    -c|--copy) MODE="copy"; shift ;;
    -l|--link) MODE="link"; shift ;;
    -n|--dry-run) DRY_RUN=true; shift ;;
    -f|--force) shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

TARGET="${TARGET/#\~/$HOME}"
TARGET="$(realpath -m -- "$TARGET")"
SRC="$(realpath -m -- "$SRC")"

if [[ ! -d "$SRC" ]]; then
  echo "error: source directory not found: $SRC" >&2
  exit 1
fi

if [[ "$TARGET" == "$SRC" || "$TARGET" == "$SRC/"* ]]; then
  echo "error: target must not be inside the source: $TARGET" >&2
  exit 1
fi

installed=0
skipped=0

say() {
  printf '%s\n' "$*"
}

deploy_item() {
  local src_base="$1"
  local dest_base="$2"
  local rel="$3"
  local src="$src_base/$rel"
  local dest="$dest_base/$rel"

  if [[ ! -e "$src" ]]; then
    say "  skip (missing source): $rel"
    skipped=$((skipped + 1))
    return
  fi

  if [[ "$DRY_RUN" == true ]]; then
    say "  remove: $dest"
    if [[ "$MODE" == "copy" ]]; then
      say "  copy:   $src -> $dest"
    else
      say "  link:   $dest -> $src"
    fi
    installed=$((installed + 1))
    return
  fi

  rm -rf -- "$dest"
  mkdir -p -- "$(dirname -- "$dest")"
  if [[ "$MODE" == "copy" ]]; then
    cp -a -- "$src" "$dest"
  else
    ln -s -- "$src" "$dest"
  fi
  say "  $MODE: $rel"
  installed=$((installed + 1))
}

say "Pi config deploy"
say "  source: $SRC"
say "  target: $TARGET"
say "  mode:   $MODE"
if [[ "$DRY_RUN" == true ]]; then
  say "  dry-run: no changes"
fi
say ""

for rel in "${ITEMS[@]}"; do
  deploy_item "$SRC" "$TARGET" "$rel"
done

# pi-dynamic-workflows reads its home next to the agent dir (~/.pi/workflows),
# or <agent-dir>/workflows when PI_CODING_AGENT_DIR is set. Only the
# declarative files are deployed: saved workflows, budgets journals and project
# run state stay writable runtime data.
if [[ -n "${PI_CODING_AGENT_DIR:-}" ]]; then
  WORKFLOWS_TARGET="$TARGET/workflows"
else
  WORKFLOWS_TARGET="$(dirname -- "$TARGET")/workflows"
fi

for rel in "${WORKFLOW_ITEMS[@]}"; do
  deploy_item "$SRC/workflows" "$WORKFLOWS_TARGET" "$rel"
done

say ""
say "deployed: $installed, skipped: $skipped"

if ! command -v pi >/dev/null 2>&1; then
  say "warn: pi not found in PATH"
fi
if ! command -v plantuml >/dev/null 2>&1; then
  say "warn: plantuml not found in PATH; the plantuml tool will fail"
fi

say "runtime state (sessions, auth, logs, pi-board.json, pi-board-modes,"
say "pi-model.json, saved workflows, project runs) was not touched"
say "run 'pi' to install the pinned packages from settings.json on first start"
