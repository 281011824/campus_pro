#!/usr/bin/env bash
# nginx zz-campus.conf 部署脚本（云端执行，需要 sudo）
# 作用：upstream 从方案 A（云端优先）切换到 方案 B（台式机权威主库优先）
# 用法：sudo bash deploy/nginx/deploy_zz_campus.sh
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; NC='\033[0m'
log()  { echo -e "${GREEN}[OK]${NC} $*"; }
fail() { echo -e "${RED}[FAIL]${NC} $*" >&2; exit 1; }

PROJECT_CONF="$(dirname "$0")/zz-campus.conf"
SYSTEM_CONF="/etc/nginx/conf.d/zz-campus.conf"
TS=$(date +%Y%m%d_%H%M%S)

[ -f "$PROJECT_CONF" ] || fail "找不到 $PROJECT_CONF"
[ -f "$SYSTEM_CONF" ]   || fail "找不到 $SYSTEM_CONF（nginx 未安装？）"

echo "======================"
echo " zz-campus.conf 部署"
echo "======================"
echo

echo "=== Step 1: 备份生产配置 ==="
cp -a "$SYSTEM_CONF" "${SYSTEM_CONF}.bak.${TS}"
cp -a "$SYSTEM_CONF" "/root/zz-campus.conf.bak.${TS}"
log "备份完成：${SYSTEM_CONF}.bak.${TS}"

echo
echo "=== Step 2: 部署新配置 ==="
cp -a "$PROJECT_CONF" "$SYSTEM_CONF"
log "已替换"

echo
echo "=== Step 3: 预览 upstream ==="
grep -A 4 'upstream campus_web' "$SYSTEM_CONF"

echo
echo "=== Step 4: nginx -t 语法检查 ==="
nginx -t 2>&1 | tail -3 || fail "语法检查失败"
log "语法 OK"

echo
echo "=== Step 5: nginx reload ==="
nginx -s reload 2>&1 || fail "reload 失败"
log "reload OK"

echo
echo "=== Step 6: 验证公网入口 ==="
GATE_TOKEN="a4c9386fadcf4bbcc64378ef2ce42e63dfb5beb78f2b17ca"
curl -s -c /tmp/gw_test.txt "http://127.0.0.1:19003/__gate?token=$GATE_TOKEN" -o /dev/null -w "  __gate → HTTP %{http_code}\n"
curl -s -b /tmp/gw_test.txt http://127.0.0.1:19003/api/v1/login -o /dev/null -w "  login  → HTTP %{http_code}\n"
curl -s -b /tmp/gw_test.txt http://127.0.0.1:19003/ -o /dev/null -w "  root   → HTTP %{http_code}（应为 302 跳登录）\n"
rm -f /tmp/gw_test.txt

echo
echo "======================"
echo " 部署完成 ✓"
echo "======================"
echo
echo "如需回滚："
echo "  sudo cp ${SYSTEM_CONF}.bak.${TS} $SYSTEM_CONF && nginx -s reload"
