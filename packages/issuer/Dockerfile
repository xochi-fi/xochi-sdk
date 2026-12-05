# ERC-8262 testnet credential issuer (@xochi/issuer). Build from the repo root:
#
#   docker build -f packages/issuer/Dockerfile -t xochi-issuer .
#
# The service runs from TypeScript source under Node's type stripping; the
# image builds only what it imports (@xochi/sdk, @xochi/provider). It holds no
# signing key: mount the publisher keystore, the two secret files and the state
# directory, and run it in the network namespace of the chain's signing daemon
# (packages/issuer/README.md, "Deploy").

# Same Node 22 base, pinned by digest, as ansible-riddler roles/erc8262_issuer.
ARG NODE_IMAGE=node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

FROM ${NODE_IMAGE} AS build
WORKDIR /opt/src/xochi-sdk
COPY . .
RUN npm ci --no-audit --no-fund --ignore-scripts --include-workspace-root \
        -w @xochi/sdk -w @xochi/provider -w @xochi/issuer \
    && npm run build -w @xochi/sdk \
    && npm run build -w @xochi/provider

FROM ${NODE_IMAGE}
ARG ISSUER_UID=10030
RUN groupadd --system --gid "${ISSUER_UID}" erc8262 \
    && useradd --system --uid "${ISSUER_UID}" --gid "${ISSUER_UID}" \
        --no-create-home --shell /usr/sbin/nologin erc8262
WORKDIR /opt/src/xochi-sdk
COPY --from=build /opt/src/xochi-sdk/package.json /opt/src/xochi-sdk/package-lock.json ./
COPY --from=build /opt/src/xochi-sdk/packages ./packages
RUN npm ci --no-audit --no-fund --ignore-scripts --omit=dev -w @xochi/issuer \
    && npm cache clean --force \
    && node --experimental-strip-types -e 'await import("./packages/issuer/src/config.ts")'
USER erc8262
ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "--experimental-strip-types", "packages/issuer/src/main.ts"]
