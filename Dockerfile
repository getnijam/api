# syntax=docker/dockerfile:1

# The Nijam API image, published as ghcr.io/getnijam/api.
# To run Nijam, start from https://github.com/getnijam/nijam (compose file + guide).
# To build it yourself: docker build -t nijam-api .

# ---- build: compile TypeScript (needs devDependencies) -----------------------
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# ---- deps: production dependencies only --------------------------------------
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# ---- runtime -----------------------------------------------------------------
FROM node:22-bookworm-slim
# NODE_ENV=production also turns on migrations at boot (src/db/migrate.ts), so
# upgrading an instance is "pull the new image and restart".
ENV NODE_ENV=production \
    PORT=8787
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY public ./public
USER node
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "--import", "./dist/lib/instrument.js", "--enable-source-maps", "dist/index.js"]
