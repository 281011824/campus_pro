#!/usr/bin/env bash
# campus_pro Website（FastAPI/Uvicorn）独立控制脚本。
#
# 用法:
#   ./scripts/website.sh {start|stop|restart|force-kill|status|health}
#
# 示例:
#   ./scripts/website.sh start                 # 自动选择 systemd 或直管模式
#   ./scripts/website.sh status                # 查看 PID、端口与健康状态
#   CAMPUS_RUN_MODE=direct ./scripts/website.sh restart
#
# 可覆盖参数:
#   CAMPUS_WEBSITE_HOST                  监听地址，默认 127.0.0.1
#   CAMPUS_WEBSITE_PORT                  监听端口，默认 5005（禁止改为冲突端口 5000）
#   CAMPUS_WEBSITE_WORKERS               Uvicorn worker 数，默认与现网一致为 2
#   CAMPUS_WEBSITE_FORWARDED_ALLOW_IPS   可信代理 IP，默认 127.0.0.1
#   CAMPUS_WEBSITE_HEALTH_URL            健康检查 URL，默认 http://127.0.0.1:端口/healthz
#   CAMPUS_PYTHON                        Python 解释器，默认 website/.venv/bin/python
#
# 直管模式 PID: $CAMPUS_PID_DIR/website.pid
# 直管模式日志: $CAMPUS_LOG_DIR/website.log
# systemd 日志: journalctl -u campus-website.service

set -uo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SERVICE_NAME="website"
SERVICE_DESC="FastAPI/Uvicorn Web 单体服务"
SERVICE_SYSTEMD_UNIT="campus-website.service"
# shellcheck source=lib/service.sh
source "$SCRIPT_DIR/lib/service.sh"

service_configure() {
    PYTHON_BIN="${CAMPUS_PYTHON:-$PROJECT_ROOT/website/.venv/bin/python}"
    WEBSITE_HOST="${CAMPUS_WEBSITE_HOST:-127.0.0.1}"
    WEBSITE_PORT="${CAMPUS_WEBSITE_PORT:-5005}"
    WEBSITE_WORKERS="${CAMPUS_WEBSITE_WORKERS:-2}"
    WEBSITE_FORWARDED_ALLOW_IPS="${CAMPUS_WEBSITE_FORWARDED_ALLOW_IPS:-127.0.0.1}"
    WEBSITE_HEALTH_URL="${CAMPUS_WEBSITE_HEALTH_URL:-http://127.0.0.1:$WEBSITE_PORT/healthz}"
    CURL_BIN="${CAMPUS_CURL:-$(command -v curl 2>/dev/null || true)}"

    SERVICE_WORKDIR="$PROJECT_ROOT/website"
    SERVICE_COMMAND=(
        "$PYTHON_BIN" -m uvicorn app.main:app
        --host "$WEBSITE_HOST"
        --port "$WEBSITE_PORT"
        --workers "$WEBSITE_WORKERS"
        --proxy-headers
        --forwarded-allow-ips "$WEBSITE_FORWARDED_ALLOW_IPS"
    )
}

service_process_matches() {
    local pid="$1"
    local args="$2"
    [[ "$args" == *"$PYTHON_BIN -m uvicorn app.main:app"* \
        && "$args" == *"--port $WEBSITE_PORT"* ]]
}

service_check_requirements() {
    if [[ -z "$CURL_BIN" ]] || ! command -v "$CURL_BIN" >/dev/null 2>&1; then
        echo "[$SERVICE_NAME] 缺少健康检查依赖: curl" >&2
        return 1
    fi
}

service_health_check() {
    [[ -n "$CURL_BIN" ]] || return 1
    local body
    body="$("$CURL_BIN" --silent --show-error --fail --max-time "$HEALTH_TIMEOUT" \
        "$WEBSITE_HEALTH_URL" 2>/dev/null)" || return 1
    "$PYTHON_BIN" -c 'import json, sys; sys.exit(0 if json.load(sys.stdin).get("status") == "ok" else 1)' \
        <<< "$body" >/dev/null 2>&1
}

service_endpoint_check() {
    service_health_check
}

service_health_detail() {
    printf 'HTTP %s' "$WEBSITE_HEALTH_URL"
}

service_usage_extra() {
    cat <<'EOF'
Website 专用环境变量:
  CAMPUS_WEBSITE_HOST / CAMPUS_WEBSITE_PORT / CAMPUS_WEBSITE_WORKERS
  CAMPUS_WEBSITE_FORWARDED_ALLOW_IPS / CAMPUS_WEBSITE_HEALTH_URL / CAMPUS_PYTHON
默认端口: 5005；现网代理链路: Nginx 19003 -> Website 5005。
EOF
}

campus_service_main "$@"
