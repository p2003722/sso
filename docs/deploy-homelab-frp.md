# SSO (用户中心) 完整部署方案 (PVE LXC + frp + 公网 Nginx)

本方案基于 **本地 PVE LXC 容器运行服务** + **frp 穿透至公网高位端口** + **公网 VPS 运行 Nginx 统一反代与 SSL 卸载** 的分层架构。

---

## 架构拓扑示意

```mermaid
graph TD
    User([用户浏览器]) -->|HTTPS:443| VPS_Nginx[公网 VPS: Nginx]
    VPS_Nginx -->|本地反代:8443| frps[公网 VPS: frps]
    frps <===>|加密穿透通道| frpc[本地 LXC: frpc]
    frpc -->|HTTP:3000| NextJS[Next.js 前端]
    frpc -->|HTTP:8080| GoBackend[Go 后端服务]
```

---

## 准备工作
1. **公网服务器 (VPS)**：已安装 Linux (Ubuntu/Debian 推荐)，具备公网 IP。
2. **域名**：例如 `example.com`，已配置解析指向公网 VPS IP。
3. **本地环境**：家庭 PVE 平台，已开启 OpenClash（自动出海透明代理）。

---

## 第一部分：公网 VPS 配置 (外网网关)

### 1. 配置 frp 服务端 (frps)
在公网 VPS 上安装并配置 `frps`：
下载并解压 frp（推荐最新版），编辑配置文件 `/etc/frp/frps.toml`：

```toml
# /etc/frp/frps.toml
bind_port = 7000          # frpc 建立通道的端口
auth.token = "YOUR_SECURE_TOKEN_HERE"  # 替换为复杂的自定义密钥
```

使用 systemd 管理 frps：
```ini
# /etc/systemd/system/frps.service
[Unit]
Description=Frp Server Service
After=network.target

[Service]
Type=simple
User=root
ExecStart=/usr/local/bin/frps -c /etc/frp/frps.toml
Restart=on-failure

[Install]
WantedBy=multi-user.target
```
启动并自启：
```bash
systemctl daemon-reload
systemctl enable frps --now
```

### 2. 配置公网 Nginx 与 SSL 证书

#### 2.1 安装 Nginx 与 Certbot
```bash
sudo apt update
sudo apt install nginx certbot python3-certbot-nginx -y
```

#### 2.2 申请 SSL 泛域名证书（使用 DNS-01 验证）
或者只针对 `sso.example.com` 申请单域名证书（直接使用 Nginx 验证最快）：
```bash
sudo certbot certonly --nginx -d sso.example.com
```

#### 2.3 配置 Nginx 站点配置
编辑 `/etc/nginx/sites-available/sso.conf`，将公网 `443` 流量反代至 frp 穿透上来的本地端口：

```nginx
# /etc/nginx/sites-available/sso.conf
server {
    listen 80;
    server_name sso.example.com;
    return 301 https://$host$request_uri; # 强制跳转 HTTPS
}

server {
    listen 443 ssl;
    server_name sso.example.com;

    # SSL 证书配置
    ssl_certificate /etc/letsencrypt/live/sso.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/sso.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;

    # 内部监控指标默认拒绝公网访问（如需外部 Prometheus 抓取，请配置 METRICS_TOKEN 后再放行）
    location = /metrics {
        deny all;
    }

    # 1. 前端静态网页与接口反代
    location / {
        proxy_pass http://127.0.0.1:8443; # frp 映射回来的本地前端端口
        
        # 传递客户端真实 IP 与协议（非常关键，用于 IP 地理位置解析）
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        
        # 支持 WebSockets
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }

    # 2. OIDC 元数据与公钥接口反代 (直通后端)
    location /.well-known/ {
        proxy_pass http://127.0.0.1:8444; # frp 映射回来的本地后端端口
        
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # 3. 后端 API 接口反代
    location /api/ {
        client_max_body_size 512m; # 支持头像、Logo 及 ip2region 数据库上传
        proxy_pass http://127.0.0.1:8444; # frp 映射回来的本地后端端口
        
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        
        # 延长超时时间（应对微信/社交绑定长链接接口）
        proxy_read_timeout 60s;
        proxy_send_timeout 60s;
    }
}
```

启用配置并重启 Nginx：
```bash
sudo ln -s /etc/nginx/sites-available/sso.conf /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl restart nginx
```

---

## 第二部分：本地 PVE LXC 容器配置 (服务宿主)

### 1. 新建 LXC 容器
* **配置推荐**：Ubuntu 22.04 LTS，1核 CPU，512MB - 1GB 内存，8GB 硬盘。
* **网关配置**：网关必须填写您**运行 OpenClash 的路由器局域网 IP**，以保证容器 network 能自动使用科学代理。

