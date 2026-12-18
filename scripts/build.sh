#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
UUID="$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$ROOT/metadata.json")"

if [[ -z "$UUID" ]]; then
    echo "Could not read uuid from metadata.json" >&2
    exit 1
fi

cd "$ROOT"
mkdir -p dist
ZIP="dist/${UUID}.shell-extension.zip"
rm -f "$ZIP"

glib-compile-schemas --strict schemas
zip -q -r "$ZIP" metadata.json extension.js prefs.js lib schemas -x '*.DS_Store' '*__pycache__*'

printf 'Built %s\n' "$ZIP"
