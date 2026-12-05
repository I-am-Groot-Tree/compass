FROM node:24.16.0-bookworm-slim@sha256:2c87ef9bd3c6a3bd4b472b4bec2ce9d16354b0c574f736c476489d09f560a203 AS build
WORKDIR /app
RUN npm install --global pnpm@11.3.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/mcp-gateway/package.json apps/mcp-gateway/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/agent/package.json apps/agent/package.json
COPY apps/memory/package.json apps/memory/package.json
ARG COMPASS_NPM_REGISTRY=https://registry.npmjs.org/
RUN --mount=type=cache,id=compass-pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir=/pnpm/store --fetch-timeout=300000 --network-concurrency=8 --registry=${COMPASS_NPM_REGISTRY}
COPY apps/mcp-gateway apps/mcp-gateway
RUN pnpm --filter @compass/mcp-gateway build

FROM build AS database-tools
USER node
CMD ["node", "apps/mcp-gateway/scripts/db-setup.mjs"]

FROM node:24.16.0-bookworm-slim@sha256:2c87ef9bd3c6a3bd4b472b4bec2ce9d16354b0c574f736c476489d09f560a203 AS runtime
WORKDIR /app
ENV NODE_ENV=production HOSTNAME=0.0.0.0 MCP_GATEWAY_PORT=8105
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/apps/mcp-gateway/package.json ./apps/mcp-gateway/package.json
COPY --from=build --chown=node:node /app/apps/mcp-gateway/node_modules ./apps/mcp-gateway/node_modules
COPY --from=build --chown=node:node /app/apps/mcp-gateway/dist ./apps/mcp-gateway/dist
COPY --from=build --chown=node:node /app/apps/mcp-gateway/db ./apps/mcp-gateway/db
USER node
EXPOSE 8105
CMD ["node", "apps/mcp-gateway/dist/index.js"]
