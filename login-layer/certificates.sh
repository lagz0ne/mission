#!/bin/bash
# Run in the prepared kit, with both services and the builder stopped.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
[[ -f internal && -f management && $(stat -c %a .) == 700 ]] || exit 1
tmp=$(mktemp -d .certs-XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
(
  cd "$tmp"
  cat > leaf.ext <<EXT
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
subjectAltName=IP:127.0.0.1
EXT
  for service in proxy layer; do
    # Sign exactly one loopback leaf per CA. Never retain a signing key.
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 366 \
      -subj "/CN=Mission $service root" -keyout root.key -out "$service-ca.pem" \
      -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign,cRLSign'
    openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
      -subj "/CN=Mission $service" -keyout "$service.key" -out leaf.csr
    openssl x509 -req -in leaf.csr -CA "$service-ca.pem" -CAkey root.key \
      -days 365 -extfile leaf.ext -out "$service.pem"
    rm root.key
    openssl verify -CAfile "$service-ca.pem" -verify_ip 127.0.0.1 "$service.pem"
  done
)
mv "$tmp"/*.pem "$tmp"/*.key .
