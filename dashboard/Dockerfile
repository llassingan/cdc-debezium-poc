# === Logistics CDC Dashboard — Dockerfile ===
# Builds a production-optimized Next.js container suitable for Docker Compose
# orchestration. Designed for the CDC PoC where the dashboard runs alongside
# PostgreSQL, Kafka, ClickHouse, and the data generator in a single compose stack.
#
# Port mapping: container:3000 → host:9000 (see docker-compose.yml).
# The 9000-series port range isolates this PoC from other services on shared hosts.

# --- Base image ---
# node:20-alpine — Alpine Linux variant keeps the image small (~150MB vs ~1GB for
# the full Debian image). Node.js 20 LTS is chosen because Next.js 14 officially
# supports it. In a PoC we don't need the LTS lifecycle guarantees of Node 18,
# but we DO want the latest V8 optimizations for server-side rendering.
FROM node:20-alpine

# --- Working directory ---
# All subsequent COPY/RUN commands execute relative to /app.
# This matches Next.js conventions and keeps paths short for debugging.
WORKDIR /app

# --- Dependency install (cached layer) ---
# COPY package*.json FIRST, then npm ci — this is the classic Docker layer caching
# trick. As long as package.json and package-lock.json don't change, Docker reuses
# the cached layer and skips npm install entirely. This saves ~30 seconds on every
# rebuild during development.
COPY package*.json ./

# npm ci —only=production:
#   npm ci — uses the exact lockfile versions (reproducible builds), NOT ^/~ ranges.
#   --only=production — skips devDependencies (TypeScript, ESLint, etc.). The build
#     step below runs tsc/next build during the image build, but after that we don't
#     need the dev tooling inside the container. Reduces image size by ~200MB.
RUN npm ci --only=production

# --- Source code + build ---
# COPY everything AFTER the dependency layer. Any change to source code
# invalidates only this layer — the npm ci layer above stays cached.
COPY . .

# npm run build runs `next build`, which:
#   1. Compiles TypeScript to JavaScript
#   2. Bundles client-side code with webpack/Turbopack
#   3. Generates static HTML for server-rendered routes
#   4. Produces a standalone output (because output: 'standalone' in next.config.js)
# The standalone output embeds a minimal Node.js server (node_modules/.next/standalone)
# so we DON'T need a separate web server like Nginx in front.
RUN npm run build

# --- Runtime ---
# EXPOSE 3000 — internal container port. Docker Compose maps this to host:9000.
# For this PoC, 3000 is the Next.js default; changing it adds no value.
EXPOSE 3000

# CMD ["npm", "start"] — runs `next start`, which starts the production Node.js
# server bundled by the standalone output. We use npm start (not `node server.js`
# directly) because the standalone output includes a helper script that sets up
# the correct NODE_PATH and handles SIGTERM/SIGINT for graceful shutdown.
# In Docker Compose, graceful shutdown matters because `docker compose down`
# sends SIGTERM to all containers and expects them to stop within 10 seconds.
CMD ["npm", "start"]
