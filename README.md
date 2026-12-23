# campus_pro · 班主任工作台与智能体

> 京山市中等职业技术学校 · 班主任工作台与智能体系统
> FastAPI + SQLite + 原生 JS（零前端构建）· 多角色一体化平台

## ✅ 代码有效性声明

本仓库全部业务代码取自**云端与台式机两台服务器上已部署且正在运行**的版本，
并经过以下核验，确保不是本地开发草稿的简单复制：

| 核验项 | 结果 |
|--------|------|
| 云端部署文件 | 152 个源文件 |
| 台式机部署文件 | 152 个，与云端**完全一致**（零差异）|
| 本地 vs 云端 SHA-256 哈希比对 | 最终 152/152 哈希全部匹配 |
| 角色拆分后回归测试 | `pytest` **129 passed / 5 failed / 1 skipped**，与部署基线完全一致，**零回归** |
| 分层重构后回归测试 | 同上 **129 / 5 / 1**，路由仍为 **254** 条，零回归 |
| 应用导入冒烟 | `app.main` 正常加载，注册 **254 条路由** |
| 本次整理复核（2026-12） | `app.main` 导入正常，注册 **354 条路由**；`scripts/` 全部脚本语法检查通过 |

> 以上为分层重构阶段的历史核验记录。5 个预存失败为部署代码本身与历史测试用例的差异（数据列、文案），与结构整理无关。

## 目录结构

```
campus_pro/                      ← 仓库根（部署目录同名 /opt/campus_pro）
├── README.md                    ← 本文件
├── .gitignore
├── scripts/                     ← 运维控制脚本（统一入口 apps.sh）
│   ├── apps.sh                  ← 总控：一键启停 / 批量状态 / 批量健康
│   ├── website.sh               ← Website 独立控制（默认 127.0.0.1:5005）
│   ├── worker.sh                ← Worker 独立控制（Redis 队列消费）
│   ├── redis.sh                 ← 专用 Redis 独立控制（默认 127.0.0.1:6381）
│   ├── logs.sh                  ← 日志管理：轮转 / 清理 / 归档 / 占用查看
│   └── lib/                     ← 共用实现
│       ├── service.sh           ←   PID / 日志 / 锁 / 重试 / 退出码
│       └── logs.sh              ←   日志大小检查 / 轮转历史识别 / 轮转原语
│
├── tasks/                       ← 业务层（分层模块化单体）
│   ├── README.md                ← 分层约定 + 角色模块映射
│   ├── shared/                  ← 共享基础层：config / db / crypto / wecom
│   ├── domain/                  ← 领域层：models / identity / growth / collaboration
│   ├── modules/                 ← 角色垂直模块
│   │   ├── head_teacher/        ←   班主任空间（含 exports/ 导出适配器）
│   │   ├── supervisor/          ←   教官寝管空间
│   │   ├── student/             ←   学生空间
│   │   ├── leader/              ←   校领导空间
│   │   └── subject_teacher/     ←   任课老师空间
│   ├── interfaces/              ← 接口层：server（业务路由分发）/ contract / worker
│   ├── data/                    ← 种子数据（fixtures / scales_seed）
│   ├── scripts/                 ← 业务数据脚本（绑定生成 / 账号导入 / 演示数据 / 量表导入）
│   ├── tests/                   ← 业务层测试
│   └── runtime/                 ← 运行期目录（SQLite，不入库）
│
├── website/                     ← Web 网络服务层（FastAPI 单体）
│   ├── app/
│   │   ├── main.py              ← 应用入口，lifespan 中初始化 DB + 业务模块
│   │   ├── initializer/         ← 配置加载（YAML + config/.env）与日志
│   │   ├── api/v1/              ← REST API（按角色分文件）
│   │   ├── services/            ← 各角色鉴权与服务
│   │   ├── middleware/          ← CORS / 异常 / HTTP 日志
│   │   ├── templates/           ← Jinja2 页面（按角色分目录）
│   │   └── static/              ← 静态资源（原生 JS/CSS，无构建）
│   ├── config/                  ← app_{dev,prod,test}.yaml + .env.example
│   ├── tests/                   ← Web 层测试
│   ├── requirements.txt
│   ├── runserver.py             ← 启动器（默认 0.0.0.0:5005）
│   └── README.md
│
├── deploy/                      ← 部署配置
│   ├── campus.env.example       ← 主服务器环境变量模板（/opt/campus_pro/campus.env）
│   ├── htw.env.example          ← 历史 /opt/school_pro 环境变量模板
│   ├── systemd/campus-*.service ← 现网单元（website / worker / redis / db-sync）
│   ├── systemd/htw-*.service    ← 历史单元（已停用，勿再部署）
│   ├── nginx/zz-campus.conf     ← Nginx 19003 反代 5005
│   └── desktop/                 ← 台式机直管启停与 systemd 修复脚本
│
├── tools/                       ← 运维工具（db_audit / db_sync）
├── docs/                        ← 需求 / 设计 / 进度文档与截图
├── runtime/                     ← SQLite 数据库（运行时生成，不入库）
└── logs/                        ← 运行日志（运行时生成，不入库）
```

