#!/usr/bin/env bash
# Renders the office backdrop (default) or the mosque scene (`render.sh mosque`) on a machine with a GPU. Blender's user
# folder is a scratch copy: a headless --factory-startup run against the real one deletes the add-ons' Python
# libraries.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
script=build_office.py
[[ "${1:-}" == mosque ]] && script=build_mosque.py
export BLENDER_USER_RESOURCES="$(cygpath -w "$TEMP/munder_difflin_blender_user")"
export OFFICE_ROOT="$(cygpath -w "$here/../..")"
"/c/Program Files/Blender Foundation/Blender 5.2/blender.exe" -b --factory-startup --python "$(cygpath -w "$here/$script")" 2>&1 \
  | grep -vE '^(Fra:|Sample|Rendering|Path Tracing)' || true
