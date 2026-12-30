#!/bin/bash
# Prepare the builder's side, in the builder's OS account. Files only: no service, no login, no change to Paseo.
set -euo pipefail
umask 077
[[ $# == 1 && "$1" == /* ]] || { echo "Usage: prepare-builder.sh ABSOLUTE_DIRECTORY" >&2; exit 1; }
dest=$1
stop() { echo "$1" >&2; exit 1; }
bun=$(command -v bun) || stop "Put Bun 1.5.0 on the PATH of this account."
codex=$(command -v codex) || stop "Put codex on the PATH of this account."
[[ $(flock --version 2>/dev/null) == *util-linux* ]] || stop "flock is missing. Install util-linux and put flock on the PATH of this account."
[[ $dest =~ ^/[a-zA-Z0-9_./-]+$ && $bun =~ ^/[a-zA-Z0-9_./-]+$ ]] || stop "Use paths without spaces."
[[ ! -e $dest ]] || stop "Choose a new directory: $dest is there already."
[[ $("$bun" --version) == 1.5.0 ]] || stop "Expected Bun 1.5.0."
mkdir -m 700 "$dest"
printf '%s\n' "$codex" > "$dest/codex.path"
src=$(dirname "$0")
cp "$src/launch.ts" "$src/common.ts" "$src/launch" "$dest/"
chmod 700 "$dest/launch"
ln -s "$bun" "$dest/bun"
