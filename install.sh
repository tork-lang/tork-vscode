#!/bin/sh
# SPDX-License-Identifier: Apache-2.0. Copyright (c) 2026 Erick Jung.
#
# Packages the universal Tork VS Code extension into build/tork-<version>.vsix
# and installs it into VS Code. The extension uses `tork` on PATH (or tork.path).
#
# Usage: install.sh [--no-install] [--code <VS Code CLI>]
#   --no-install   build the .vsix only
#   --code         the VS Code command line to install with (default: code)
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
out="$root/build"
code=code
install=1

while [ $# -gt 0 ]; do
    case "$1" in
        --no-install) install=0 ;;
        --code) shift; code=${1:?--code needs a command} ;;
        *) echo "usage: install.sh [--no-install] [--code <VS Code CLI>]" >&2; exit 2 ;;
    esac
    shift
done

command -v npx >/dev/null 2>&1 || { echo "install.sh: npx (Node.js) is needed to package the extension" >&2; exit 1; }

version=$(sed -n 's/^ *"version": *"\(.*\)",*$/\1/p' "$root/package.json" | head -1)
[ -n "$version" ] || { echo "install.sh: could not read version from package.json" >&2; exit 1; }

mkdir -p "$out"
vsix="$out/tork-$version.vsix"
rm -f "$vsix"

echo "== packaging tork-$version.vsix"
(cd "$root" && npx --yes @vscode/vsce@3.2.1 package --out "$vsix")
[ -f "$vsix" ] || { echo "install.sh: packaging failed" >&2; exit 1; }

if [ "$install" = 1 ]; then
    command -v "$code" >/dev/null 2>&1 || {
        echo "install.sh: '$code' not found; in VS Code run \"Shell Command: Install 'code' command in PATH\"," >&2
        echo "or install $vsix with \"Extensions: Install from VSIX...\"" >&2
        exit 1
    }
    echo "== installing $vsix"
    "$code" --install-extension "$vsix" --force
    echo "Installed. Reload VS Code's window. Ensure 'tork' is on PATH or set tork.path."
fi
