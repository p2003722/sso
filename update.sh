#!/bin/bash
set -e

# 获取脚本所在目录，确保在项目根目录运行
SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" &> /dev/null && pwd )"
cd "$SCRIPT_DIR"

# 定义颜色输出
RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
NC='\033[0m' # 无颜色

echo -e "${BLUE}=== 开始更新 SSO 模块 ===${NC}"

# 1. 拉取最新代码
echo -e "${BLUE}1. 拉取最新代码...${NC}"
git fetch origin
# 远程检出的分支可能没有配置 upstream（历史上 master 无 upstream 会让 git pull 直接失败），
# 因此显式快进到 origin/main，避免部署脚本静默失效。
git merge --ff-only origin/main
git log --oneline -1

# 2. 编译并重启后端
echo -e "${BLUE}2. 编译后端服务...${NC}"
cd server
# 先备份旧二进制用于回滚，再执行编译覆盖
BACKUP_DIR="${SSO_BACKUP_DIR:-$SCRIPT_DIR/.backups}"
mkdir -p "$BACKUP_DIR"
if [ -f server_bin ]; then
    cp -a server_bin "$BACKUP_DIR/server_bin.bak_$(date +%Y%m%d_%H%M%S)" 2>/dev/null || true
fi
go build -o server_bin.new ./cmd/server
mv -f server_bin.new server_bin
echo -e "${GREEN}后端编译成功！${NC}"

echo -e "${BLUE}重启后端 Systemd 服务 (sso-backend)...${NC}"
if [ "$EUID" -ne 0 ]; then
    # 如果不是 root，尝试用 sudo
    sudo systemctl restart sso-backend
else
    systemctl restart sso-backend
fi
echo -e "${GREEN}后端服务已重启。${NC}"

# 3. 编译并重启前端
echo -e "${BLUE}3. 编译前端服务...${NC}"
cd ../web
# 安装依赖以防有新增依赖包
echo -e "${BLUE}安装前端依赖...${NC}"
npm ci
echo -e "${BLUE}构建前端静态文件...${NC}"
npm run build
echo -e "${GREEN}前端构建成功！${NC}"

echo -e "${BLUE}重启前端 PM2 服务 (sso-frontend)...${NC}"
# 尝试重启，如果失败则尝试 reload，如果都失败则提示
pm2 restart sso-frontend || pm2 reload sso-frontend || echo -e "${RED}PM2 服务重启失败，请检查 sso-frontend 是否已创建。${NC}"
echo -e "${GREEN}前端服务已重启。${NC}"

echo -e "${BLUE}4. 健康校验...${NC}"
HEALTH_URL="${SSO_HEALTH_URL:-http://127.0.0.1:8080/health}"
if curl -fsS -m 10 "$HEALTH_URL" > /dev/null; then
    echo -e "${GREEN}后端健康检查通过：$HEALTH_URL${NC}"
else
    echo -e "${RED}后端健康检查失败！可执行回滚：${NC}"
    echo -e "${RED}  LATEST=\$(ls -t $BACKUP_DIR/server_bin.bak_* | head -1); cp -a \$LATEST $SCRIPT_DIR/server/server_bin && sudo systemctl restart sso-backend${NC}"
    exit 1
fi

echo -e "${GREEN}=== SSO 服务一键更新完成！ ===${NC}"
