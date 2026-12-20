FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
WORKDIR /opt/pierkit
ENV NODE_ENV=production
FROM base AS builder
COPY package.json package-lock.json ./
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY . .
# Limit peak memory on small VMs. Only the SDK needs type declarations.
# npm test and CI still type-check the entire project.
RUN node --max-old-space-size=96 --max-semi-space-size=2 node_modules/typescript/bin/tsc -p tsconfig.sdk.json --noCheck \
    && GOMAXPROCS=2 node_modules/.bin/esbuild src/cli/*.ts src/runtime/*.ts src/host/*.ts \
        --outbase=src --outdir=dist --platform=node --format=esm --target=es2024 \
    && GOMAXPROCS=2 npm run package:assets \
    && npm prune --offline --omit=dev --ignore-scripts --no-audit --no-fund

FROM base AS server
COPY --from=builder /opt/pierkit/node_modules ./node_modules
COPY --from=builder /opt/pierkit/dist ./dist
COPY --from=builder /opt/pierkit/package.json ./
COPY templates/AGENTS.md ./templates/
COPY docs/sdk.md ./docs/
USER node
EXPOSE 8787
CMD ["node","dist/host/main.js"]
