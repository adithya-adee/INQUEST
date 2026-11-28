# INQUEST enclave image for Phala Cloud (dstack, Intel TDX).
# Build from the repo root (the enclave reuses the publisher workspace package):
#   docker build -f enclave/Dockerfile --build-arg INQUEST_CODE_HASH=$(git rev-parse HEAD) -t inquest-enclave .
# No secrets are baked in: API_KEY, RPC_URL, SAS_* arrive as (Phala-encrypted)
# runtime env, and the signing key is derived inside the TEE via dstack.sock.
FROM node:22-slim

ARG INQUEST_CODE_HASH
RUN case "$INQUEST_CODE_HASH" in \
      *[!0-9a-f]*|"") echo "INQUEST_CODE_HASH build arg must be 40 lowercase hex" >&2; exit 1 ;; \
    esac; \
    [ "${#INQUEST_CODE_HASH}" -eq 40 ] || { echo "INQUEST_CODE_HASH must be 40 hex chars" >&2; exit 1; }

ENV INQUEST_CODE_HASH=${INQUEST_CODE_HASH} \
    NODE_ENV=production \
    ENCLAVE_HOST=0.0.0.0 \
    ENCLAVE_PORT=8787 \
    ENCLAVE_DATA_DIR=/data

WORKDIR /app
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.strict.json ./
# Every workspace manifest, so --frozen-lockfile sees the importers it expects;
# only the enclave's dependency closure is installed.
COPY packages/core/package.json packages/core/
COPY evidence-api/package.json evidence-api/
COPY cli/package.json cli/
COPY publisher/package.json publisher/
COPY enclave/package.json enclave/
COPY scripts/package.json scripts/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile --ignore-scripts --prod --filter "@inquest/enclave..."

COPY packages/core/src packages/core/src
COPY evidence-api/src evidence-api/src
COPY publisher/src publisher/src
COPY enclave/src enclave/src

# C08 PDF signature trust list. It is part of the code (code_hash covers it), so it
# ships IN the measured image and is never read from the sealed env. Copying the
# whole directory keeps this build working whether or not fixtures/trust/ exists
# yet: enclave/Dockerfile.dockerignore drops everything under fixtures/ except
# fixtures/trust/roots.pem and fixtures/trust/certs/ (public certificates only;
# test keys never enter the build context). evidence-api loads
# /app/fixtures/trust/roots.pem.
COPY fixtures/ fixtures/

# Sealed pack storage (ciphertext only; the key never leaves the TEE). Mounted
# as a persistent volume by the compose.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data

# Non-root by default. The enclave needs read+write on the dstack socket
# (/var/run/dstack.sock, mounted by the compose). At startup it checks this and
# exits 78 with a clear message if the socket is missing or root-only; then add
# `group_add: ["<socket gid>"]` (preferred) or `user: "0:0"` to the service in
# enclave/docker-compose.yml and re-render the compose.
USER node
EXPOSE 8787
CMD ["enclave/node_modules/.bin/tsx", "enclave/src/bin/enclave.ts"]
