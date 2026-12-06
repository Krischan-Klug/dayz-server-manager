# syntax=docker/dockerfile:1

# The runner owns the DayZ server process for the manager. It changes almost never, so rebuilding
# the manager does not touch this image and the game keeps running.
# Pinned by digest: builds that pull the newest base image (Coolify always does) would otherwise
# make a new runner image whenever Node or Debian publish one, and restart the game with the next
# deployment. Update the digest on purpose, together with a planned restart.
FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
# No version label: a new label is a new image, and a new image would restart the game on every
# manager release. The manager's version is the one that counts.
LABEL org.opencontainers.image.title="dayz-server-manager-runner" \
      org.opencontainers.image.source="https://github.com/Krischan-Klug/dayz-server-manager" \
      org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production \
    TZ=UTC

# The DayZ server needs only libcap.so.2 beyond the base image: found with ldd on the binary; its
# curl is linked statically, and the running game maps no libcurl.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates tzdata libcap2 \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir /data && chown node:node /data

WORKDIR /runner
COPY runner.mjs ./

USER node
# Shared with the manager: installation, content and the runner token.
VOLUME /data
EXPOSE 8090
# Healthy means the runner answers. A stopped game is a normal state (backup, update), not a failure.
# With Node, because the image has no curl.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8090/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "runner.mjs"]
