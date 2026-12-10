# One image for a school-os install (ADR 0008): the server, the built web app and the admin CLI.
# Build: docker build -t school-os .   Run: see compose.yaml and docs/deploy.md.

FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /app

# Download every package once (cached between builds), then build the web app against the real
# server (VITE_API=server: no fake data, real sign-in).
FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
  pnpm config set store-dir /pnpm/store \
  && pnpm install --frozen-lockfile --network-concurrency 16
RUN VITE_API=server pnpm --filter @school-os/web build
# The server's production dependencies only, from the store filled above (no second download).
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
  rm -rf node_modules apps/*/node_modules packages/*/node_modules modules/*/node_modules \
  && pnpm install --frozen-lockfile --prod --offline --filter "@school-os/server..."

# Runtime: Node runs the server's TypeScript source directly (type stripping), so there is no
# server build step.
FROM base AS runtime
ENV NODE_ENV=production PORT=3000 WEB_ROOT=/app/apps/web/dist FILE_STORAGE_DIR=/data/files
COPY --from=build /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/contract packages/contract
COPY --from=build /app/apps/server apps/server
COPY --from=build /app/apps/web/dist apps/web/dist
RUN printf '#!/bin/sh\nexec node /app/apps/server/src/admin.ts "$@"\n' > /usr/local/bin/school-os \
  && chmod +x /usr/local/bin/school-os \
  && mkdir -p /data/files /backups && chown -R node:node /data /backups
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://localhost:3000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "apps/server/src/main.ts"]
