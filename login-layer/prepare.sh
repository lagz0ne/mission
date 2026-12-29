#!/bin/bash
# Prepare files only. This never contacts systemd or modifies Paseo.
set -euo pipefail
umask 077
[[ $# == 3 && "$1" == /* ]] || { echo "Usage: prepare.sh ABSOLUTE_DIRECTORY RELEASE_ARCHIVE LOGIN_NAME" >&2; exit 1; }
dest=$1
archive=$2
bun=$(command -v bun)
codex=$(command -v codex)
[[ $dest =~ ^/[a-zA-Z0-9_./-]+$ && $bun =~ ^/[a-zA-Z0-9_./-]+$ && ! -e $dest ]]
[[ $("$bun" --version) == 1.5.0 ]]
echo "12f37b25f34401284bb98c6848a96abd817fe54c2df86f698b80ba0e4e485d62  $archive" | sha256sum --check --status
mkdir -m 700 "$dest"
tar -xOzf "$archive" cli-proxy-api > "$dest/cli-proxy-api"
echo "d0a29b1f0d11833b98b368a20cba7a3c540c7f6c6741e15e368e862d452c8572  $dest/cli-proxy-api" | sha256sum --check --status
chmod 700 "$dest/cli-proxy-api"
printf '%s\n' "$codex" > "$dest/codex.path"
src=$(dirname "$0")
cp "$src/kit.ts" "$src/layer.ts" "$src/control" "$dest/"
chmod 700 "$dest/control"
ln -s "$bun" "$dest/bun"
"$dest/control" init "$3"
for part in proxy layer; do
  action=proxy
  errors=null
  # The layer writes only fixed words. The proxy's own output can name an account.
  [[ $part != layer ]] || { action=serve; errors=journal; }
  cat > "$dest/mission-login-$part.service" <<UNIT
[Unit]
Description=Mission login $part

[Service]
WorkingDirectory=$dest
ExecStart=$bun --no-env-file $dest/kit.ts $action
Restart=on-failure
RestartSec=4
MemoryMax=512M
MemorySwapMax=0
UMask=0077
NoNewPrivileges=yes
StandardOutput=null
StandardError=$errors

[Install]
WantedBy=default.target
UNIT
done
