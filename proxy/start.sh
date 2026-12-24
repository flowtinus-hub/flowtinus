#!/bin/sh
set -e

# reading the configuration makes the CA, so its root is there for the server before the proxy is healthy
caddy validate --config /etc/caddy/Caddyfile
install -m 644 /data/caddy/pki/authorities/local/root.crt /ca/root.crt
exec caddy run --config /etc/caddy/Caddyfile
