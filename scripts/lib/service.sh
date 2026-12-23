#!/usr/bin/env bash
# campus_pro 单服务控制共用库。
#
# 由 scripts/{website,worker,redis}.sh 加载，不建议直接执行。
# 服务模式：
#   auto    已安装对应 systemd 单元时使用 systemd，否则使用 PID 文件直管（默认）
#   systemd 强制使用 systemd，适用于标准服务器部署
#   direct  强制使用 setsid + PID 文件，适用于无 root/systemd 的部署环境
#
# 统一退出码：
#   0 成功/健康；2 用法错误；3 服务未运行；4 进程异常或健康检查失败；
#   5 启动失败；6 停止失败；7 运行依赖缺失；8 配置或环境错误。
#
# 共用环境变量（均为可选）：
#   CAMPUS_PROJECT_ROOT       项目根目录，默认按脚本位置自动识别
#   CAMPUS_ENV_FILE           业务环境文件，默认 $PROJECT_ROOT/campus.env
#   CAMPUS_RUN_MODE           auto | systemd | direct，默认 auto
#   CAMPUS_PID_DIR            PID/锁目录，默认 $PROJECT_ROOT/runtime/pids
#   CAMPUS_LOG_DIR            直管模式日志目录，默认 APP_LOG_OUTDIR 或 $PROJECT_ROOT/logs
#   CAMPUS_START_RETRIES      启动尝试次数，默认 3
#   CAMPUS_START_TIMEOUT      单次启动健康等待秒数，默认 30
#   CAMPUS_STOP_TIMEOUT       优雅停止等待秒数，默认 20
#   CAMPUS_HEALTH_TIMEOUT     单次健康检查超时秒数，默认 5
#   CAMPUS_RETRY_DELAY        启动重试间隔秒数，默认 2
#   CAMPUS_LOG_MAX_MB         日志轮转阈值（MB），默认 10；start/restart 前自动轮转

EXIT_OK=0
EXIT_USAGE=2
EXIT_NOT_RUNNING=3
EXIT_UNHEALTHY=4
EXIT_START_FAILED=5
EXIT_STOP_FAILED=6
EXIT_DEPENDENCY=7
EXIT_CONFIG=8

: "${SERVICE_NAME:?SERVICE_NAME must be set before loading service.sh}"
: "${SERVICE_DESC:?SERVICE_DESC must be set before loading service.sh}"

SCRIPTS_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_ROOT="${CAMPUS_PROJECT_ROOT:-$(cd -- "$SCRIPTS_DIR/.." && pwd)}"
# shellcheck source=logs.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/logs.sh"
ENV_FILE="${CAMPUS_ENV_FILE:-$PROJECT_ROOT/campus.env}"
RUN_MODE="${CAMPUS_RUN_MODE:-auto}"
START_RETRIES="${CAMPUS_START_RETRIES:-3}"
START_TIMEOUT="${CAMPUS_START_TIMEOUT:-30}"
STOP_TIMEOUT="${CAMPUS_STOP_TIMEOUT:-20}"
HEALTH_TIMEOUT="${CAMPUS_HEALTH_TIMEOUT:-5}"
RETRY_DELAY="${CAMPUS_RETRY_DELAY:-2}"
LOCK_TIMEOUT="${CAMPUS_LOCK_TIMEOUT:-10}"
PID_DIR="${CAMPUS_PID_DIR:-$PROJECT_ROOT/runtime/pids}"
LOG_DIR=""
PID_FILE="$PID_DIR/$SERVICE_NAME.pid"
LOCK_FILE="$PID_DIR/$SERVICE_NAME.lock"
LOG_FILE=""
MODE=""
MANAGED_PID=""
PID_SOURCE=""

