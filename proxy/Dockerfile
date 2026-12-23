# The reference proxy's image: Caddy with a real build of the editor. Built from the repository root.
#
#   docker compose --profile server --profile proxy build
FROM oven/bun:1.4.4-slim AS editor

WORKDIR /app

COPY package.json bun.lock ./
COPY flowtinus.core/package.json flowtinus.core/
COPY flowtinus.cli/package.json flowtinus.cli/
COPY flowtinus.server/package.json flowtinus.server/
COPY flowtinus.editor/package.json flowtinus.editor/
COPY flowtinus.perf/package.json flowtinus.perf/
COPY flowtinus.vscode/package.json flowtinus.vscode/
RUN bun install --frozen-lockfile --ignore-scripts --filter '@flowtinus/editor'

COPY flowtinus.core/src flowtinus.core/src
COPY flowtinus.core/tsconfig.json flowtinus.core/
COPY flowtinus.editor flowtinus.editor
RUN cd flowtinus.editor && bun --bun vite build

FROM caddy:2.11.9-alpine

COPY proxy/Caddyfile /etc/caddy/Caddyfile
COPY --chmod=755 proxy/start.sh proxy/keycloak-loopback.sh /usr/local/bin/
COPY --from=editor /app/flowtinus.editor/dist /srv

CMD ["start.sh"]
