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
# Debian trixie (glibc 2.41), not bookworm: bb.js's native amd64 backend, which
# Barretenberg.new() spawns at startup, needs GLIBC_2.39 / GLIBCXX_3.4.32.
ARG NODE_IMAGE=node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6

FROM ${NODE_IMAGE} AS build
WORKDIR /opt/src/xochi-sdk
COPY . .
RUN npm ci --no-audit --no-fund --ignore-scripts --include-workspace-root \
        -w @xochi/sdk -w @xochi/provider -w @xochi/issuer \
    && npm run build -w @xochi/sdk \
    && npm run build -w @xochi/provider
# Only what the service runs: every workspace manifest (npm resolves the
# workspace graph from them), the built sdk and provider, the issuer's source
# and the widget's request contract. No tests, fixtures or other sources.
RUN install -D -m 0644 package.json package-lock.json -t /out \
    && for manifest in packages/*/package.json; do \
        install -D -m 0644 "$manifest" "/out/$manifest"; \
    done \
    && cp -R packages/sdk/dist packages/sdk/circuits /out/packages/sdk/ \
    && cp -R packages/provider/dist /out/packages/provider/ \
    && cp -R packages/issuer/src /out/packages/issuer/ \
    && install -D -m 0644 packages/widget/src/credential/request.ts \
        /out/packages/widget/src/credential/request.ts

FROM ${NODE_IMAGE}
ARG ISSUER_UID=10030
RUN groupadd --system --gid "${ISSUER_UID}" erc8262 \
    && useradd --system --uid "${ISSUER_UID}" --gid "${ISSUER_UID}" \
        --no-create-home --shell /usr/sbin/nologin erc8262
WORKDIR /opt/src/xochi-sdk
COPY --from=build /out ./
RUN npm ci --no-audit --no-fund --ignore-scripts --omit=dev -w @xochi/issuer \
    && npm cache clean --force \
    && node --experimental-strip-types -e 'await import("./packages/issuer/src/issuer.ts")'
USER erc8262
ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "--experimental-strip-types", "packages/issuer/src/main.ts"]