service_usage() {
    cat <<EOF
campus_pro $SERVICE_NAME 服务控制脚本

用法:
  $0 {start|stop|restart|force-kill|status|health}

命令:
  start       启动服务；失败时按配置自动重试，已健康运行则幂等返回
  stop        发送优雅停止信号；已停止则幂等返回
  restart     先优雅停止，再启动并等待健康检查通过
  force-kill  强制终止服务及其子进程；systemd 模式下同时停止单元防止自动拉起
  status      显示运行模式、PID、日志位置和健康状态
  health      仅执行运行状态与健康检查

运行模式: auto | systemd | direct（当前配置: $RUN_MODE）
配置文件: $ENV_FILE
日志: $LOG_FILE（超过 CAMPUS_LOG_MAX_MB，默认 10MB 时启动前自动轮转）
退出码: 0=成功 2=用法错误 3=未运行 4=不健康 5=启动失败 6=停止失败 7=依赖缺失 8=配置错误
EOF
    if declare -F service_usage_extra >/dev/null 2>&1; then
        service_usage_extra
    fi
}

service_load_environment() {
    if [[ -f "$ENV_FILE" ]]; then
        set -a
        # shellcheck disable=SC1090
        source "$ENV_FILE"
        local rc=$?
        set +a
        if ((rc != 0)); then
            echo "[$SERVICE_NAME] 环境文件加载失败: $ENV_FILE" >&2
            return "$EXIT_CONFIG"
        fi
    elif [[ "$ENV_FILE" != "$PROJECT_ROOT/campus.env" ]]; then
        echo "[$SERVICE_NAME] 指定环境文件不存在: $ENV_FILE" >&2
        return "$EXIT_CONFIG"
    fi

    # 无环境文件时也固定使用项目根目录下的运行库，避免误建 tasks/runtime/dywork.db。
    export DB_PATH="${DB_PATH:-$PROJECT_ROOT/runtime/dywork.db}"
    LOG_DIR="${CAMPUS_LOG_DIR:-${APP_LOG_OUTDIR:-$PROJECT_ROOT/logs}}"
    LOG_FILE="$LOG_DIR/$SERVICE_NAME.log"
    # 加载日志管理配置（轮转阈值、保留天数、归档目录等）
    logs_load_config || return "$EXIT_CONFIG"
}

service_initialize() {
    service_load_environment || return $?

    local number
    for number in "$START_RETRIES" "$START_TIMEOUT" "$STOP_TIMEOUT" "$HEALTH_TIMEOUT"; do
        if [[ ! "$number" =~ ^[1-9][0-9]*$ ]]; then
            echo "[$SERVICE_NAME] 重试次数和超时时间必须是正整数" >&2
            return "$EXIT_CONFIG"
        fi
    done
    if [[ ! "$RETRY_DELAY" =~ ^[0-9]+$ ]] || [[ ! "$LOCK_TIMEOUT" =~ ^[0-9]+$ ]]; then
        echo "[$SERVICE_NAME] 重试/锁等待间隔必须是非负整数" >&2
        return "$EXIT_CONFIG"
    fi

    service_configure

    case "$RUN_MODE" in
        auto)
            if [[ -n "$SERVICE_SYSTEMD_UNIT" ]] && command -v systemctl >/dev/null 2>&1 \
                && [[ -d /run/systemd/system ]] \
                && [[ "$(systemctl show "$SERVICE_SYSTEMD_UNIT" --property=LoadState --value 2>/dev/null)" == "loaded" ]]; then
                MODE="systemd"
            else
                MODE="direct"
            fi
            ;;
        systemd)
            if [[ -z "$SERVICE_SYSTEMD_UNIT" ]] || ! command -v systemctl >/dev/null 2>&1; then
                echo "[$SERVICE_NAME] 当前环境不支持 systemd" >&2
                return "$EXIT_CONFIG"
            fi
            if [[ "$(systemctl show "$SERVICE_SYSTEMD_UNIT" --property=LoadState --value 2>/dev/null)" != "loaded" ]]; then
                echo "[$SERVICE_NAME] systemd 单元未安装: $SERVICE_SYSTEMD_UNIT" >&2
                return "$EXIT_CONFIG"
            fi
            MODE="systemd"
            ;;
        direct)
            MODE="direct"
            ;;
        *)
            echo "[$SERVICE_NAME] CAMPUS_RUN_MODE 非法: $RUN_MODE" >&2
            return "$EXIT_USAGE"
            ;;
    esac

    if ! mkdir -p "$PID_DIR" "$LOG_DIR"; then
        echo "[$SERVICE_NAME] 无法创建 PID/日志目录: $PID_DIR, $LOG_DIR" >&2
        return "$EXIT_CONFIG"
    fi
}