## 架构说明

当前为**单体模式**：`website` 进程直接 `import tasks.*` 业务模块，在同一进程内
完成请求处理与业务逻辑（`website/app/main.py` lifespan 初始化）。`tasks/interfaces/worker.py`
为独立后台进程，处理定时任务与可选的 Redis 队列，通过 `tasks/interfaces/contract.py`
与 Web 层约定数据契约。

`tasks` 内部采用**分层模块化单体**：依赖方向严格单向
`interfaces → modules → domain → shared`。

```
                ┌──────────────────────────────────┐
  浏览器/企微 ──▶│  website  (FastAPI, 单进程单体)    │
                │  api/v1/*  ·  templates  · static │
                └───────────────┬──────────────────┘
                                │ import
                ┌───────────────▼──────────────────┐
                │  tasks/interfaces  路由/契约/worker │
                ├──────────────────────────────────┤
                │  tasks/modules     5 个角色模块     │
                ├──────────────────────────────────┤
                │  tasks/domain      领域规则         │
                ├──────────────────────────────────┤
                │  tasks/shared      配置/DB/企微      │
                └───────────────┬──────────────────┘
                                │ SQLite
                        runtime/dywork.db
```

## 角色与入口

| 角色 | Web 入口 | 页面模板 | tasks 模块归属 |
|------|----------|----------|----------------|
| 管理员 | `/api/admin` | `templates/admin/` | `modules/leader` + `domain/identity` |
| 政教处 | `/api/deyu` | `templates/deyu/` | `domain/*`（德育口径）|
| 班主任 | `/api/head_teacher_workbench` | `templates/head_teacher_workbench/` | `modules/head_teacher` |
| 任课老师 | `/api/teacher` | `templates/subject_teacher/` | `modules/subject_teacher` |
| 教官寝管 | `/api/inspector` | `templates/inspector/` | `modules/supervisor` |
| 学生 | `/api/student` | `templates/student/` | `modules/student` |
| 家长 | `/api/family`（分享链接）| `templates/student/share_view.html` | `modules/student` |

## 运维控制脚本

`scripts/` 是进程控制与状态监控脚本的统一目录，所有脚本共用同一套接口、日志路径和退出码。

### 纳管范围

| 服务 | 进程 | 监听 | 说明 |
|------|------|------|------|
| `redis` | `redis-server`（campus_pro 专用实例） | 127.0.0.1:6381 | Worker 队列，不复用系统 6379 |
| `worker` | `python -m tasks.interfaces.worker` | — | 队列消费 / 定时任务 |
| `website` | `uvicorn app.main:app` | 127.0.0.1:5005 | Web 入口，Nginx 19003 反代 |

班主任、任课老师、学生、政教等业务模块都在 `website` 单体内运行，没有独立进程，
因此不单独建脚本；Nginx（共享组件）与 `campus-db-sync`（oneshot 定时任务）也不纳入纳管范围。

### 命令

