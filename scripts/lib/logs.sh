#!/usr/bin/env bash
# campus_pro 日志管理共用库。
#
# 由 scripts/logs.sh 与 scripts/lib/service.sh 加载，不建议直接执行。
# 提供日志大小检查、轮转历史文件识别、复制截断/改名轮转等公共能力。
#
# 共用配置环境变量（均可选；调用 logs_load_config 前需先确定 LOG_DIR）：
#   CAMPUS_LOG_DIR             日志目录，默认 APP_LOG_OUTDIR 或 <项目根>/logs
#   CAMPUS_LOG_MAX_MB          轮转阈值（MB），默认 10；活动日志超限即轮转
#   CAMPUS_LOG_RETENTION_DAYS  轮转历史保留天数，默认 30
#   CAMPUS_LOG_ARCHIVE_DAYS    归档打包的天数门槛，默认 7
#   CAMPUS_LOG_ARCHIVE_DIR     归档输出目录，默认 $LOG_DIR/archive

# 轮转历史文件名识别（兼容两种历史格式）：
#   新格式 <名称>.<YYYYmmdd-HHMMSS>.log
#   旧格式 <名称>.<YYYY-MM-DD_HH-MM-SS>[_<pid>].log
# 命中时 BASH_REMATCH[1]=日志名称前缀，BASH_REMATCH[2]=时间戳部分。
readonly CAMPUS_ROTATED_LOG_RE='^([A-Za-z0-9][A-Za-z0-9._-]*)\.([0-9]{8}-[0-9]{6}|[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}-[0-9]{2}(_[0-9]+)?)\.log$'

# 校验并加载日志配置；调用方须已设置 LOG_DIR（或环境中有 APP_LOG_OUTDIR）。
# 配置非法时返回 8（与 service.sh 的 EXIT_CONFIG 一致）。
logs_load_config() {
    local key value
    for key in CAMPUS_LOG_MAX_MB CAMPUS_LOG_RETENTION_DAYS CAMPUS_LOG_ARCHIVE_DAYS; do
        value="${!key-}"
        if [[ -n "$value" && ! "$value" =~ ^[1-9][0-9]*$ ]]; then
            echo "日志配置 $key 必须是正整数: $value" >&2
            return 8
        fi
    done
    LOG_MAX_MB="${CAMPUS_LOG_MAX_MB:-10}"
    LOG_RETENTION_DAYS="${CAMPUS_LOG_RETENTION_DAYS:-30}"
    LOG_ARCHIVE_DAYS="${CAMPUS_LOG_ARCHIVE_DAYS:-7}"
    LOG_MAX_SIZE=$((LOG_MAX_MB * 1024 * 1024))
    ARCHIVE_DIR="${CAMPUS_LOG_ARCHIVE_DIR:-$LOG_DIR/archive}"
}

logs_file_size() {
    stat -c%s "$1" 2>/dev/null || printf '0'
}

# 人类可读大小（保留 1 位小数）
logs_human_size() {
    local size="$1"
    if ((size >= 1048576)); then
        awk -v s="$size" 'BEGIN { printf "%.1fMB", s / 1048576 }'
    elif ((size >= 1024)); then
        awk -v s="$size" 'BEGIN { printf "%.1fKB", s / 1024 }'
    else
        printf '%sB' "$size"
    fi
}

# 判断文件是否为轮转历史文件（非活动日志）
logs_is_rotated() {
    [[ "$(basename "$1")" =~ $CAMPUS_ROTATED_LOG_RE ]]
}

# 列出活动日志文件（不含轮转历史），每行一个路径，按文件名排序
logs_active_files() {
    local file
    for file in "$LOG_DIR"/*.log; do
        [[ -f "$file" ]] || continue
        logs_is_rotated "$file" && continue
        printf '%s\n' "$file"
    done | sort
}

# 列出轮转历史文件，每行 "<mtime>\t<路径>"，按修改时间从旧到新
logs_rotated_files_with_mtime() {
    local file mtime
    for file in "$LOG_DIR"/*.log; do
        [[ -f "$file" ]] || continue
        logs_is_rotated "$file" || continue
        mtime="$(stat -c%Y "$file" 2>/dev/null)" || continue
        printf '%s\t%s\n' "$mtime" "$file"
    done | sort -n
}

# 列出早于 $1 天的轮转历史文件（find -mtime +N 语义），每行一个路径
logs_rotated_older_than() {
    local days="$1" file
    while IFS= read -r file; do
        logs_is_rotated "$file" && printf '%s\n' "$file"
    done < <(find "$LOG_DIR" -maxdepth 1 -type f -name '*.log' -mtime +"$days" 2>/dev/null)
}

# 从日志文件路径生成轮转备份文件名（不含目录）：<名称>.<YYYYmmdd-HHMMSS>.log
logs_rotate_name() {
    local name
    name="$(basename "$1" .log)"
    printf '%s.%s.log' "$name" "$(date '+%Y%m%d-%H%M%S')"
}

# 复制截断轮转：对持有追加写 fd 的进程安全（进程继续写原文件）。
# 代价是复制与截断之间新写入的少量尾部内容会丢失，轮转场景可接受。
logs_copy_truncate() {
    local file="$1" backup="$2"
    cp -p -- "$file" "$backup.tmp" \
        && mv -f -- "$backup.tmp" "$backup" \
        && : > "$file"
}

# 改名轮转：仅当没有进程持有该文件写 fd 时使用，无数据丢失
logs_rename_rotate() {
    mv -f -- "$1" "$2"
}