service_lock() {
    command -v flock >/dev/null 2>&1 || {
        echo "[$SERVICE_NAME] 缺少依赖命令: flock" >&2
        return "$EXIT_DEPENDENCY"
    }
    exec 9>"$LOCK_FILE" || return "$EXIT_CONFIG"
    if ! flock -w "$LOCK_TIMEOUT" 9; then
        echo "[$SERVICE_NAME] 另一个控制操作正在执行，请稍后重试" >&2
        case "${1:-start}" in
            stop|force-kill) return "$EXIT_STOP_FAILED" ;;
            *) return "$EXIT_START_FAILED" ;;
        esac
    fi
}

process_alive() {
    local pid="$1"
    local stat
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
    kill -0 "$pid" 2>/dev/null || return 1
    stat="$(ps -p "$pid" -o stat= 2>/dev/null)" || return 1
    [[ "$stat" != Z* ]]
}

process_args() {
    ps -p "$1" -o args= 2>/dev/null
}

read_managed_pid() {
    MANAGED_PID=""
    PID_SOURCE=""
    [[ -f "$PID_FILE" ]] || return 1

    local pid=""
    IFS= read -r pid < "$PID_FILE" || true
    if process_alive "$pid" && service_process_matches "$pid" "$(process_args "$pid")"; then
        MANAGED_PID="$pid"
        PID_SOURCE="pidfile"
        return 0
    fi
    return 1
}

find_matching_pids() {
    local pid args
    while read -r pid args; do
        [[ "$pid" =~ ^[1-9][0-9]*$ ]] || continue
        process_alive "$pid" || continue
        if service_process_matches "$pid" "$args"; then
            printf '%s\n' "$pid"
        fi
    done < <(ps -eo pid=,args=)
}

