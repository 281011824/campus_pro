#!/usr/bin/env bash
# campus_pro 日志管理脚本（占用查看 / 轮转 / 清理 / 归档打包）。
#
# 用法:
#   ./scripts/logs.sh {status|rotate|clean|archive} [选项]
#
# 动作:
#   status              显示日志文件清单、大小与目录总占用
#   rotate              将超过阈值（默认 10MB）的活动日志复制截断轮转为新历史文件
#   clean [--days N]    删除早于 N 天的轮转历史日志（默认 CAMPUS_LOG_RETENTION_DAYS=30）
#   clean --keep N      每类日志仅保留最近 N 个历史文件，删除其余（与 --days 互斥）
#   archive [--days N]  将早于 N 天（默认 CAMPUS_LOG_ARCHIVE_DAYS=7）的轮转历史日志
#                       打包为 archive/ 下的 tar.gz 并删除原文件
#   archive --all       打包全部轮转历史日志
#
# 自动轮转:
#   apps.sh start 与单服务脚本 start/restart 时会自动检查阈值并轮转；
#   建议 crontab 每日定时执行，例如:
#   10 4 * * * /opt/campus_pro/scripts/logs.sh rotate >>/dev/null \
#             && /opt/campus_pro/scripts/logs.sh clean \
#             && /opt/campus_pro/scripts/logs.sh archive
#
# 可覆盖参数:
#   CAMPUS_LOG_DIR             日志目录，默认 APP_LOG_OUTDIR 或 <项目根>/logs
#   CAMPUS_LOG_MAX_MB          轮转阈值（MB），默认 10
#   CAMPUS_LOG_RETENTION_DAYS  历史日志保留天数，默认 30
#   CAMPUS_LOG_ARCHIVE_DAYS    归档打包天数门槛，默认 7
#   CAMPUS_LOG_ARCHIVE_DIR     归档输出目录，默认 <日志目录>/archive
#
# 退出码: 0=成功 2=用法错误 7=依赖缺失 8=配置或环境错误。
# 活动日志（access.log 等）永不会被 clean/archive 删除，只会被 rotate 截断。

set -uo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/logs.sh
source "$SCRIPT_DIR/lib/logs.sh"

EXIT_OK=0
EXIT_USAGE=2
EXIT_DEPENDENCY=7
EXIT_CONFIG=8

PROJECT_ROOT="${CAMPUS_PROJECT_ROOT:-$(cd -- "$SCRIPT_DIR/.." && pwd)}"
ENV_FILE="${CAMPUS_ENV_FILE:-$PROJECT_ROOT/campus.env}"
PID_DIR="${CAMPUS_PID_DIR:-$PROJECT_ROOT/runtime/pids}"

usage() {
    cat <<EOF
campus_pro 日志管理脚本

用法:
  $0 {status|rotate|clean|archive} [选项]

动作:
  status              显示日志文件清单、大小与目录总占用
  rotate              将超过阈值（默认 ${LOG_MAX_MB}MB）的活动日志轮转为新历史文件
  clean [--days N]    删除早于 N 天的轮转历史日志（默认 ${LOG_RETENTION_DAYS} 天）
  clean --keep N      每类日志仅保留最近 N 个历史文件（与 --days 互斥）
  archive [--days N]  将早于 N 天（默认 ${LOG_ARCHIVE_DAYS} 天）的历史日志打包并删除原文件
  archive --all       打包全部轮转历史日志

日志目录: $LOG_DIR
归档目录: $ARCHIVE_DIR
退出码: 0=成功 2=用法错误 7=依赖缺失 8=配置或环境错误。
EOF
}

# ---------------------------------------------------------------- 环境与配置

if [[ -f "$ENV_FILE" ]]; then
    set -a
    # shellcheck disable=SC1090
    source "$ENV_FILE"
    env_rc=$?
    set +a
    if ((env_rc != 0)); then
        echo "环境文件加载失败: $ENV_FILE" >&2
        exit "$EXIT_CONFIG"
    fi
elif [[ "$ENV_FILE" != "$PROJECT_ROOT/campus.env" ]]; then
    echo "指定环境文件不存在: $ENV_FILE" >&2
    exit "$EXIT_CONFIG"
