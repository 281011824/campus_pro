#!/usr/bin/env bash
# campus_pro 专用 Redis 独立控制脚本。
#
# 用法:
#   ./scripts/redis.sh {start|stop|restart|force-kill|status|health}
#
# 示例:
#   ./scripts/redis.sh start
#   ./scripts/redis.sh health
#   CAMPUS_RUN_MODE=direct ./scripts/redis.sh restart
#
# 可覆盖参数:
#   CAMPUS_REDIS_HOST       绑定地址，默认 127.0.0.1（禁止无认证暴露到公网）
#   CAMPUS_REDIS_PORT       端口，默认 6381，不复用系统 6379 或历史实例 6380
#   CAMPUS_REDIS_MAXMEMORY  最大内存，默认 256mb
#   CAMPUS_REDIS_SERVER     redis-server 路径，默认 /usr/bin/redis-server
#   CAMPUS_REDIS_CLI        redis-cli 路径，默认从 PATH 查找
#
# 数据策略与现网一致: 禁用 RDB/AOF，maxmemory-policy=noeviction。
# 直管模式 PID: $CAMPUS_PID_DIR/redis.pid
# 直管模式日志: $CAMPUS_LOG_DIR/redis.log
# systemd 日志: journalctl -u campus-redis.service

set -uo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SERVICE_NAME="redis"
SERVICE_DESC="campus_pro 专用 Redis（仅回环地址）"
SERVICE_SYSTEMD_UNIT="campus-redis.service"
# shellcheck source=lib/service.sh
source "$SCRIPT_DIR/lib/service.sh"

service_configure() {
    REDIS_HOST="${CAMPUS_REDIS_HOST:-127.0.0.1}"
    REDIS_PORT="${CAMPUS_REDIS_PORT:-6381}"
    REDIS_MAXMEMORY="${CAMPUS_REDIS_MAXMEMORY:-256mb}"
    REDIS_SERVER="${CAMPUS_REDIS_SERVER:-/usr/bin/redis-server}"
    REDIS_CLI="${CAMPUS_REDIS_CLI:-$(command -v redis-cli 2>/dev/null || true)}"

    SERVICE_WORKDIR="$PROJECT_ROOT"
    SERVICE_COMMAND=(
        "$REDIS_SERVER"
        --port "$REDIS_PORT"
        --bind "$REDIS_HOST"
        --save ""
        --appendonly no
        --maxmemory "$REDIS_MAXMEMORY"
        --maxmemory-policy noeviction
        --daemonize no
    )
}

service_process_matches() {
    local pid="$1"
    local args="$2"
    [[ "$args" == *redis-server* ]] || return 1
    # redis-server 启动后会把进程标题改写为 "redis-server 127.0.0.1:6381"。
    [[ "$args" == *":$REDIS_PORT"* || "$args" == *"--port $REDIS_PORT"* ]]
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
    reply="$(timeout "${HEALTH_TIMEOUT}s" "$REDIS_CLI" -h "$REDIS_HOST" -p "$REDIS_PORT" \
        --no-auth-warning PING 2>/dev/null)" || return 1
    [[ "$reply" == "PONG" ]]
}

service_endpoint_check() {
    service_health_check
}

service_health_detail() {
    printf 'Redis %s:%s PING' "$REDIS_HOST" "$REDIS_PORT"
}

service_usage_extra() {
    cat <<'EOF'
Redis 专用环境变量:
  CAMPUS_REDIS_HOST / CAMPUS_REDIS_PORT / CAMPUS_REDIS_MAXMEMORY
  CAMPUS_REDIS_SERVER / CAMPUS_REDIS_CLI
默认实例: 127.0.0.1:6381；仅供 campus_pro 使用，不操作系统其他 Redis。
EOF
}

campus_service_main "$@"
