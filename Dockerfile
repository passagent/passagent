# One Node process for all of it: the site, the API, the files of jobs, the index of the chain and the launch watcher.
# TOKEN_MINT and X_URL are not taken here. They are settings of the running server and must never be part of a page (server/src/launch.ts).
FROM node:24-bookworm-slim AS build
WORKDIR /srv
COPY package.json package-lock.json tsconfig.json LICENSE ./
COPY web/package.json ./web/
COPY packages/sdk/package.json ./packages/sdk/
COPY packages/cli/package.json ./packages/cli/
COPY packages/mcp/package.json ./packages/mcp/
COPY packages/runner/package.json ./packages/runner/
COPY server/package.json ./server/
RUN npm ci --no-audit --no-fund --include-workspace-root -w web -w escrow-sdk -w escrow-server -w escrow-cli -w escrow-mcp -w escrow-runner
COPY packages ./packages
COPY registry ./registry
COPY web ./web
COPY tools/pack.ts ./tools/
# The address in link previews. Railway gives the second one to every build of a service that has a domain.
ARG SITE_URL=""
ARG RAILWAY_PUBLIC_DOMAIN=""
# The network that wallets are asked to sign for. The same setting as the server's.
ARG CLUSTER="mainnet-beta"
RUN site="${SITE_URL:-${RAILWAY_PUBLIC_DOMAIN:+https://$RAILWAY_PUBLIC_DOMAIN}}" \
 && VITE_CHAIN="solana:$(echo "${CLUSTER:-mainnet-beta}" | sed s/-beta//)" VITE_SITE_URL="$site" npm exec -w web -- vite build \
 && SITE_URL="$site" node tools/pack.ts

FROM node:24-bookworm-slim
# Looking up a name takes a thread, and a name server that does not answer holds it for ten seconds. Four threads are too few for that.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 DRAIN_SECONDS=5 CALM_SECONDS=20 UV_THREADPOOL_SIZE=32
WORKDIR /srv
COPY package.json package-lock.json ./
COPY packages/sdk/package.json ./packages/sdk/
COPY server/package.json ./server/
RUN npm ci --no-audit --no-fund --omit=dev -w escrow-sdk -w escrow-server && npm cache clean --force
COPY packages/sdk/src ./packages/sdk/src
COPY packages/runner ./packages/runner
COPY registry ./registry
COPY server/src ./server/src
COPY --from=build /srv/web/dist ./web/dist
USER node
EXPOSE 8787
# Node itself is the first process, so it hears the signal to stop.
CMD ["node", "server/src/main.ts"]
