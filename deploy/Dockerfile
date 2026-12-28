# M2-10: one Dockerfile, two images, built natively on the arm64 box (and on Apple-silicon laptops).
#
#   docker build -f deploy/Dockerfile --target web  -t just-us-web:<sha>  .
#   docker build -f deploy/Dockerfile --target jobs -t just-us-jobs:<sha> --build-arg JUST_US_GIT_REVISION=<sha> .
#
# Stage order matters for the classic builder (no BuildKit on some laptops): it builds every stage
# up to the target, so the web chain comes first and `--target web` never installs dev dependencies.
# No `RUN --mount=type=cache` for the same reason; the manifests layer already caches `npm ci`.

# Bookworm is glibc, matching the lockfile's linux-arm64-gnu bindings (rolldown, lightningcss,
# tailwind oxide, sharp). Digest of the multi-arch index, pulled 2026-12-19.
ARG NODE_IMAGE=node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202

FROM ${NODE_IMAGE} AS manifests
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/db/package.json packages/db/package.json
COPY packages/geo/package.json packages/geo/package.json
COPY packages/ingest/package.json packages/ingest/package.json
COPY packages/mail/package.json packages/mail/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/web/package.json packages/web/package.json

# Runtime dependencies only (M2-10 research R§3.4: 407 packages). The server bundle inlines
# workspace code, so the dangling node_modules/@just-us/* links are harmless.
FROM manifests AS deps-runtime
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# The long-running, internet-facing process: no sources, no tsx, read-only root filesystem in compose.
# serve-release.ts loads M2-09's serve-web.ts from its own directory at run time (the adapter runs in
# middleware mode; serve-web refuses non-allow-listed methods with 405 and serves client/).
FROM deps-runtime AS web
COPY packages/web/scripts/serve-release.ts /app/serve-release.ts
COPY packages/web/scripts/serve-web.ts /app/serve-web.ts
ENV NODE_ENV=production
USER node
CMD ["node", "/app/serve-release.ts"]

# Full install: tsx (root devDependency), drizzle-kit, TypeScript 6 for Vue's compiler.
FROM manifests AS deps-full
RUN npm ci --no-audit --no-fund

FROM deps-full AS jobs
COPY tsconfig.base.json ./
COPY packages/ packages/
COPY deploy/jobs/entrypoint.sh deploy/jobs/entrypoint.sh
# astro build writes its generated types and Vite's caches; everything else stays root-owned.
# Astro and Vite write under the root and the web package's own node_modules (Vite's dep optimizer
# uses packages/web/node_modules/.astro/vite-sync; found by the local stack rehearsal).
RUN mkdir -p packages/web/.astro node_modules/.vite node_modules/.astro \
    packages/web/node_modules/.astro packages/web/node_modules/.vite \
  && chown -R node:node packages/web/.astro node_modules/.vite node_modules/.astro \
    packages/web/node_modules/.astro packages/web/node_modules/.vite
ARG JUST_US_GIT_REVISION
ENV JUST_US_GIT_REVISION=${JUST_US_GIT_REVISION}
USER node
ENTRYPOINT ["/app/deploy/jobs/entrypoint.sh"]
