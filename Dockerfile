# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    TZ=UTC

# curl downloads SteamCMD and serves the health check; the 32-bit libraries run SteamCMD. The game
# runs in the runner image.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl tzdata \
      lib32gcc-s1 lib32stdc++6 \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir /data /secrets /steam && chown node:node /data /secrets /steam && chmod 700 /secrets /steam

WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# The manager's version: compose.yaml sets it, CI checks that it matches package.json. Declared
# after the layers above, so a new version does not rebuild them.
ARG VERSION=unknown
LABEL org.opencontainers.image.title="dayz-server-manager" \
      org.opencontainers.image.version="$VERSION" \
      org.opencontainers.image.source="https://github.com/Krischan-Klug/dayz-server-manager" \
      org.opencontainers.image.licenses="MIT"

USER node
# Everything an instance owns lives here: installation, content, backups. Shared with the runner.
VOLUME /data
# The manager's own secrets: accounts and the session key. Never shared with the runner.
VOLUME /secrets
# SteamCMD and its saved Steam login. Never shared with the runner: the manager runs SteamCMD, so the
# game must not be able to replace it.
VOLUME /steam
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD curl -fsS http://127.0.0.1:8080/api/health || exit 1
CMD ["node", "dist/main.js"]