### 2. 安装基础运行依赖环境
进入 LXC 容器后，安装 Node.js、pm2（管理前端）、Git、Go（若需要本地编译）：
```bash
# 1. 安装 Node.js
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs git

# 2. 全局安装 pm2 (用于后台管理 Next.js 前端)
sudo npm install pm2 -g
```

### 3. 获取代码并构建

#### 3.1 克隆代码
```bash
git clone https://github.com/your-org/sso.git /app/sso
```

#### 3.2 编译后端
```bash
cd /app/sso/server
# 编译出二进制执行文件 server_bin
go build -o server_bin cmd/server/main.go
```

#### 3.3 编译前端
```bash
cd /app/sso/web
# 创建本地环境变量配置文件
echo "NEXT_PUBLIC_API_URL=https://sso.example.com" > .env.production
npm install
npm run build
```

---

## 第三部分：本地运行与进程管理

### 1. 使用 systemd 管理后端服务

创建配置文件 `/app/sso/server/.env`，配置后端服务变量：
```env
PORT=8080
DB_PATH=/app/sso/server/data/sso.db
JWT_SECRET=YOUR_JWT_SECRET_RANDOM_STRING
SESSION_SECRET=YOUR_SESSION_SECRET_RANDOM_STRING
FRONTEND_URL=https://sso.example.com

# 安全加固配置（v2.0 新增）
ENCRYPTION_KEY=YOUR_STRONG_ENCRYPTION_KEY    # 敏感数据加密密钥（必填）
ADMIN_DEFAULT_PASSWORD=YOUR_ADMIN_PASSWORD    # 不设则自动生成（查看启动日志）
APP_ENV=production                            # 生产环境设为 production
ADDITIONAL_CORS_ORIGINS=https://app1.example.com,https://app2.example.com  # 子应用域名

# 社交绑定 App 凭证（在国外接口直接通过本地网关出海）
# GOOGLE_CLIENT_ID=xxx
# GOOGLE_CLIENT_SECRET=xxx
# FACEBOOK_CLIENT_ID=xxx
# ...
```
创建本地数据库目录：
```bash
mkdir -p /app/sso/server/data
```

创建后端 Systemd 服务：
```ini
# /etc/systemd/system/sso-backend.service
[Unit]
Description=SSO Go Backend Service
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=/app/sso/server
ExecStart=/app/sso/server/server_bin
Restart=on-failure
Environment=PORT=8080

[Install]
WantedBy=multi-user.target
```
启动后端服务：
```bash
systemctl daemon-reload
systemctl enable sso-backend --now
```

### 2. 使用 PM2 管理前端服务
进入前端目录并使用 pm2 运行生产服务器：
```bash
cd /app/sso/web
pm2 start npm --name "sso-frontend" -- start -- -p 3000
pm2 save
pm2 startup
```

---

## 第四部分：配置本地穿透 (frpc)

在本地 LXC 容器内安装并配置 `frpc`：
编辑配置文件 `/etc/frp/frpc.toml`：

```toml
# /etc/frp/frpc.toml
server_addr = "您的公网VPS_IP"
server_port = 7000
auth.token = "YOUR_SECURE_TOKEN_HERE"  # 必须与 frps.toml 对应

[[proxies]]
name = "sso-frontend-tunnel"
type = "tcp"
local_ip = "127.0.0.1"
local_port = 3000
remote_port = 8443          # 对应公网 Nginx 中反代的 8443 端口

[[proxies]]
name = "sso-backend-tunnel"
type = "tcp"
local_ip = "127.0.0.1"
local_port = 8080
remote_port = 8444          # 对应公网 Nginx 中反代的 8444 端口
```

使用 systemd 管理 frpc：
```ini
# /etc/systemd/system/frpc.service
[Unit]
Description=Frp Client Service
After=network.target

[Service]
Type=simple
User=root
ExecStart=/usr/local/bin/frpc -c /etc/frp/frpc.toml
Restart=on-failure

[Install]
WantedBy=multi-user.target
```
启动并自启：
```bash
systemctl daemon-reload
systemctl enable frpc --now
```

---

## 第五部分：本地局域网 DNS 优化 (可选但强力推荐)

若您家里的其他设备/容器（例如 `192.168.1.100`）需要连接 SSO，请在 **AdGuard Home / OpenWrt 路由器** 的 **DNS 劫持/重写** 中添加配置：

```
sso.example.com  ===>  指向您本地 Nginx 或 SSO 容器的局域网 IP
```

* **原理**：这样，当内网设备请求 `sso.example.com` 时，流量会直接走**千兆局域网内网**直连，无需经过公网穿透服务器，极大缩短延迟（从 80ms 缩短至 <1ms），且在外网断网时依然可以完美登录。
