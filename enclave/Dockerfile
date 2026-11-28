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
    ENCLAVE_PORT=8787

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
RUN pnpm install --frozen-lockfile --ignore-scripts --prod --filter "@inquest/enclave..."

COPY packages/core/src packages/core/src
COPY publisher/src publisher/src
COPY enclave/src enclave/src

USER node
EXPOSE 8787
CMD ["enclave/node_modules/.bin/tsx", "enclave/src/bin/enclave.ts"]
