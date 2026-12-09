# syntax=docker/dockerfile:1

# Node 22 LTS: compatible con el binario nativo de better-sqlite3 (ABI estable).
FROM node:22-alpine AS deps
WORKDIR /app
# Solo se usan si no existe binario precompilado para musl.
RUN apk add --no-cache python3 make g++
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine AS runtime
WORKDIR /app
RUN echo "os-refresh 2026-12-09" && apk upgrade --no-cache
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/app/data
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
COPY web ./web
RUN mkdir -p /app/data && chown -R node:node /app
USER node
EXPOSE 3000
CMD ["node", "server/index.js"]
