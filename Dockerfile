# ========== Stage 1: Builder ==========
FROM node:22-alpine AS builder

ARG ALPINE_MIRROR=mirrors.aliyun.com
ARG NPM_REGISTRY=https://registry.npmmirror.com
ARG NODE_DISTURL=https://npmmirror.com/mirrors/node
ARG SQLITE_BINARY_MIRROR=https://registry.npmmirror.com/-/binary/better-sqlite3

RUN if [ -n "$ALPINE_MIRROR" ]; then \
        sed -Ei "s|https?://[^/]*alpinelinux\.org(/alpine)?|https://${ALPINE_MIRROR%/alpine}/alpine|g" /etc/apk/repositories; \
    fi \
    && apk add --no-cache python3 make g++

WORKDIR /build

COPY package*.json ./
RUN if [ -n "$NPM_REGISTRY" ]; then export npm_config_registry="$NPM_REGISTRY"; fi \
    && if [ -n "$NODE_DISTURL" ]; then export npm_config_disturl="$NODE_DISTURL"; fi \
    && if [ -n "$SQLITE_BINARY_MIRROR" ]; then export npm_config_better_sqlite3_binary_host_mirror="$SQLITE_BINARY_MIRROR"; fi \
    && npm ci

COPY index.html vite.config.ts tsconfig*.json tailwind.config.* postcss.config.* ./
COPY public ./public
COPY scripts ./scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev

# ========== Stage 2: Runner ==========
FROM node:22-alpine AS runner

ARG ALPINE_MIRROR=mirrors.aliyun.com

RUN if [ -n "$ALPINE_MIRROR" ]; then \
        sed -Ei "s|https?://[^/]*alpinelinux\.org(/alpine)?|https://${ALPINE_MIRROR%/alpine}/alpine|g" /etc/apk/repositories; \
    fi \
    && apk add --no-cache tzdata su-exec \
    && cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime \
    && echo "Asia/Shanghai" > /etc/timezone

ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    PORT=8080 \
    DATA_DIR=/app/data

WORKDIR /app

COPY --from=builder /build/node_modules ./node_modules
COPY --from=builder /build/dist ./dist
COPY --from=builder /build/package.json ./package.json
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
    && chmod +x /usr/local/bin/docker-entrypoint.sh \
    && mkdir -p /app/data/backups \
    && chmod -R u+rwX,go+rX /app/dist /app/package.json \
    && chown -R node:node /app

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "dist/server/index.js"]
