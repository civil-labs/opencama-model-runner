# syntax=docker/dockerfile:1
# The Hono server, with the frontend that it serves. Build it from the repository's root.

# The Node version in mise.toml. Not Alpine: DuckDB needs glibc.
FROM node:22.23.4-trixie-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/backend/package.json apps/backend/
COPY apps/frontend/package.json apps/frontend/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY packages packages
COPY apps/backend apps/backend
COPY apps/frontend apps/frontend
RUN pnpm --filter @model-runner/backend --filter @model-runner/frontend build
# Only what runs: the packages, without the ones for development.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm --filter @model-runner/backend deploy --prod --legacy /app
RUN cd /app && cp /repo/apps/backend/install-spatial.mjs . \
    && node install-spatial.mjs /duckdb && rm install-spatial.mjs

FROM node:22.23.4-trixie-slim
ARG MODEL_RUNNER_VERSION=dev
ENV NODE_ENV=production \
    NODE_OPTIONS=--enable-source-maps \
    MODEL_RUNNER_VERSION=$MODEL_RUNNER_VERSION \
    DUCKDB_EXTENSIONS=/duckdb \
    VOLUME_PATH=/data
# The worker's image has the same user, so both can write to the volume.
RUN groupadd --gid 10001 app && useradd --uid 10001 --gid app --no-create-home app \
    && install -d -o app -g app /data
WORKDIR /app
COPY --from=build /duckdb /duckdb
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/package.json package.json
COPY --from=build /repo/apps/backend/dist dist
COPY --from=build /repo/apps/frontend/dist public
COPY --from=build /repo/apps/backend/migrations migrations
COPY --from=build /repo/apps/backend/src/db/roles.sql src/db/roles.sql
USER 10001:10001
VOLUME /data
EXPOSE 4320
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --start-interval=1s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 4320}/api/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/main.js"]
