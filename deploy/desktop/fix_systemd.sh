#!/usr/bin/env bash
# 台式机 systemd 修复脚本：把 htw 三件套从 school_pro 切换到 campus_pro
# 用途：school_pro 的 .venv 已被改名（crash loop），需要把 systemd unit 指回 campus_pro
# 运行方式：在台式机 fc 用户下执行，首次需要 sudo 密码
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; NC='\033[0m'
log() { echo -e "${GREEN}[OK]${NC} $*"; }
fail() { echo -e "${RED}[FAIL]${NC} $*" >&2; exit 1; }

CAMPUS=/opt/campus_pro
REDIS_PORT=6381
WEBSITE_PORT=5004
USER_NAME=fc

echo "=========================="
echo " campus_pro systemd 修复"
echo "=========================="
echo

# ── 0) 权限检查 ──
if ! sudo -n true 2>/dev/null; then
  echo "首次 sudo 需要密码（操作会写入 /etc/systemd/system/）"
fi

# ── 1) 停旧服务 ──
echo "--- Step 1: 停 htw 三件套 ---"
sudo systemctl stop htw-website.service htw-worker.service htw-redis.service 2>/dev/null || true
# 杀掉残留
for pid in $(ps aux | awk '/\/opt\/school_pro/ && !/awk/ && !/sudo/ && !/bash/' | awk '{print $2}'); do
  kill -9 $pid 2>/dev/null || true
done
for pid in $(ps aux | awk '/\/opt\/campus_pro.*uvicorn/ && !/awk/ && !/sudo/' | awk '{print $2}'); do
  kill -9 $pid 2>/dev/null || true
done
for pid in $(ps aux | grep '[r]edis-server' | awk '{print $2}'); do
  kill -9 $pid 2>/dev/null || true
done
sleep 2
log "旧服务已停止"

# ── 2) 写 htw-redis.service ──
echo
echo "--- Step 2: htw-redis.service (port $REDIS_PORT) ---"
sudo tee /etc/systemd/system/htw-redis.service > /dev/null << REDIS_EOF
[Unit]
Description=HTW Redis (campus_pro, loopback $REDIS_PORT)
After=network-online.target

[Service]
Type=simple
User=$USER_NAME
Group=$USER_NAME
ExecStart=/usr/bin/redis-server --port $REDIS_PORT --bind 127.0.0.1 --save "" --appendonly no --maxmemory 256mb --maxmemory-policy noeviction
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
REDIS_EOF
log "htw-redis.service 已写入"

# ── 3) 写 htw-website.service ──
echo
echo "--- Step 3: htw-website.service (port $WEBSITE_PORT) ---"
sudo tee /etc/systemd/system/htw-website.service > /dev/null << WEB_EOF
[Unit]
Description=HTW Website (campus_pro uvicorn 10.66.0.4:$WEBSITE_PORT)
After=network-online.target wg-quick@wg0.service htw-redis.service
Requires=htw-redis.service

[Service]
Type=simple
User=$USER_NAME
Group=$USER_NAME
WorkingDirectory=$CAMPUS/website
EnvironmentFile=$CAMPUS/campus.env
ExecStart=$CAMPUS/website/.venv/bin/python -m uvicorn app.main:app --host 10.66.0.4 --port $WEBSITE_PORT --workers 2 --proxy-headers --forwarded-allow-ips 10.66.0.1
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
WEB_EOF
log "htw-website.service 已写入"

# ── 4) 写 htw-worker.service ──
echo
echo "--- Step 4: htw-worker.service (campus_pro) ---"
sudo tee /etc/systemd/system/htw-worker.service > /dev/null << WORKER_EOF
[Unit]
Description=HTW Worker (campus_pro)
After=network-online.target htw-redis.service
Requires=htw-redis.service

[Service]
Type=simple
User=$USER_NAME
Group=$USER_NAME
WorkingDirectory=$CAMPUS
EnvironmentFile=$CAMPUS/campus.env
ExecStart=$CAMPUS/website/.venv/bin/python -m tasks.interfaces.worker
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
WORKER_EOF
log "htw-worker.service 已写入"

# ── 5) daemon-reload ──
echo
echo "--- Step 5: daemon-reload ---"
sudo systemctl daemon-reload
log "daemon-reload 完成"

# ── 6) enable + restart ──
echo
echo "--- Step 6: enable + restart ---"
sudo systemctl enable htw-redis.service htw-worker.service htw-website.service
log "三个 unit 已 enable（开机自启）"
sudo systemctl restart htw-redis.service
sleep 1
sudo systemctl restart htw-worker.service htw-website.service
log "三个 unit 已 restart"

# ── 7) 验证 ──
echo
echo "--- Step 7: 验证 ---"
sleep 3

# 端口
echo
echo "端口监听:"
ss -tlnp 2>/dev/null | grep -E ":($WEBSITE_PORT|$REDIS_PORT)" || echo "  没找到？"

# 进程
echo
echo "systemd 状态:"
systemctl is-active htw-redis.service htw-worker.service htw-website.service 2>/dev/null | while read s; do
  echo "  $s"
done

# HTTP
echo
echo "HTTP 健康检查:"
for i in $(seq 1 5); do
  code=$(curl -s -m 3 -o /dev/null -w "%{http_code}" http://10.66.0.4:$WEBSITE_PORT/ || echo 000)
  echo "  attempt $i → $code"
  [ "$code" != "000" ] && break
  sleep 1
done
[ "$code" != "000" ] && log "HTTP 可达 ✓" || fail "HTTP 不通"

# DB
echo
echo "DB 完整性:"
$CAMPUS/website/.venv/bin/python3 -c "
import sqlite3
c = sqlite3.connect('$CAMPUS/runtime/dywork.db').cursor()
print(f'  students={c.execute(\"SELECT COUNT(*) FROM students\").fetchone()[0]}')
print(f'  major_categories={c.execute(\"SELECT COUNT(*) FROM major_categories\").fetchone()[0]}')
print(f'  timetable_slots={c.execute(\"SELECT COUNT(*) FROM timetable_slots\").fetchone()[0]}')
" 2>/dev/null || fail "DB 检查失败"

# school_pro 彻底退场
echo
echo "school_pro 进程清理:"
ps aux | grep -E "school_pro" | grep -v grep && echo "⚠ 还有 school_pro 进程" || log "无 school_pro 进程 ✓"

echo
echo "=========================="
echo " 全部完成 ✓ 已开机自启"
echo "=========================="
