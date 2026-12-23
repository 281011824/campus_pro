#!/usr/bin/env bash
# campus_pro Worker（Redis 队列消费与可选定时任务）独立控制脚本。
#
# 用法:
#   ./scripts/worker.sh {start|stop|restart|force-kill|status|health}
#
# 示例:
#   ./scripts/worker.sh start
#   ./scripts/worker.sh health
#   CAMPUS_RUN_MODE=direct ./scripts/worker.sh restart
#
# 可覆盖参数:
#   CAMPUS_WORKER_REDIS_URL   Worker 使用的 Redis URL；缺省读取环境文件中的
#                             HEAD_TEACHER_WORKBENCH_REDIS_URL，最后回退 6381/0
#   CAMPUS_PYTHON             Python 解释器，默认 website/.venv/bin/python
#
# 健康口径: Worker 主进程存活 + 对应 Redis 实例 PING 成功。
# 注意: 保持单 Worker 实例，避免 SQLite 写入及队列顺序竞争。
# 直管模式 PID: $CAMPUS_PID_DIR/worker.pid
# 直管模式日志: $CAMPUS_LOG_DIR/worker.log
# systemd 日志: journalctl -u campus-worker.service

set -uo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SERVICE_NAME="worker"
SERVICE_DESC="Redis 队列消费与后台任务 Worker"
SERVICE_SYSTEMD_UNIT="campus-worker.service"
# shellcheck source=lib/service.sh
source "$SCRIPT_DIR/lib/service.sh"

service_configure() {
    PYTHON_BIN="${CAMPUS_PYTHON:-$PROJECT_ROOT/website/.venv/bin/python}"
    WORKER_REDIS_URL="${CAMPUS_WORKER_REDIS_URL:-${HEAD_TEACHER_WORKBENCH_REDIS_URL:-redis://127.0.0.1:6381/0}}"
    REDIS_CLI="${CAMPUS_REDIS_CLI:-$(command -v redis-cli 2>/dev/null || true)}"
    export HEAD_TEACHER_WORKBENCH_REDIS_URL="$WORKER_REDIS_URL"

    SERVICE_WORKDIR="$PROJECT_ROOT"
    SERVICE_COMMAND=("$PYTHON_BIN" -m tasks.interfaces.worker)
}

service_process_matches() {
    local pid="$1"
    local args="$2"
    [[ "$args" == *"$PYTHON_BIN -m tasks.interfaces.worker"* ]] || return 1
    [[ -r "/proc/$pid/environ" ]] || return 1

    # 同项目的测试/备用 Worker 命令行相同，必须再核对 Redis 与 DB 环境，防止误纳管。
    local entry redis_ok=1 db_ok=1
    while IFS= read -r -d '' entry; do
        case "$entry" in
            HEAD_TEACHER_WORKBENCH_REDIS_URL=*)
                [[ "${entry#*=}" == "$WORKER_REDIS_URL" ]] && redis_ok=0
                ;;
            DB_PATH=*)
                [[ "${entry#*=}" == "$DB_PATH" ]] && db_ok=0
                ;;
        esac
    done < "/proc/$pid/environ"
    ((redis_ok == 0 && db_ok == 0))
}

service_check_requirements() {
    if [[ -z "$REDIS_CLI" ]] || ! command -v "$REDIS_CLI" >/dev/null 2>&1; then
        echo "[$SERVICE_NAME] 缺少健康检查依赖: redis-cli" >&2
        return 1
    fi
    if ! command -v timeout >/dev/null 2>&1; then
        echo "[$SERVICE_NAME] 缺少健康检查依赖: timeout" >&2
        return 1
    fi
}

service_health_check() {
    [[ -n "$REDIS_CLI" ]] || return 1
    local reply
    reply="$(timeout "${HEALTH_TIMEOUT}s" "$REDIS_CLI" -u "$WORKER_REDIS_URL" \
        --no-auth-warning PING 2>/dev/null)" || return 1
    [[ "$reply" == "PONG" ]]
}

service_health_detail() {
    printf 'Worker 进程 + Redis PING（队列: %s）' \
        "${HEAD_TEACHER_WORKBENCH_REQUEST_QUEUE:-head_teacher_workbench:requests}"
}

service_usage_extra() {
    cat <<'EOF'
Worker 专用环境变量:
  CAMPUS_WORKER_REDIS_URL / CAMPUS_PYTHON / CAMPUS_REDIS_CLI
默认 Redis: redis://127.0.0.1:6381/0；业务配置统一从 campus.env 加载。
EOF
}

campus_service_main "$@"
