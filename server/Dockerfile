# ---------- Build stage ----------
FROM golang:1.26-alpine AS builder

WORKDIR /src/server
COPY server/go.mod server/go.sum ./
# GOPROXY 可通过 build-arg 覆盖（国内网络建议 --build-arg GOPROXY=https://goproxy.cn,direct）
ARG GOPROXY=https://proxy.golang.org,direct
ENV GOPROXY=${GOPROXY}
RUN go mod download
COPY server/ ./
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/sso-server ./cmd/server/

# ---------- Runtime stage ----------
FROM alpine:3.20

RUN apk add --no-cache ca-certificates tzdata && adduser -D -u 10001 sso

WORKDIR /app
COPY --from=builder /out/sso-server /app/sso-server

# data 目录挂载卷：SQLite 库、JWT 密钥、上传文件、ip2region 库
RUN mkdir -p /app/data/uploads /app/data/ip2region && chown -R sso:sso /app
VOLUME ["/app/data"]

USER sso
EXPOSE 8080

ENV TZ=Asia/Shanghai \
    APP_ENV=production \
    SERVER_PORT=8080 \
    DATABASE_PATH=/app/data/sso.db \
    RSA_PRIVATE_KEY_PATH=/app/data/jwt_rsa.pem

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8080/health || exit 1

ENTRYPOINT ["/app/sso-server"]
