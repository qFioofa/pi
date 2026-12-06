#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

command -v plantuml >/dev/null 2>&1 || {
  echo "plantuml not found in PATH" >&2
  exit 1
}

export PLANTUML_LIMIT_SIZE="${PLANTUML_LIMIT_SIZE:-16384}"

shopt -s nullglob
files=(*.puml)
if [ ${#files[@]} -eq 0 ]; then
  echo "no .puml files in $(pwd)" >&2
  exit 1
fi

plantuml -checkonly "${files[@]}"
plantuml -tsvg "${files[@]}"
plantuml -tpng "${files[@]}"

echo "rendered: ${files[*]}"
