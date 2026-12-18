#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
UUID="$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$ROOT/metadata.json")"

if [[ -z "$UUID" ]]; then
    echo "Could not read uuid from metadata.json" >&2
    exit 1
fi

"$ROOT/scripts/build.sh"
ZIP="$ROOT/dist/${UUID}.shell-extension.zip"

if ! command -v gnome-extensions >/dev/null 2>&1; then
    echo "gnome-extensions was not found. Install the GNOME Shell package first." >&2
    exit 1
fi

gnome-extensions install --force "$ZIP"

if command -v python3 >/dev/null 2>&1; then
    python3 - "$UUID" <<'PY'
import ast
import subprocess
import sys

uuid = sys.argv[1]
enabled = ast.literal_eval(
    subprocess.check_output(
        ['gsettings', 'get', 'org.gnome.shell', 'enabled-extensions'],
        text=True,
    ).strip()
)
if uuid not in enabled:
    enabled.append(uuid)
    subprocess.check_call([
        'gsettings', 'set', 'org.gnome.shell', 'enabled-extensions', repr(enabled),
    ])
PY
else
    gnome-extensions enable "$UUID" 2>/dev/null || true
fi

echo "Installed $UUID"
echo "Log out and back in if this is a first install or the new version is not picked up."
echo "Open settings with: gnome-extensions prefs $UUID"
