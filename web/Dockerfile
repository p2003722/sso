# ---------- Build stage ----------
FROM node:22-alpine AS builder

WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
# rewrites 目标为运行时 SSO_BACKEND_ORIGIN，构建期仅占位；
# 前端已改为运行时从服务端拉取小时级门户临时票据（X-Web-Ticket），不再需要构建期注入主 SSO_SIGN_KEY，
# 因此本镜像为全网通用预构建镜像，拉取后仅需设置 SSO_BACKEND_ORIGIN 即可运行。
ARG NEXT_PUBLIC_API_URL=""
ARG NEXT_PUBLIC_LOGO_URL=""
ARG NEXT_PUBLIC_FAVICON_URL=""
ARG NEXT_PUBLIC_SITE_TITLE=""
ARG NEXT_PUBLIC_SITE_DESCRIPTION=""
ARG NEXT_PUBLIC_BRAND_NAME=""
ARG NEXT_PUBLIC_SITE_SUBTITLE=""
ARG NEXT_PUBLIC_COPYRIGHT=""
ENV SSO_BACKEND_ORIGIN=http://server:8080 \
    NEXT_TELEMETRY_DISABLED=1 \
    NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL} \
    NEXT_PUBLIC_LOGO_URL=${NEXT_PUBLIC_LOGO_URL} \
    NEXT_PUBLIC_FAVICON_URL=${NEXT_PUBLIC_FAVICON_URL} \
    NEXT_PUBLIC_SITE_TITLE=${NEXT_PUBLIC_SITE_TITLE} \
    NEXT_PUBLIC_SITE_DESCRIPTION=${NEXT_PUBLIC_SITE_DESCRIPTION} \
    NEXT_PUBLIC_BRAND_NAME=${NEXT_PUBLIC_BRAND_NAME} \
    NEXT_PUBLIC_SITE_SUBTITLE=${NEXT_PUBLIC_SITE_SUBTITLE} \
    NEXT_PUBLIC_COPYRIGHT=${NEXT_PUBLIC_COPYRIGHT}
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
