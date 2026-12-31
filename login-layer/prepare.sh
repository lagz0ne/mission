#!/bin/bash
# Prepare files only. This never contacts systemd or modifies Paseo.
set -euo pipefail
umask 077
[[ $# == 3 && "$1" == /* ]] || { echo "Usage: prepare.sh ABSOLUTE_DIRECTORY RELEASE_ARCHIVE LOGIN_NAME" >&2; exit 1; }
dest=$1
archive=$2
stop() { echo "$1" >&2; exit 1; }
# All of this comes before the first write, so that a stop leaves nothing behind.
bun=$(command -v bun) || stop "Put Bun 1.5.0 on the PATH of this account."
[[ $(flock --version 2>/dev/null) == *util-linux* ]] || stop "flock is missing. Install util-linux and put flock on the PATH of this account."
[[ $(openssl version 2>/dev/null) == "OpenSSL 3."* ]] || stop "Put OpenSSL 3 on the PATH of this account."
[[ $dest =~ ^/[a-zA-Z0-9_./-]+$ && $bun =~ ^/[a-zA-Z0-9_./-]+$ ]] || stop "Use paths without spaces."
[[ ! -e $dest ]] || stop "Choose a new directory: $dest is there already."
[[ $("$bun" --version) == 1.5.0 ]] || stop "Expected Bun 1.5.0."
[[ $3 =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$ ]] || stop "Use letters, digits, - and _ in the login name."
echo "12f37b25f34401284bb98c6848a96abd817fe54c2df86f698b80ba0e4e485d62  $archive" | sha256sum --check --status ||
  stop "The archive is not the CLIProxyAPI 8.1.40 release for Linux amd64."
mkdir -m 700 "$dest"
tar -xOzf "$archive" cli-proxy-api > "$dest/cli-proxy-api"
echo "d0a29b1f0d11833b98b368a20cba7a3c540c7f6c6741e15e368e862d452c8572  $dest/cli-proxy-api" | sha256sum --check --status
chmod 700 "$dest/cli-proxy-api"
src=$(dirname "$0")
cp "$src/kit.ts" "$src/layer.ts" "$src/outcomes.ts" "$src/common.ts" "$src/control" "$src/certificates.sh" "$dest/"
chmod 700 "$dest/control" "$dest/certificates.sh"
ln -s "$bun" "$dest/bun"
"$dest/control" init "$3"
"$dest/certificates.sh"
for part in proxy layer; do
  action=proxy
  [[ $part != layer ]] || action=serve
  cat > "$dest/mission-login-$part.service" <<UNIT
[Unit]
Description=Mission login $part

[Service]
WorkingDirectory=$dest
ExecStart=$bun --no-env-file $dest/kit.ts $action
Restart=on-failure
RestartSec=4
RestartPreventExitStatus=78
MemoryMax=512M
MemorySwapMax=0
UMask=0077
NoNewPrivileges=yes
StandardOutput=null
StandardError=journal

[Install]
WantedBy=default.target
UNIT
done