```bash
./scripts/apps.sh start           # 一键启动全部（redis → worker → website）
./scripts/apps.sh stop            # 一键停止全部（website → worker → redis）
./scripts/apps.sh restart         # 先逆序停止，全部成功后再按依赖顺序启动
./scripts/apps.sh force-kill      # 强制终止（systemd 模式同时 stop，避免被重拉）
./scripts/apps.sh status          # 批量状态查询
./scripts/apps.sh health          # 批量健康检查

./scripts/website.sh restart      # 单服务操作，命令集与总控一致
./scripts/worker.sh status
./scripts/redis.sh health
./scripts/apps.sh restart website worker   # 指定多模块
```

每个独立脚本均支持：`start | stop | restart | force-kill | status | health`。

### 运行模式

- `auto`（默认）：检测到已安装 `campus-*.service` 时走 systemd，否则回退 PID 文件直管。
- `CAMPUS_RUN_MODE=systemd` 或 `direct` 可强制指定。
- PID 与文件锁：`runtime/pids/<服务>.pid`、`runtime/pids/<服务>.lock`。
- 日志：直管模式写 `logs/<服务>.log`；systemd 模式用 `journalctl -u campus-<服务>.service`。

### 健康判定

| 服务 | 判定方式 |
|------|----------|
| website | `GET http://127.0.0.1:5005/healthz` 返回 `{"status":"ok"}` |
| worker | Worker 主进程存活（且 Redis/DB 环境与配置一致）+ Redis `PING` 返回 `PONG` |
| redis | `redis-cli -h 127.0.0.1 -p 6381 PING` 返回 `PONG` |

### 退出码

| 码 | 含义 |
|----|------|
| 0 | 成功 / 健康 |
| 2 | 用法错误 |
| 3 | 服务未运行 |
| 4 | 进程异常或健康检查失败 |
| 5 | 启动失败（已按配置重试） |
| 6 | 停止失败 |
| 7 | 运行依赖缺失（curl / redis-cli / 解释器） |
| 8 | 配置或环境错误 |

批量执行返回各模块中最高的非零退出码。

### 日志管理

`scripts/logs.sh` 统一管理 `logs/` 目录（含应用自写的 `access.log`/`error.log`/`db_sync.log`
与直管模式服务日志），也可通过总控 `apps.sh log-*` 调用：

```bash
./scripts/logs.sh status                 # 日志文件清单、大小与目录总占用
./scripts/logs.sh rotate                 # 超过阈值（默认 10MB）的日志轮转为新文件
./scripts/logs.sh clean                  # 删除 30 天前的轮转历史日志
./scripts/logs.sh clean --days 7         # 自定义保留天数
./scripts/logs.sh clean --keep 5         # 每类日志仅保留最近 5 个历史文件
./scripts/logs.sh archive                # 将 7 天前的历史日志打包到 logs/archive/ 并删除原文件
./scripts/logs.sh archive --all          # 打包全部轮转历史日志

./scripts/apps.sh log-status             # 总控入口，等价于 logs.sh status
./scripts/apps.sh log-rotate
./scripts/apps.sh log-clean --keep 5
```

自动轮转（无需人工干预的两个触发点）：

- `apps.sh start` 启动前对全部日志做一次阈值检查，超限即轮转（失败仅告警，不阻断启动）；
- 单服务脚本 `start`/`restart` 前检查自身日志，超限即轮转。
  服务未运行时用改名轮转（无数据丢失）；进程仍持有日志 fd 时用复制截断
  （代价是截断瞬间的少量尾部内容可能丢失）。

活动日志（`access.log` 等）只会被 `rotate` 截断，`clean`/`archive` 永不删除；
轮转历史文件按名称识别（兼容 `<名称>.<YYYYmmdd-HHMMSS>.log` 与旧格式
`<名称>.<YYYY-MM-DD_HH-MM-SS>[_<pid>].log`）。归档打包先校验 tar 完整性再删除原文件。

建议 crontab 每日定时执行（配合 systemd 模式下 journal 之外的文件日志）：

```cron
10 4 * * * /opt/campus_pro/scripts/logs.sh rotate >>/dev/null && /opt/campus_pro/scripts/logs.sh clean && /opt/campus_pro/scripts/logs.sh archive
```

