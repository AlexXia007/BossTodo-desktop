FROM node:22-bookworm-slim@sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392 AS admin-ui
WORKDIR /ui
COPY admin-ui/package.json admin-ui/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund --fetch-timeout=60000 --fetch-retries=2
COPY admin-ui ./
ARG PUBLIC_BASE_PATH=/bosstodo/admin/
ENV PUBLIC_BASE_PATH=$PUBLIC_BASE_PATH
RUN npm run build

FROM node:22-bookworm-slim@sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392 AS dependencies
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY vendor ./vendor
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund --fetch-timeout=60000 --fetch-retries=2

FROM postgres:16-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends 7zip && rm -rf /var/lib/apt/lists/*
ENV BOSSTODO_RELEASE_7ZIP=/usr/bin/7zz
WORKDIR /app
ENV NODE_ENV=production
COPY --from=dependencies /usr/local/bin/node /usr/local/bin/node
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json ./package.json
COPY src ./src
COPY scripts ./scripts
COPY --from=admin-ui /ui/dist ./admin-ui/dist

EXPOSE 4317
CMD ["node", "scripts/docker-start.js"]
