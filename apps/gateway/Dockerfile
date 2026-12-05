# syntax=docker/dockerfile:1.7-labs
# The Polaris Gateway. Build from the repository root:
#   docker build -f apps/gateway/Dockerfile -t polaris-gateway .
# Keep the Bun tag in step with the root package.json's packageManager.
FROM oven/bun:1.4.4 AS build
WORKDIR /src
# The lockfile covers every workspace, so their manifests come along; only the gateway's deps install.
COPY package.json bun.lock ./
COPY patches patches
COPY --parents apps/*/package.json packages/*/package.json extensions/*/package.json tooling/package.json ./
RUN bun install --frozen-lockfile --ignore-scripts --filter @polaris/gateway
COPY packages/protocol packages/protocol
COPY packages/client packages/client
COPY apps/gateway apps/gateway
# libsodium's prebuilt binaries come out beside the bundle as assets.
RUN bun build apps/gateway/src/main.ts --target bun --outdir /out

FROM oven/bun:1.4.4-slim
WORKDIR /app
COPY --from=build /out/ ./
COPY apps/gateway/drizzle drizzle
ENV MIGRATIONS_DIR=/app/drizzle
ENV PORT=8080
EXPOSE 8080
USER bun
CMD ["bun", "main.js"]