fi

LOG_DIR="${CAMPUS_LOG_DIR:-${APP_LOG_OUTDIR:-$PROJECT_ROOT/logs}}"
logs_load_config || exit "$EXIT_CONFIG"

# ---------------------------------------------------------------- 参数解析

ACTION="${1:-}"
if (($# > 0)); then
    shift
fi
DAYS=""
KEEP=""
ALL=0

while (($# > 0)); do
    case "$1" in
        --days)
            DAYS="${2-}"
            [[ "$DAYS" =~ ^[1-9][0-9]*$ ]] || { echo "--days 需要正整数参数" >&2; exit "$EXIT_USAGE"; }
            shift 2
            ;;
        --keep)
            KEEP="${2-}"
            [[ "$KEEP" =~ ^[0-9]+$ ]] || { echo "--keep 需要非负整数参数" >&2; exit "$EXIT_USAGE"; }
            shift 2
            ;;
        --all)
            ALL=1
            shift
            ;;
        *)
            echo "未知选项: $1" >&2
            usage >&2
            exit "$EXIT_USAGE"
            ;;
    esac
done

if [[ -n "$DAYS" && -n "$KEEP" ]]; then
    echo "--days 与 --keep 不能同时使用" >&2
    exit "$EXIT_USAGE"
fi

# ---------------------------------------------------------------- 动作实现

cmd_status() {
    local file size name total=0 count=0
    echo "日志目录: $LOG_DIR"
    echo "轮转阈值: ${LOG_MAX_MB}MB · 历史保留: ${LOG_RETENTION_DAYS} 天 · 归档门槛: ${LOG_ARCHIVE_DAYS} 天"

    printf '\n-- 活动日志 --\n'
    while IFS= read -r file; do
        size="$(logs_file_size "$file")"
        total=$((total + size))
        count=$((count + 1))
        printf '  %-44s %10s\n' "$(basename "$file")" "$(logs_human_size "$size")"
    done < <(logs_active_files)
    ((count == 0)) && echo "  （无）"

    printf '\n-- 轮转历史 --\n'
    local mtime hist_count=0
    while IFS=$'\t' read -r mtime file; do
        size="$(logs_file_size "$file")"
        total=$((total + size))
        hist_count=$((hist_count + 1))
        printf '  %-44s %10s  %s\n' "$(basename "$file")" \
            "$(logs_human_size "$size")" "$(date -d "@$mtime" '+%F %T' 2>/dev/null)"
    done < <(logs_rotated_files_with_mtime)
    ((hist_count == 0)) && echo "  （无）"

    local archive_size=0
    if [[ -d "$ARCHIVE_DIR" ]]; then
        while IFS= read -r file; do
            archive_size=$((archive_size + $(logs_file_size "$file")))
        done < <(find "$ARCHIVE_DIR" -maxdepth 1 -type f -name '*.tar.gz' 2>/dev/null)
        printf '\n-- 归档目录 --\n  %s（%s，%s 个包）\n' \
            "$ARCHIVE_DIR" "$(logs_human_size "$archive_size")" \
            "$(find "$ARCHIVE_DIR" -maxdepth 1 -type f -name '*.tar.gz' 2>/dev/null | wc -l)"
    fi

    printf '\n日志文件合计: %s\n' "$(logs_human_size "$((total + archive_size))")"
}

cmd_rotate() {
    local file size backup rotated=0
    while IFS= read -r file; do
        size="$(logs_file_size "$file")"
        ((size <= LOG_MAX_SIZE)) && continue
        backup="$LOG_DIR/$(logs_rotate_name "$file")"
        if ! logs_copy_truncate "$file" "$backup"; then
            echo "轮转失败: $file" >&2
            return "$EXIT_CONFIG"
        fi
        echo "已轮转: $(basename "$file") ($(logs_human_size "$size")) -> $(basename "$backup")"
        rotated=$((rotated + 1))
    done < <(logs_active_files)
    echo "轮转完成: $rotated 个日志超过阈值 ${LOG_MAX_MB}MB"
}

