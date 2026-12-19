# ---------- Build stage ----------
FROM node:22-alpine AS builder

WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
# rewrites 目标为运行时 SSO_BACKEND_ORIGIN，构建期仅占位
ENV SSO_BACKEND_ORIGIN=http://server:8080 \
    NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ---------- Runtime stage ----------
FROM node:22-alpine

RUN addgroup -S nodejs -g 1001 && adduser -S nextjs -u 1001 -G nodejs

WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000

COPY --from=builder --chown=nextjs:nodejs /src/web/.next ./.next
COPY --from=builder --chown=nextjs:nodejs /src/web/node_modules ./node_modules
COPY --from=builder --chown=nextjs:nodejs /src/web/package.json ./package.json
COPY --from=builder --chown=nextjs:nodejs /src/web/next.config.ts ./next.config.ts
COPY --from=builder --chown=nextjs:nodejs /src/web/public ./public

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD wget -qO- http://127.0.0.1:3000/ >/dev/null 2>&1 || exit 1

CMD ["npm", "run", "start"]
