# ========== Stage 1: Builder ==========
FROM node:22-alpine AS builder

RUN apk add --no-cache python3 make g++

WORKDIR /build

COPY package*.json ./
RUN npm ci

COPY index.html vite.config.ts tsconfig*.json tailwind.config.* postcss.config.* ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev

# ========== Stage 2: Runner ==========
FROM node:22-alpine AS runner

RUN apk add --no-cache tzdata su-exec \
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
    && chown -R node:node /app

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "dist/server/index.js"]