cmd_clean() {
    local removed=0 file prefix entries i mtime
    if [[ -n "$KEEP" ]]; then
        # 按日志名称前缀分组，每组仅保留最近 KEEP 个历史文件
        declare -A groups=()
        while IFS=$'\t' read -r mtime file; do
            [[ "$(basename "$file")" =~ $CAMPUS_ROTATED_LOG_RE ]] || continue
            prefix="${BASH_REMATCH[1]}"
            groups["$prefix"]+="$mtime|$file"$'\n'
        done < <(logs_rotated_files_with_mtime)

        for prefix in "${!groups[@]}"; do
            mapfile -t entries < <(printf '%s' "${groups[$prefix]}" | sort -t'|' -k1,1rn)
            for ((i = KEEP; i < ${#entries[@]}; i++)); do
                file="${entries[i]#*|}"
                if rm -f -- "$file"; then
                    echo "已删除: $(basename "$file")"
                    removed=$((removed + 1))
                fi
            done
        done
    else
        while IFS= read -r file; do
            if rm -f -- "$file"; then
                echo "已删除: $(basename "$file")"
                removed=$((removed + 1))
            fi
        done < <(logs_rotated_older_than "${DAYS:-$LOG_RETENTION_DAYS}")
    fi
    echo "清理完成: 删除 $removed 个轮转历史文件"
}

cmd_archive() {
    command -v tar >/dev/null 2>&1 || { echo "缺少依赖命令: tar" >&2; return "$EXIT_DEPENDENCY"; }

    local files=()
    if ((ALL == 1)); then
        mapfile -t files < <(logs_rotated_files_with_mtime | cut -f2-)
    else
        mapfile -t files < <(logs_rotated_older_than "${DAYS:-$LOG_ARCHIVE_DAYS}")
    fi
    if ((${#files[@]} == 0)); then
        echo "没有符合归档条件的轮转历史日志"
        return "$EXIT_OK"
    fi

    if ! mkdir -p "$ARCHIVE_DIR"; then
        echo "无法创建归档目录: $ARCHIVE_DIR" >&2
        return "$EXIT_CONFIG"
    fi
    local archive="$ARCHIVE_DIR/campus_logs_$(date '+%Y%m%d-%H%M%S').tar.gz"
    local rel=() f
    for f in "${files[@]}"; do
        rel+=("${f#"$LOG_DIR"/}")
    done
    if ! tar -czf "$archive.tmp" -C "$LOG_DIR" -- "${rel[@]}"; then
        rm -f -- "$archive.tmp"
        echo "日志打包失败" >&2
        return "$EXIT_CONFIG"
    fi
    # 校验压缩包完整后才删除原文件，避免打包失败导致日志丢失
    if ! tar -tzf "$archive.tmp" >/dev/null 2>&1; then
        rm -f -- "$archive.tmp"
        echo "归档校验失败，已放弃打包" >&2
        return "$EXIT_CONFIG"
    fi
    mv -f -- "$archive.tmp" "$archive"
    for f in "${files[@]}"; do
        rm -f -- "$f"
    done
    echo "已归档 ${#files[@]} 个历史日志 -> $archive"
}

# ---------------------------------------------------------------- 主流程

case "$ACTION" in
    help|-h|--help)
        usage
        exit "$EXIT_OK"
        ;;
    status|rotate|clean|archive)
        ;;
    *)
        usage >&2
        exit "$EXIT_USAGE"
        ;;
esac

if ! mkdir -p "$LOG_DIR" "$PID_DIR" 2>/dev/null; then
    echo "无法创建日志/PID 目录: $LOG_DIR, $PID_DIR" >&2
    exit "$EXIT_CONFIG"
fi

# 与启停脚本共用锁目录，防止日志操作与服务控制并发冲突
if command -v flock >/dev/null 2>&1; then
    exec 9>"$PID_DIR/logs.lock"
    if ! flock -w 10 9; then
        echo "另一个日志操作正在执行，请稍后重试" >&2
        exit "$EXIT_CONFIG"
    fi
else
    echo "警告: 缺少 flock，跳过并发保护" >&2
fi

case "$ACTION" in
    status) cmd_status ;;
    rotate) cmd_rotate ;;
    clean) cmd_clean ;;
    archive) cmd_archive ;;
esac