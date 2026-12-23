#!/bin/bash
# 云端定时同步入口：由 systemd timer（campus-db-sync.timer）每日触发。
# 失败不重试、不阻断服务；全过程写入 logs/db_sync.log，便于事后核查。
set -uo pipefail

ROOT=${ROOT:-/opt/campus_pro}
LOG=$ROOT/logs/db_sync.log
mkdir -p "$ROOT/logs"

{
  echo "== $(date '+%F %T') 定时同步开始 =="
  SYNC_LOCAL=1 ROOT="$ROOT" "$ROOT/tools/db_sync.sh"
  rc=$?
  if [ $rc -eq 0 ]; then
    echo "== $(date '+%F %T') 定时同步成功 =="
  else
    echo "== $(date '+%F %T') 定时同步失败 rc=$rc（主库未受影响，主云保留上次镜像）=="
  fi
  exit $rc
} >> "$LOG" 2>&1
