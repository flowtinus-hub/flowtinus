#!/bin/sh
# Bun's fetch takes every *.localhost name to the loopback, whatever the DNS says. This runs in the server's network,
# where that loopback is, and hands the connection to the proxy.
nc -lk -s 127.0.0.1 -p "$PROXY_PORT" -e nc proxy "$PROXY_PORT" &

# a server that restarts has a new network: ending, this container joins it
failures=0
while [ "$failures" -lt 3 ]; do
    sleep 5
    if nc -z 127.0.0.1 5190; then failures=0; else failures=$((failures + 1)); fi
done
exit 1
