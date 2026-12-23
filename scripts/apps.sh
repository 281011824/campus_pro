#!/usr/bin/env bash
# campus_pro 多服务统一总控入口。
#
# 纳管范围:
#   redis    campus_pro 专用 Redis（127.0.0.1:6381）
#   worker   Redis 队列消费与后台任务 Worker
#   website  FastAPI/Uvicorn Web 单体（127.0.0.1:5005）
#
# 不纳管范围:
#   - 班主任/任课教师/学生/政教等业务模块：均在 website 单体内运行，无独立进程；
#   - Nginx：服务器共享组件，避免影响其他项目；
#   - campus-db-sync：oneshot 定时同步任务，使用 systemctl 管理对应 timer，不作为常驻服务强杀；
#   - htw-* 历史单元及其他项目进程。
#
# 用法:
#   ./scripts/apps.sh <动作> [all|redis|worker|website ...]
#
# 动作:
#   start       按 redis -> worker -> website 顺序启动；缺省模块为 all
#   stop        按 website -> worker -> redis 顺序停止；缺省模块为 all
#   restart     批量操作先按逆序停止，全部停止成功后再按依赖顺序启动
#   force-kill  按逆序强制终止；已停止的模块幂等返回
#   status      批量显示 PID、运行模式、日志位置和健康状态
#   health      批量执行健康检查
#   log-status  查看日志目录占用与文件清单（整目录操作，不接受模块参数）
#   log-rotate  超过阈值（默认 10MB）的日志自动轮转为新文件
#   log-clean   清理过期轮转历史日志（透传 --days N / --keep N 给 logs.sh）
#   log-archive 打包归档轮转历史日志（透传 --days N / --all 给 logs.sh）
#
# 示例:
#   ./scripts/apps.sh start                    # 一键启动全部（启动前自动检查日志轮转）
#   ./scripts/apps.sh stop                     # 一键停止全部
#   ./scripts/apps.sh status                   # 批量状态查询
#   ./scripts/apps.sh restart website          # 仅重启 Website
#   ./scripts/apps.sh health redis worker      # 批量检查指定服务
#   ./scripts/apps.sh log-status               # 日志占用查看
#   ./scripts/apps.sh log-rotate               # 日志轮转
#   CAMPUS_RUN_MODE=direct ./scripts/apps.sh start
#
# 环境:
#   所有 CAMPUS_* 变量会原样传给各独立脚本；共用配置见 scripts/lib/service.sh。
#   auto 模式优先使用已安装的 campus-*.service，无 systemd 时回退 PID 文件直管。
#
# 退出码:
#   0 全部成功；批量执行返回各模块中最高的非零退出码。
#   2=用法错误 3=未运行 4=不健康 5=启动失败 6=停止失败 7=依赖缺失 8=配置错误。

set -uo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
START_ORDER=(redis worker website)
STOP_ORDER=(website worker redis)
ALL_MODULES=(redis worker website)
SELECTED=()
OPERATION_ORDER=()

usage() {
    cat <<'EOF'
campus_pro 服务总控

用法:
  ./scripts/apps.sh {start|stop|restart|force-kill|status|health} [all|redis|worker|website ...]
  ./scripts/apps.sh {log-status|log-rotate|log-clean|log-archive} [logs.sh 选项]

缺省模块为 all。start/restart 按 redis -> worker -> website 启动，
stop/force-kill 按 website -> worker -> redis 停止。
start 前会自动对全部日志做一次轮转检查（超过 10MB 即轮转，失败仅告警不阻断）。
log-* 命令作用于整个日志目录，不接受模块参数，详见 ./scripts/logs.sh --help。
单模块更多配置可执行: ./scripts/<模块>.sh --help
EOF
}

is_valid_module() {
    case "$1" in
        redis|worker|website) return 0 ;;
        *) return 1 ;;
    esac
}

is_selected() {
    local wanted="$1" item
    for item in "${SELECTED[@]}"; do
        [[ "$item" == "$wanted" ]] && return 0
    done
    return 1
}

run_batch() {
    local action="$1"
    local module rc overall=0
    for module in "${OPERATION_ORDER[@]}"; do
        is_selected "$module" || continue
        printf '\n===== %s: %s =====\n' "$action" "$module"
        "$SCRIPT_DIR/$module.sh" "$action"
        rc=$?
        if ((rc > overall)); then
            overall=$rc
        fi
    done
    return "$overall"
}

ACTION="${1:-}"
if (($# > 0)); then
    shift
fi

case "$ACTION" in
    help|-h|--help)
        usage
        exit 0
        ;;
    start|stop|restart|force-kill|status|health)
        ;;
    log-status|log-rotate|log-clean|log-archive)
        # 日志命令作用于整个日志目录，与模块选择无关
        "$SCRIPT_DIR/logs.sh" "${ACTION#log-}" "$@"
        exit $?
        ;;
    *)
        usage >&2
        exit 2
        ;;
esac

if (($# == 0)); then
    SELECTED=("${ALL_MODULES[@]}")
else
    for module in "$@"; do
        if [[ "$module" == "all" ]]; then
            if (($# != 1)); then
                echo "all 不能与其他模块名同时使用" >&2
                exit 2
            fi
            SELECTED=("${ALL_MODULES[@]}")
            break
        elif is_valid_module "$module"; then
            if ! is_selected "$module"; then
                SELECTED+=("$module")
            fi
        else
            echo "未知模块: $module（可选: all redis worker website）" >&2
            exit 2
        fi
    done
fi

overall=0
case "$ACTION" in
    start)
        # 启动前对全部日志做一次轮转检查（含应用自写的 access/error 日志）；
        # 失败仅告警，不阻断服务启动。
        "$SCRIPT_DIR/logs.sh" rotate \
            || echo "日志轮转检查失败（不影响启动，可稍后执行 log-rotate 处理）" >&2
        OPERATION_ORDER=("${START_ORDER[@]}")
        run_batch start || overall=$?
        ;;
    stop|force-kill)
        OPERATION_ORDER=("${STOP_ORDER[@]}")
        run_batch "$ACTION" || overall=$?
        ;;
    restart)
        OPERATION_ORDER=("${STOP_ORDER[@]}")
        run_batch stop || overall=$?
        if ((overall == 0)); then
            OPERATION_ORDER=("${START_ORDER[@]}")
            run_batch start || overall=$?
        else
            echo "存在未能停止的服务，取消后续启动，避免重复进程" >&2
        fi
        ;;
    status|health)
        OPERATION_ORDER=("${START_ORDER[@]}")
        run_batch "$ACTION" || overall=$?
        ;;
esac

printf '\n===== 总控结果: %s =====\n' "$ACTION"
if ((overall == 0)); then
    echo "全部所选模块执行成功"
else
    echo "至少一个模块异常，汇总退出码: $overall" >&2
fi
exit "$overall"
