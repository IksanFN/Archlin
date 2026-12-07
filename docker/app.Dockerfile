# One build stage, three runtime images (web, worker, migrate). Built from the cortex/ directory:
#   podman build -f docker/app.Dockerfile --target web .
FROM node:24-slim AS build
# `pnpm stack:up` prunes only dangling images that carry this label, so it never touches other projects' images.
LABEL io.archlin.stack=cortex
RUN npm install -g pnpm@12.18.0
WORKDIR /repo
# The model and the package store come before the source, so a code change reuses both layers and downloads nothing.
COPY scripts/fetch-model.mjs scripts/
COPY models/multilingual-e5-small.json models/
# The only connection to Hugging Face. Each file is checked against the pinned manifest, so a failed check fails the build.
RUN node scripts/fetch-model.mjs /repo/models/cache
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile
RUN pnpm --filter @archlin/web build && pnpm --filter @archlin/worker build && pnpm --filter @archlin/migrate build
RUN pnpm --filter @archlin/worker deploy --prod /deploy/worker
# Binaries for other platforms are never loaded in this Linux image.
RUN find /deploy/worker/node_modules /repo/apps/web/.output/server/node_modules -type d -path "*onnxruntime-node/bin/napi-v6/*" \( -name win32 -o -name darwin \) -prune -exec rm -rf {} +

FROM node:24-slim AS web
LABEL io.archlin.stack=cortex
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.output ./.output
COPY --from=build --chown=node:node /repo/models/cache /app/models
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 ARCHLIN_MODELS_DIR=/app/models ARCHLIN_EMBEDDING=e5
RUN mkdir -p /data/files && chown node:node /data/files
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD ["node","-e","fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node",".output/server/index.mjs"]

# The migrate bundle carries its dependencies. The worker bundle leaves the transformers runtime and its native bindings external, so it also gets the deployed node_modules.
FROM node:24-slim AS worker
LABEL io.archlin.stack=cortex
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/worker/dist ./dist
COPY --from=build --chown=node:node /deploy/worker/node_modules ./node_modules
COPY --from=build --chown=node:node /repo/models/cache /app/models
ENV NODE_ENV=production ARCHLIN_MODELS_DIR=/app/models ARCHLIN_EMBEDDING=e5
RUN mkdir -p /data/files && chown node:node /data/files
USER node
CMD ["node","dist/main.mjs"]

FROM node:24-slim AS migrate
LABEL io.archlin.stack=cortex
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/migrate/dist ./dist
ENV NODE_ENV=production
USER node
CMD ["node","dist/main.mjs"]
