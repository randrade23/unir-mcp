# syntax=docker/dockerfile:1.7

FROM node:22-bookworm-slim AS build
WORKDIR /repo
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Pin pnpm to the version in package.json's "packageManager".
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
RUN corepack enable && corepack install
COPY packages/api/package.json packages/api/
COPY packages/mcp/package.json packages/mcp/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store
COPY tsconfig.base.json ./
COPY packages packages
RUN pnpm -r build
# Self-contained, production-only trees: package.json + dist + node_modules (pnpm 10 needs inject-workspace-packages
# or --legacy for `deploy`; there are no workspace deps here, so --legacy is the plain behaviour).
RUN pnpm --filter @unir-mcp/api deploy --legacy --prod /out/api \
 && pnpm --filter @unir-mcp/mcp deploy --legacy --prod /out/mcp

FROM gcr.io/distroless/nodejs22-debian12:nonroot AS api
LABEL org.opencontainers.image.title="unir-mcp-api" \
      org.opencontainers.image.description="REST API over the TML Mobilidade hub for UNIR buses (backend of unir-mcp)" \
      org.opencontainers.image.source="https://github.com/randrade23/unir-mcp" \
      org.opencontainers.image.licenses="MIT"
WORKDIR /app
COPY --from=build --chown=nonroot:nonroot /out/api/package.json ./
COPY --from=build --chown=nonroot:nonroot /out/api/node_modules ./node_modules
COPY --from=build --chown=nonroot:nonroot /out/api/dist ./dist
# V8 sizes its heap from the container limit and its default is too small here: the timetable is ~150 MB of objects
# and a 6-hourly refresh briefly holds two. 448 MB leaves room for the refresh and fits a 768 MiB container
# (heap + zip buffers + runtime). Override with NODE_OPTIONS for a different limit.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8788 NODE_OPTIONS=--max-old-space-size=448
EXPOSE 8788
CMD ["dist/server.js"]

FROM gcr.io/distroless/nodejs22-debian12:nonroot AS server
LABEL org.opencontainers.image.title="unir-mcp-server" \
      org.opencontainers.image.description="MCP server (Streamable HTTP) for UNIR buses; needs UNIR_API_URL" \
      org.opencontainers.image.source="https://github.com/randrade23/unir-mcp" \
      org.opencontainers.image.licenses="MIT"
WORKDIR /app
COPY --from=build --chown=nonroot:nonroot /out/mcp/package.json ./
COPY --from=build --chown=nonroot:nonroot /out/mcp/node_modules ./node_modules
COPY --from=build --chown=nonroot:nonroot /out/mcp/dist ./dist
ENV NODE_ENV=production MCP_TRANSPORT=http MCP_HTTP_HOST=0.0.0.0 MCP_HTTP_PORT=8798 MCP_READONLY=1
EXPOSE 8798
CMD ["dist/index.js"]