### 常用环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| `CAMPUS_RUN_MODE` | `auto` | `auto` / `systemd` / `direct` |
| `CAMPUS_ENV_FILE` | `campus.env` | 业务环境文件 |
| `CAMPUS_PID_DIR` | `runtime/pids` | PID 与锁目录 |
| `CAMPUS_LOG_DIR` | `APP_LOG_OUTDIR` → `logs/` | 日志目录 |
| `CAMPUS_LOG_MAX_MB` | `10` | 日志轮转阈值（MB），超限自动轮转 |
| `CAMPUS_LOG_RETENTION_DAYS` | `30` | 轮转历史保留天数（clean 默认值） |
| `CAMPUS_LOG_ARCHIVE_DAYS` | `7` | 归档打包天数门槛（archive 默认值） |
| `CAMPUS_LOG_ARCHIVE_DIR` | `<日志目录>/archive` | 归档输出目录 |
| `CAMPUS_WEBSITE_PORT` | `5005` | Website 端口（禁止改为 5000） |
| `CAMPUS_WEBSITE_WORKERS` | `2` | Uvicorn worker 数 |
| `CAMPUS_REDIS_PORT` | `6381` | 专用 Redis 端口 |
| `CAMPUS_START_RETRIES` | `3` | 启动尝试次数 |
| `CAMPUS_START_TIMEOUT` | `30` | 单次启动等待健康秒数 |
| `CAMPUS_STOP_TIMEOUT` | `20` | 优雅停止等待秒数 |

## 本地运行

```bash
# 1. 进入 Web 层
cd website

# 2. （推荐）创建虚拟环境
python -m venv .venv
# Windows: .venv\Scripts\activate
source .venv/bin/activate

# 3. 安装依赖
pip install -r requirements.txt

# 4. 配置
cp config/.env.example config/.env    # 私密配置（可选，系统环境变量优先）
# 业务层另有 tasks/.env（DB_PATH、企微凭据等），按需创建
# 关键变量：APP_ENV=dev/test/prod；DB_PATH；HEAD_TEACHER_WORKBENCH_REDIS_URL

# 5. 启动（首次启动自动建表）
APP_ENV=dev python runserver.py
# 或：uvicorn app.main:app --reload --port 8000
```

- `website/app/__init__.py` 会自动把**项目根目录**（`website/` 的上一级）加入
  `sys.path`，因此 `tasks` 与 `website` 须保持**兄弟目录**关系（即本仓库结构）。
- 数据库默认位于项目根 `runtime/dywork.db`，可用 `DB_PATH` 覆盖，首次访问自动建表（幂等）。
- 本地手动启动可用 `CAMPUS_RUN_MODE=direct` 交给脚本托管，避免与 systemd 冲突。

## 测试

```bash
cd website
APP_ENV=test DB_PATH=/tmp/test.db python -m pytest tests -q
```

- Web 层测试：`website/tests/`
- 业务层测试：`tasks/tests/`（在仓库根执行：`PYTHONPATH=. python -m pytest tasks/tests -q`）
- 历史回归基线：Web 层 129 passed / 5 failed / 1 skipped（5 个为预存历史差异）；
  业务层 14 passed / 3 failed / 7 skipped（3 个失败在分层重构前的同一命令下同样失败）。
- **测试必须用 `DB_PATH` 指向临时库**，禁止连生产库。

## 部署

主服务器部署目录 `/opt/campus_pro/`（与本仓库结构一致），systemd 常驻三个单元：

| 单元 | 作用 | 监听 |
|------|------|------|
| `campus-redis.service` | campus_pro 专用 Redis | 127.0.0.1:6381 |
| `campus-worker.service` | 队列消费 Worker | — |
| `campus-website.service` | FastAPI/Uvicorn（2 workers） | 127.0.0.1:5005 |

外部访问链路：`Nginx :19003` → `upstream campus_web` → `127.0.0.1:5005`。

```
/opt/campus_pro/
├── scripts/    ← 本仓库 scripts
├── tasks/      ← 本仓库 tasks
├── website/    ← 本仓库 website（含 .venv）
├── deploy/     ← 本仓库 deploy
├── tools/      ← db_audit / db_sync
├── runtime/    ← SQLite 数据库（运行时生成，不入 git）
├── logs/       ← 日志（运行时生成，不入 git）
└── campus.env  ← 环境变量（含密钥，不入 git）
```

