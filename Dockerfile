# syntax=docker/dockerfile:1
ARG IMAGE_REGISTRY=docker.io
FROM ${IMAGE_REGISTRY}/oven/bun:1.4.4-slim AS install-prod

WORKDIR /app
# EXTRA_CA_PEM: base64 of a corporate TLS-inspection root CA, for `bun install` behind such a proxy.
# Empty builds without it. A CA is public, so a build arg is safe.
ARG EXTRA_CA_PEM=""
COPY --link package.json bun.lock ./
RUN --mount=type=cache,id=orch-bun,target=/root/.bun/install/cache \
    if [ -n "$EXTRA_CA_PEM" ]; then \
      echo "$EXTRA_CA_PEM" | base64 -d > /tmp/extra-ca.pem; \
      export NODE_EXTRA_CA_CERTS=/tmp/extra-ca.pem; \
    fi; \
    bun install --frozen-lockfile --production --omit=peer

COPY --link . ./
ARG GIT_SHA
ARG GIT_BRANCH
ARG BUILD_TIME
ENV HOME=/home/bun \
    HARNESS_ORCH_HOME=/home/bun/.harness-orch \
    ORCH_BIN_DIR=/usr/local/bin \
    ORCH_CONFIG_LINK=/app/config \
    ORCH_HERDR=0 \
    ORCH_NO_OPEN=1
RUN bun install.ts --headless && chown -R bun:bun /app /home/bun

FROM ${IMAGE_REGISTRY}/oven/bun:1.4.4-slim AS release
WORKDIR /app
ENV HOME=/home/bun \
    HARNESS_ORCH_HOME=/home/bun/.harness-orch \
    PATH=/usr/local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    ORCH_HERDR=0 \
    ORCH_NO_OPEN=1
COPY --link --from=install-prod /app /app
COPY --link --from=install-prod /home/bun /home/bun
# COPY would dereference the install-prod symlink into a plain file that cannot find ../core/cli.ts,
# so the release stage recreates the link to the same target install.ts --headless uses.
RUN ln -sf /app/skills/orch/scripts/dispatch.ts /usr/local/bin/orch
USER bun
EXPOSE 6724
ENTRYPOINT ["orch", "serve", "--host", "0.0.0.0"]
