#!/usr/bin/env bash
set -euo pipefail

# Deploy the declarative Pi config into an agent directory.
#
# By default the target is ~/.pi/agent and files are symlinked from this
# repository, mirroring nix/hm-module.nix. Runtime state (sessions, auth,
# logs, pi-board.json, pi-board-modes/, pi-model.json, installed packages,
# saved workflows) is left untouched.

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
SRC="$REPO_ROOT/src/agent"

TARGET="${PI_CODING_AGENT_DIR:-${PI_AGENT_DIR:-$HOME/.pi/agent}}"
MODE="link"
DRY_RUN=false
FORCE=false

ITEMS=(
  AGENTS.md
  settings.json
  models.json
  mcp.json
  keybindings.json
  themes
  extensions/_shared
  extensions/pi-chat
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

usage() {
  cat <<'EOF'
Деплой персонального Pi-конфига.

Использование:
  scripts/deploy.sh [опции]

Опции:
  -t, --target DIR   целевая директория (по умолчанию $PI_CODING_AGENT_DIR,
                     $PI_AGENT_DIR или ~/.pi/agent)
      --agent-dir DIR  алиас для --target
  -l, --link         символические ссылки (по умолчанию)
  -c, --copy         копировать файлы вместо ссылок
  -n, --dry-run      показать действия, ничего не менять
  -f, --force        заменить ссылки, которыми управляет Home Manager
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
    -l|--link) MODE="link"; shift ;;
    -c|--copy) MODE="copy"; shift ;;
    -n|--dry-run) DRY_RUN=true; shift ;;
    -f|--force) FORCE=true; shift ;;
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

BACKUP_ROOT="$TARGET/.deploy-backup/$(date +%Y%m%d-%H%M%S)-$$"
installed=0
skipped=0
backups=0

say() {
  printf '%s\n' "$*"
}

is_hm_managed() {
  local path="$1"
  [[ -L "$path" ]] || return 1
  local resolved
  resolved="$(readlink -f -- "$path" 2>/dev/null || true)"
  [[ "$resolved" == /nix/store/* ]]
}

backup_item() {
  local dest="$1"
  local rel="${2:-${dest#"$TARGET"/}}"
  local backup="$BACKUP_ROOT/$rel"
  say "  backup: $dest"
  if [[ "$DRY_RUN" != true ]]; then
    mkdir -p -- "$(dirname -- "$backup")"
    mv -- "$dest" "$backup"
  fi
  backups=$((backups + 1))
}

same_link() {
  local dest="$1"
  local src="$2"
  [[ -L "$dest" ]] || return 1
  local dest_resolved src_resolved
  dest_resolved="$(readlink -f -- "$dest" 2>/dev/null || true)"
  src_resolved="$(readlink -f -- "$src" 2>/dev/null || true)"
  [[ -n "$dest_resolved" && "$dest_resolved" == "$src_resolved" ]]
}

install_item() {
  local rel="$1"
  local src_base="${2:-$SRC}"
  local dest_base="${3:-$TARGET}"
  local src="$src_base/$rel"
  local dest="$dest_base/$rel"

  if [[ ! -e "$src" ]]; then
    say "skip (missing source): $rel"
    skipped=$((skipped + 1))
    return
  fi

  if [[ "$MODE" == "link" ]] && [[ -L "$dest" ]] && same_link "$dest" "$src"; then
    say "ok (already linked): $rel"
    skipped=$((skipped + 1))
    return
  fi

  if is_hm_managed "$dest" && [[ "$FORCE" != true ]]; then
    say "warn: Home Manager manages $rel; skip (use --force to replace)"
    skipped=$((skipped + 1))
    return
  fi

  if [[ -e "$dest" || -L "$dest" ]]; then
    if [[ "$dest_base" == "$TARGET" ]]; then
      backup_item "$dest"
    else
      # out-of-target items (workflow home) keep a readable backup path
      backup_item "$dest" "workflows/$rel"
    fi
  fi

  if [[ "$DRY_RUN" == true ]]; then
    if [[ "$MODE" == "copy" ]]; then
      say "  would copy: $src -> $dest"
    else
      say "  would link: $dest -> $src"
    fi
  else
    mkdir -p -- "$(dirname -- "$dest")"
    if [[ "$MODE" == "copy" ]]; then
      cp -a -- "$src" "$dest"
    else
      ln -s -- "$src" "$dest"
    fi
  fi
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
  install_item "$rel"
done

# pi-dynamic-workflows reads its home next to the agent dir (~/.pi/workflows),
# or <agent-dir>/workflows when PI_CODING_AGENT_DIR is set. Only the
# declarative files are linked: saved workflows, budgets journals and project
# run state stay writable runtime data.
if [[ -n "${PI_CODING_AGENT_DIR:-}" ]]; then
  WORKFLOWS_TARGET="$TARGET/workflows"
else
  WORKFLOWS_TARGET="$(dirname -- "$TARGET")/workflows"
fi

for rel in settings.json model-tiers.json; do
  install_item "$rel" "$SRC/workflows" "$WORKFLOWS_TARGET"
done

say ""
say "installed: $installed, skipped: $skipped, backups: $backups"
if [[ "$backups" -gt 0 ]]; then
  if [[ "$DRY_RUN" == true ]]; then
    say "backups would be written to: $BACKUP_ROOT"
  else
    say "backups: $BACKUP_ROOT"
  fi
fi

if ! command -v pi >/dev/null 2>&1; then
  say "warn: pi not found in PATH"
fi
if ! command -v plantuml >/dev/null 2>&1; then
  say "warn: plantuml not found in PATH; the plantuml tool will fail"
fi

say "runtime state (sessions, auth, logs, pi-board.json, pi-board-modes,"
say "pi-model.json, saved workflows, project runs) was not touched"
say "run 'pi' to install the pinned packages from settings.json on first start"
