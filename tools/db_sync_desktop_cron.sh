#!/bin/bash
# 台式机定时同步入口（fc 用户，无 root）：由 crontab 每日调用。
# 安装：crontab -e 追加
#   30 3 * * * /opt/campus_pro/tools/db_sync_desktop_cron.sh
# 说明：台式机可直连主云，本机热备后推送主云；日志写 logs/db_sync.log。
set -uo pipefail

ROOT=${ROOT:-/opt/campus_pro}
LOG=$ROOT/logs/db_sync.log
mkdir -p "$ROOT/logs"

{
  echo "== $(date '+%F %T') 台式机定时同步开始 =="
  ON_DESKTOP=1 ROOT="$ROOT" "$ROOT/tools/db_sync.sh"
  rc=$?
  if [ $rc -eq 0 ]; then
    echo "== $(date '+%F %T') 台式机定时同步成功 =="
  else
    echo "== $(date '+%F %T') 台式机定时同步失败 rc=$rc（主库未受影响，主云保留上次镜像）=="
  fi
  exit $rc
} >> "$LOG" 2>&1
