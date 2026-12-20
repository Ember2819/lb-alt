FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
WORKDIR /opt/pierkit
ENV NODE_ENV=production
FROM base AS builder
COPY package.json package-lock.json ./
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run package && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM base AS server
COPY --from=builder /opt/pierkit/node_modules ./node_modules
COPY --from=builder /opt/pierkit/dist ./dist
COPY --from=builder /opt/pierkit/package.json ./
COPY templates/AGENTS.md ./templates/
COPY docs/sdk.md ./docs/
USER node
EXPOSE 8787
CMD ["node","dist/host/main.js"]
