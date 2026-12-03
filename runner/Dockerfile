# syntax=docker/dockerfile:1

# The runner owns the DayZ server process for the manager. It changes almost never, so rebuilding
# the manager does not touch this image and the game keeps running.
FROM node:25-bookworm-slim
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
CMD ["node", "runner.mjs"]
