#!/bin/sh
# Runs test/session.js in a real VS Code instance with this extension, against
# test/fixtures/. Everything VS Code writes stays under build/test-vscode/.
#
# Usage: test/vscode.sh <tork-binary> <VS Code Electron binary>
#   Example (macOS):
#     test/vscode.sh ../tork/build/make/toolchain/tork "/Applications/Visual Studio Code.app/Contents/MacOS/Electron"
set -eu

if [ $# -lt 2 ]; then
    echo "usage: test/vscode.sh <tork-binary> <VS Code binary>" >&2
    exit 2
fi

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
root=$(CDPATH= cd -- "$here/.." && pwd)
out="$root/build/test-vscode"
mkdir -p "$out"
# Unsaved editors a failed run left behind would be restored into this one.
rm -rf "$out/user/Backups"

tork_bin=$(CDPATH= cd -- "$(dirname -- "$1")" && pwd)/$(basename -- "$1")
TORK="$tork_bin" "$2" \
    --user-data-dir "$out/user" --extensions-dir "$out/extensions" \
    --disable-extensions --disable-workspace-trust --skip-welcome --skip-release-notes \
    --extensionDevelopmentPath="$root" \
    --extensionTestsPath="$here/session.js" "$here/fixtures"