# 定位进程。第二个参数为 1 时，将唯一匹配的历史进程纳入 PID 文件管理。
locate_direct_pid() {
    local adopt="${1:-0}"
    if read_managed_pid; then
        return 0
    fi

    local pids=()
    mapfile -t pids < <(find_matching_pids)
    if ((${#pids[@]} == 1)); then
        MANAGED_PID="${pids[0]}"
        PID_SOURCE="discovered"
        if [[ "$adopt" == "1" ]]; then
            write_pid "$MANAGED_PID" || return "$EXIT_CONFIG"
            PID_SOURCE="pidfile"
        fi
        return 0
    elif ((${#pids[@]} > 1)); then
        echo "[$SERVICE_NAME] 检测到多个匹配进程 (${pids[*]})，拒绝自动选择" >&2
        return "$EXIT_UNHEALTHY"
    fi
    return 1
}

write_pid() {
    local tmp="$PID_FILE.tmp.$$"
    printf '%s\n' "$1" > "$tmp" && mv -f "$tmp" "$PID_FILE"
}

terminate_process() {
    local pid="$1"
    local signal="$2"
    local pgid=""
    process_alive "$pid" || return 0

    # 直管进程由 setsid 创建独立进程组；仅当 PGID=PID 时才整组发信号。
    pgid="$(ps -p "$pid" -o pgid= 2>/dev/null | tr -d '[:space:]')"
    if [[ "$pgid" == "$pid" ]]; then
        kill -s "$signal" -- "-$pid" 2>/dev/null || true
    else
        kill -s "$signal" "$pid" 2>/dev/null || true
    fi
}

wait_process_exit() {
    local pid="$1"
    local timeout="$2"
    local elapsed
    for ((elapsed=0; elapsed<timeout; elapsed++)); do
        process_alive "$pid" || return 0
        sleep 1
    done
    ! process_alive "$pid"
}

service_health_action() {
    local rc=0
    if [[ "$MODE" == "systemd" ]]; then
        systemctl is-active --quiet "$SERVICE_SYSTEMD_UNIT" || rc=$?
    else
        locate_direct_pid 0 || rc=$?
    fi
    if ((rc != 0)); then
        echo "[$SERVICE_NAME] 未运行或进程身份异常" >&2
        if ((rc == EXIT_UNHEALTHY)); then
            return "$EXIT_UNHEALTHY"
        fi
        return "$EXIT_NOT_RUNNING"
    fi
    if service_health_check; then
        echo "[$SERVICE_NAME] 健康: $(service_health_detail)"
        return "$EXIT_OK"
    fi
    echo "[$SERVICE_NAME] 健康检查失败: $(service_health_detail)" >&2
    return "$EXIT_UNHEALTHY"
}

direct_status() {
    echo "服务: $SERVICE_NAME ($SERVICE_DESC)"
    echo "模式: direct"
    echo "PID 文件: $PID_FILE"
    echo "日志: $LOG_FILE"

    locate_direct_pid 0
    local rc=$?
    if ((rc == 0)); then
        echo "状态: 运行中 (PID=$MANAGED_PID, 来源=$PID_SOURCE)"
        if service_health_check; then
            echo "健康: 正常 ($(service_health_detail))"
            return "$EXIT_OK"
        fi
        echo "健康: 异常 ($(service_health_detail))"
        return "$EXIT_UNHEALTHY"
    elif ((rc == EXIT_UNHEALTHY)); then
        echo "状态: 异常"
        return "$EXIT_UNHEALTHY"
    fi

    if [[ -f "$PID_FILE" ]]; then
        echo "状态: 已停止（存在失效 PID 文件，下次 start/stop 将清理）"
    else
        echo "状态: 已停止"
    fi
    return "$EXIT_NOT_RUNNING"
}

systemd_status() {
    local state main_pid
    state="$(systemctl is-active "$SERVICE_SYSTEMD_UNIT" 2>&1)"
    main_pid="$(systemctl show "$SERVICE_SYSTEMD_UNIT" --property=MainPID --value 2>/dev/null)"
    echo "服务: $SERVICE_NAME ($SERVICE_DESC)"
    echo "模式: systemd ($SERVICE_SYSTEMD_UNIT)"
    echo "状态: $state (PID=${main_pid:-0})"
    echo "日志: journalctl -u $SERVICE_SYSTEMD_UNIT"
    if [[ "$state" == "active" ]]; then
        if service_health_check; then
            echo "健康: 正常 ($(service_health_detail))"
            return "$EXIT_OK"
        fi
        echo "健康: 异常 ($(service_health_detail))"
        return "$EXIT_UNHEALTHY"
    fi
    return "$EXIT_NOT_RUNNING"
}

service_status() {
    if [[ "$MODE" == "systemd" ]]; then
        systemd_status
    else
        direct_status
    fi
}

check_start_requirements() {
    if declare -F service_check_requirements >/dev/null 2>&1; then
        service_check_requirements || return "$EXIT_DEPENDENCY"
    fi
    if [[ "$MODE" == "direct" ]]; then
        local cmd
        for cmd in setsid nohup ps; do
            command -v "$cmd" >/dev/null 2>&1 || {
                echo "[$SERVICE_NAME] 缺少依赖命令: $cmd" >&2
                return "$EXIT_DEPENDENCY"
            }
        done
        if [[ ! -d "$SERVICE_WORKDIR" ]]; then
            echo "[$SERVICE_NAME] 工作目录不存在: $SERVICE_WORKDIR" >&2
            return "$EXIT_DEPENDENCY"
        fi
        if [[ "${SERVICE_COMMAND[0]}" == */* ]]; then
            [[ -x "${SERVICE_COMMAND[0]}" ]] || {
                echo "[$SERVICE_NAME] 程序不存在或不可执行: ${SERVICE_COMMAND[0]}" >&2
                return "$EXIT_DEPENDENCY"
            }
        elif ! command -v "${SERVICE_COMMAND[0]}" >/dev/null 2>&1; then
            echo "[$SERVICE_NAME] 程序不存在: ${SERVICE_COMMAND[0]}" >&2
            return "$EXIT_DEPENDENCY"
        fi
    fi
}

direct_start_once() {
    locate_direct_pid 1
    local locate_rc=$?
    if ((locate_rc == 0)); then
        if service_health_check; then
            echo "[$SERVICE_NAME] 已在运行且健康 (PID=$MANAGED_PID)"
            return "$EXIT_OK"
        fi
        echo "[$SERVICE_NAME] 进程已运行但不健康 (PID=$MANAGED_PID)，请使用 restart" >&2
        return "$EXIT_UNHEALTHY"
    elif ((locate_rc == EXIT_UNHEALTHY || locate_rc == EXIT_CONFIG)); then
        return "$locate_rc"
    fi
    rm -f "$PID_FILE"

    # 有独立端点的服务可防止未纳管实例占用端口；Worker 仅依赖 Redis，无自身端点。
    if declare -F service_endpoint_check >/dev/null 2>&1 && service_endpoint_check; then
        echo "[$SERVICE_NAME] 健康端点已有服务响应，但无法确认 PID 归属，拒绝重复启动" >&2
        return "$EXIT_START_FAILED"
    fi

    printf '\n===== %s start %s =====\n' "$(date '+%F %T')" "$SERVICE_NAME" >> "$LOG_FILE"
    (
        cd "$SERVICE_WORKDIR" || exit "$EXIT_CONFIG"
        # 锁 fd 不能传入后台服务，否则控制脚本退出后锁仍被永久持有。
        exec 9>&-
        exec nohup setsid "${SERVICE_COMMAND[@]}"
    ) >> "$LOG_FILE" 2>&1 < /dev/null &
    local pid=$!
    MANAGED_PID="$pid"
    PID_SOURCE="pidfile"
    if ! write_pid "$pid"; then
        terminate_process "$pid" KILL
        wait_process_exit "$pid" 5 || true
        echo "[$SERVICE_NAME] PID 文件写入失败，已清理本次启动进程" >&2
        return "$EXIT_CONFIG"
    fi

    local elapsed
    for ((elapsed=0; elapsed<START_TIMEOUT; elapsed++)); do
        if ! process_alive "$pid" || ! service_process_matches "$pid" "$(process_args "$pid")"; then
            break
        fi
        if service_health_check; then
            return "$EXIT_OK"
        fi
        sleep 1
    done

    terminate_process "$pid" KILL
    wait_process_exit "$pid" 5 || true
    rm -f "$PID_FILE"
    return "$EXIT_START_FAILED"
}

direct_start() {
    check_start_requirements || return $?
    local attempt rc
    for ((attempt=1; attempt<=START_RETRIES; attempt++)); do
        echo "[$SERVICE_NAME] 启动尝试 $attempt/$START_RETRIES"
        direct_start_once
        rc=$?
        if ((rc == EXIT_OK)); then
            echo "[$SERVICE_NAME] 启动成功 (PID=$MANAGED_PID)"
            echo "[$SERVICE_NAME] 日志: $LOG_FILE"
            echo "[$SERVICE_NAME] 健康: $(service_health_detail)"
            return "$EXIT_OK"
        elif ((rc == EXIT_UNHEALTHY || rc == EXIT_CONFIG)); then
            return "$rc"
        fi
        if ((attempt < START_RETRIES)); then
            echo "[$SERVICE_NAME] 本次启动失败，${RETRY_DELAY}s 后重试" >&2
            sleep "$RETRY_DELAY"
        fi
    done
    echo "[$SERVICE_NAME] 启动失败；请查看日志: tail -n 50 $LOG_FILE" >&2
    return "$EXIT_START_FAILED"
}

systemd_wait_healthy() {
    local elapsed
    for ((elapsed=0; elapsed<START_TIMEOUT; elapsed++)); do
        if systemctl is-active --quiet "$SERVICE_SYSTEMD_UNIT" && service_health_check; then
            return 0
        fi
        sleep 1
    done
    return 1
}

systemd_start() {
    check_start_requirements || return $?
    if systemctl is-active --quiet "$SERVICE_SYSTEMD_UNIT" && service_health_check; then
        echo "[$SERVICE_NAME] 已在运行且健康"
        return "$EXIT_OK"
    fi

    local attempt operation
    for ((attempt=1; attempt<=START_RETRIES; attempt++)); do
        operation="start"
        if systemctl is-active --quiet "$SERVICE_SYSTEMD_UNIT" || ((attempt > 1)); then
            operation="restart"
        fi
        echo "[$SERVICE_NAME] 启动尝试 $attempt/$START_RETRIES (systemctl $operation)"
        systemctl "$operation" "$SERVICE_SYSTEMD_UNIT"
        if systemd_wait_healthy; then
            local pid
            pid="$(systemctl show "$SERVICE_SYSTEMD_UNIT" --property=MainPID --value 2>/dev/null)"
            echo "[$SERVICE_NAME] 启动成功 (PID=${pid:-unknown})"
            echo "[$SERVICE_NAME] 健康: $(service_health_detail)"
            return "$EXIT_OK"
        fi
        if ((attempt < START_RETRIES)); then
            echo "[$SERVICE_NAME] 健康检查未通过，${RETRY_DELAY}s 后重试" >&2
            sleep "$RETRY_DELAY"
        fi
    done
    echo "[$SERVICE_NAME] 启动失败；诊断: systemctl status $SERVICE_SYSTEMD_UNIT --no-pager" >&2
    return "$EXIT_START_FAILED"
}

# 启动前检查自身日志是否超过阈值（默认 10MB），超限则自动轮转出新日志文件。
# 返回非 0 表示轮转失败；调用方须显式提示，不得静默吞掉。
service_autorotate_log() {
    [[ -f "$LOG_FILE" ]] || return 0
    local size backup
    size="$(logs_file_size "$LOG_FILE")"
    ((size <= LOG_MAX_SIZE)) && return 0
    backup="$LOG_DIR/$(logs_rotate_name "$LOG_FILE")"
    if [[ "$MODE" == "direct" ]] && locate_direct_pid 0; then
        # 服务进程仍持有追加写 fd：改名会让进程继续写旧文件、新日志永远为空，
        # 因此必须复制截断。
        logs_copy_truncate "$LOG_FILE" "$backup" || return 1
    else
        logs_rename_rotate "$LOG_FILE" "$backup" || return 1
    fi
    echo "[$SERVICE_NAME] 日志超过 ${LOG_MAX_MB}MB，已自动轮转: $(basename "$backup")"
}

service_start() {
    if ! service_autorotate_log; then
        echo "[$SERVICE_NAME] 日志自动轮转失败（阈值 ${LOG_MAX_MB}MB），继续启动；请手动检查: $LOG_FILE" >&2
    fi
    if [[ "$MODE" == "systemd" ]]; then
        systemd_start
    else
        direct_start
    fi
}

direct_stop() {
    locate_direct_pid 1
    local rc=$?
    if ((rc != 0)); then
        if ((rc == EXIT_UNHEALTHY || rc == EXIT_CONFIG)); then
            return "$EXIT_STOP_FAILED"
        fi
        rm -f "$PID_FILE"
        echo "[$SERVICE_NAME] 未运行"
        return "$EXIT_OK"
    fi

    local pid="$MANAGED_PID"
    echo "[$SERVICE_NAME] 优雅停止 (PID=$pid，最长等待 ${STOP_TIMEOUT}s)"
    terminate_process "$pid" TERM
    if wait_process_exit "$pid" "$STOP_TIMEOUT"; then
        rm -f "$PID_FILE"
        echo "[$SERVICE_NAME] 已停止"
        return "$EXIT_OK"
    fi
    echo "[$SERVICE_NAME] 优雅停止超时；可执行: $0 force-kill" >&2
    return "$EXIT_STOP_FAILED"
}

direct_force_kill() {
    locate_direct_pid 1
    local rc=$?
    if ((rc != 0)); then
        if ((rc == EXIT_UNHEALTHY || rc == EXIT_CONFIG)); then
            return "$EXIT_STOP_FAILED"
        fi
        rm -f "$PID_FILE"
        echo "[$SERVICE_NAME] 未运行"
        return "$EXIT_OK"
    fi

    local pid="$MANAGED_PID"
    echo "[$SERVICE_NAME] 强制终止 (PID=$pid)"
    terminate_process "$pid" KILL
    if wait_process_exit "$pid" 5; then
        rm -f "$PID_FILE"
        echo "[$SERVICE_NAME] 已强制终止"
        return "$EXIT_OK"
    fi
    echo "[$SERVICE_NAME] 强制终止失败 (PID=$pid)" >&2
    return "$EXIT_STOP_FAILED"
}

systemd_stop() {
    if ! systemctl is-active --quiet "$SERVICE_SYSTEMD_UNIT"; then
        echo "[$SERVICE_NAME] 未运行"
        return "$EXIT_OK"
    fi
    echo "[$SERVICE_NAME] 停止 systemd 单元: $SERVICE_SYSTEMD_UNIT"
    systemctl stop "$SERVICE_SYSTEMD_UNIT" || return "$EXIT_STOP_FAILED"
    local elapsed
    for ((elapsed=0; elapsed<STOP_TIMEOUT; elapsed++)); do
        systemctl is-active --quiet "$SERVICE_SYSTEMD_UNIT" || {
            echo "[$SERVICE_NAME] 已停止"
            return "$EXIT_OK"
        }
        sleep 1
    done
    echo "[$SERVICE_NAME] 停止超时: $SERVICE_SYSTEMD_UNIT" >&2
    return "$EXIT_STOP_FAILED"
}

systemd_force_kill() {
    if ! systemctl is-active --quiet "$SERVICE_SYSTEMD_UNIT"; then
        echo "[$SERVICE_NAME] 未运行"
        return "$EXIT_OK"
    fi
    echo "[$SERVICE_NAME] 强制终止并停止 systemd 单元: $SERVICE_SYSTEMD_UNIT"
    systemctl kill --kill-whom=all --signal=SIGKILL "$SERVICE_SYSTEMD_UNIT" 2>/dev/null || true
    # 立即 stop，防止 Restart=always 将强制终止的进程重新拉起。
    systemctl stop "$SERVICE_SYSTEMD_UNIT" || return "$EXIT_STOP_FAILED"
    if systemctl is-active --quiet "$SERVICE_SYSTEMD_UNIT"; then
        echo "[$SERVICE_NAME] 强制终止后单元仍在运行" >&2
        return "$EXIT_STOP_FAILED"
    fi
    echo "[$SERVICE_NAME] 已强制终止"
}

service_stop() {
    if [[ "$MODE" == "systemd" ]]; then
        systemd_stop
    else
        direct_stop
    fi
}

service_force_kill() {
    if [[ "$MODE" == "systemd" ]]; then
        systemd_force_kill
    else
        direct_force_kill
    fi
}

service_restart() {
    service_stop || return $?
    service_start
}

campus_service_main() {
    local action="${1:-}"
    case "$action" in
        help|-h|--help)
            service_usage
            return "$EXIT_OK"
            ;;
        start|stop|restart|force-kill|status|health)
            ;;
        *)
            service_usage >&2
            return "$EXIT_USAGE"
            ;;
    esac

    service_initialize || return $?
    case "$action" in
        start|stop|restart|force-kill)
            service_lock "$action" || return $?
            ;;
    esac

    case "$action" in
        start) service_start ;;
        stop) service_stop ;;
        restart) service_restart ;;
        force-kill) service_force_kill ;;
        status) service_status ;;
        health) service_health_action ;;
    esac
}