- `deploy/systemd/campus-*.service`：现网单元，`EnvironmentFile=/opt/campus_pro/campus.env`
- `deploy/systemd/campus-db-sync.timer`：每日 03:30 触发双机数据库同步（oneshot，不常驻）
- `deploy/nginx/zz-campus.conf`：19003 反代与网关校验
- `deploy/desktop/`：台式机（10.66.0.4:5004）直管启停与 systemd 修复脚本
- `deploy/systemd/htw-*.service`：`/opt/school_pro` 历史单元，已停用，勿再部署

首次部署与日常运维统一走脚本：

```bash
cd /opt/campus_pro
cp deploy/campus.env.example campus.env && chmod 600 campus.env   # 首次
./scripts/apps.sh status
./scripts/apps.sh restart
```

> 台式机经跳板机访问：`ssh -J root@124.221.26.96 fc@10.66.0.4`

### 升级到分层结构时的数据迁移（重要）

线上旧版本的 SQLite 数据库位于 `tasks/head_teacher_workbench/runtime/dywork.db`，
新结构该目录不再存在。升级前须先迁移数据，否则会以空库启动：

```bash
# 在目标服务器上，停服务后执行
./scripts/apps.sh stop
mkdir -p runtime
mv tasks/head_teacher_workbench/runtime/dywork.db runtime/dywork.db
# 同步修改 campus.env 中的 DB_PATH（见 deploy/campus.env.example）
systemctl daemon-reload && ./scripts/apps.sh start
```

worker 的启动模块也已变更：`python -m tasks.worker` → `python -m tasks.interfaces.worker`。

## 源码打包与上传 Git

仓库不含 `.venv`、数据库、日志与密钥，可直接打包上传：

```bash
tar --exclude='./.venv' --exclude='*/__pycache__' --exclude='*.pyc' \
    --exclude='./runtime' --exclude='*/runtime' --exclude='./logs' --exclude='*/logs' \
    --exclude='./_backup' --exclude='./.pytest_cache' --exclude='./.trae-html-share-packages' \
    --exclude='./campus.env' --exclude='./tasks/.env' --exclude='*.db*' \
    -czf ../campus_pro-src.tar.gz -C /opt/campus_pro .
```

`campus.env`、`tasks/.env`、`website/config/.env`、`*.db`、`logs/`、`_backup/`
均在 `.gitignore` 中排除，不会进入仓库。

## 开发流程与规范

1. **变更先写 Spec**：较大改动在 `.trae/specs/<change-id>/` 下写 spec.md 与任务清单，
   明确验收标准后再实施（历史 spec 见开发工作区 `.trae/specs/`）。
2. **分层归位**：新增业务模块先判断所属层——业务规则进 `tasks/domain/`，
   角色专属功能进 `tasks/modules/<角色>/`，进程/传输入口进 `tasks/interfaces/`，
   配置与外部适配进 `tasks/shared/`。依赖方向只能 `interfaces → modules → domain → shared`。
   角色模块之间不直接依赖。
3. **绝对导入**：`from tasks.shared import db`、`from tasks.domain.identity import org`、
   `from tasks.modules.head_teacher import roster`。
4. **回归验证**：改动后必须跑 `pytest`，确保不引入新失败；涉及前端静态资源
   （CSS/JS）改动时须更新 `templates/*/index.html` 中的 `?v=` 缓存破坏版本号。
5. **脚本规范**：新增常驻服务时，在 `scripts/` 下按其接口新增独立脚本，
   复用 `lib/service.sh` 的 PID / 日志 / 重试 / 退出码实现，并登记到 `apps.sh` 的启停顺序。
6. **密钥不入仓**：`.env`、`campus.env`、`*.db`、日志等运行时文件已在 `.gitignore` 排除。

## 技术栈

- **后端**：Python 3.11+ / FastAPI / Uvicorn / Gunicorn
- **数据库**：SQLite（单文件，`runtime/dywork.db`）
- **缓存/队列**：Redis（可选，worker 与推送用；campus_pro 专用实例 6381）
- **前端**：Jinja2 模板 + 原生 JavaScript + Bootstrap / jQuery（**无前端构建步骤**）
- **部署**：systemd + Nginx，双机（云端 `/opt/campus_pro` / 台式机 `/opt/campus_pro`）
