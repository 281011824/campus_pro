---
name: timetable-export-grid
description: 教务处课程表多格式导出规范，含共用数据网格构建、XLSX/PDF 双格式渲染、课程条目两行排版。当用户要求修改/新增/修复课程表导出（xlsx/pdf）或调整课程表模板格式时触发。
---

# 课程表导出：共用数据网格驱动多格式

## 适用范围

- 后端 FastAPI：`/opt/campus_pro/website/app/api/v1/academic.py`
- 导出 API：`GET /api/v1/academic/timetable/export-xlsx` 和 `export-pdf`
- 所有导出类任务一律先建共用数据网格，再各格式渲染

## 三函数架构（不可破）

```
_collect_timetable(class_id, term)   # 已有的数据采集
        │
        ▼
_build_timetable_data_grid(data)     # 共用网格构建 ← 新增/必须
        │
        ├──► _timetable_xlsx(grid)   # xlsx 消费 grid
        └──► _timetable_pdf(grid)    # pdf 消费 grid
```

**数据解析只做一次**，xlsx 和 pdf 各自只关心自己的排版样式，不重复写时段映射逻辑。

## 共用网格规范

### 输入

```python
data = {
    "class_name": "2403",
    "periods": [                    # 后端动态配置的时段
        {"period": 1, "kind": "morning_study", "label": "早自习", "start": "06:45", "end": "07:25"},
        {"period": 2, "kind": "class",          "label": "第一节", "start": "08:05", "end": "08:50"},
        ...
        {"period": 10, "kind": "evening_study", "label": "晚自习一", ...},
    ],
    "weekdays": [1,2,3,4,5,6,7],
    "grid": {
        (wd_idx=1, period=1): {"subject": "数学", "teacher_name": "汪文亮", "room": "1-307"},
        ...
    }
}
```

### period 排序键（写死）

```python
sort_key = (
    0 if kind == "morning_study"
    else 1 if kind == "class" and period ≤ 4
    else 2 if kind == "class" and period ≥ 5
    else 3 if kind == "evening_study"
    else 4,
    period_number
)
```

### 输出：13 行 × 10 列模板矩阵

| 行 | 内容 | 备注 |
|----|------|------|
| Row 0 (模板行1) | A1:J1 合并标题 `"{class_name} 班 课  程  表"` | 微软雅黑 18bold |
| Row 1 (模板行2) | A2:B2 合并 `节次` \| C2=`时间` \| D2-J2=`周一~周日` | 微软雅黑 14bold |
| Row 2-6 (模板行3-7) | A3:A7 合并 `上\n午` \| B=早自习/第一节~第四节 \| C=时段 \| D-J 填课 | 早自习才填 C 列时间 |
| Row 7-9 (模板行8-10) | A8:A10 合并 `下\n午` \| B=第五节~第七节 | C 列留空 |
| Row 10-12 (模板行11-13) | A11:A13 合并 `晚\n上` \| B=晚自习一~三 | C 列留空 |

### 课程数据格式（**不可违反**）

```
subject + "\n" + teacher_name
# 例："数学\n汪文亮"
```

**绝对禁止**：
- ❌ 教室信息（`room` 字段即使存在于后端，也不能输出）
- ❌ 斜杠拼接老格式（`数学 / 汪文亮 / 1-307`）
- ❌ 三行排版

## SLOT_DEFS（写死 11 槽位）

```python
SLOT_DEFS = [
    (3,  "上\n午", "morning_study", 1),     # 模板行号, 分类标签, kind, kind内序号
    (4,  None,     "class",        1),
    (5,  None,     "class",        2),
    (6,  None,     "class",        3),
    (7,  None,     "class",        4),
    (8,  "下\n午", "class",        5),
    (9,  None,     "class",        6),
    (10, None,     "class",        7),
    (11, "晚\n上", "evening_study", 1),
    (12, None,     "evening_study", 2),
    (13, None,     "evening_study", 3),
]
```

## XLSX 渲染规范

### 列宽（**严格值**，从模板 xlsx 提取，不是估算）

```
A=5.64  B=12.64  C=15.64  D=13.0  E=13.0  F=13.0  G=13.0  H=13.0  I=13.0  J=15.64
```

⚠️ 之前错误地写成 A=6.5 B=13.5 C=16.5 D-J=15.6 — **完全不对**！D-I 列是 13.0，只有 A/B/C/J 四个宽度不同。

### 行高

```
Row1=38, Row2=35, Row3-Row13=42
```

### 合并单元格

```
A1:J1    标题
A2:B2    节次
A3:A7    上午
A8:A10   下午
A11:A13  晚上
```

### 字体样式

| 区域 | 字体 | 大小 | 粗体 |
|------|------|------|------|
| 标题 | 微软雅黑 | 18 | ✅ |
| 表头 | 微软雅黑 | 14 | ✅ |
| 分类（上午/下午/晚上） | 微软雅黑 | 11 | ✅ |
| 节次名（早自习/第一节/...） | 微软雅黑 | 11 | ✅ |
| 时间 | Calibri | 11 | ❌ |
| 课程数据 | **宋体** | **14** | **✅** |

所有单元格：`center + wrap_text + thin border`

## PDF 渲染规范

### 必须用 `reportlab.platypus.Table` + `TableStyle` + `Paragraph`

**禁止** canvas 直绘（坐标魔法数太脆，合并边框容易漏）。

### 页面

```python
landscape(A4)  # 297 × 210 mm
leftMargin=12*mm, rightMargin=12*mm, topMargin=10*mm, bottomMargin=10*mm
```

### 列宽比例（按比例缩放到 usable width）

```python
raw_cols = [6.5, 13.5, 16.5, 15.6, 15.6, 15.6, 15.6, 15.6, 15.6, 15.6]
col_widths = [c / sum(raw_cols) * usable_w for c in raw_cols]
```

### 行高（pt）

```python
row_heights = [38, 35] + [42] * 11
```

### 课程格 Paragraph 格式

第一行：`<b><font size='14'>学科名</font></b>` — 宋体 bold
第二行：`<font size='11' color='#444444'>教师名</font>` — 灰色 smaller

### TableStyle 关键命令

```python
("GRID",  (0, 0), (9, 12), 0.4, colors.black),   # 细线边框
("SPAN",  (0, 0), (9, 0)),                         # 标题
("SPAN",  (0, 1), (1, 1)),                         # 节次
("SPAN",  (0, 2), (0, 6)),                         # 上午
("SPAN",  (0, 7), (0, 9)),                         # 下午
("SPAN",  (0, 10),(0, 12)),                        # 晚上
("VALIGN",(0, 1), (9, 12), "MIDDLE"),
("ALIGN", (0, 0), (9, 12), "CENTER"),
```

### 字体注册（`_pdf_font_cjk()`）

⚠️ **Noto CJK OPentype TTC 是 CFF 轮廓，reportlab TTFont 不支持！**
只有 TrueType 轮廓字体才能被 reportlab 注册。

Linux 上可用 TrueType CJK 字体（搜索顺序）：
1. `/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc` — **文泉驿正黑（唯一可用！）**
2. `DroidSansFallbackFull.ttf` — fallback
3. `LXGWWenKai-Regular.ttf` — fallback
4. Windows: `msyh.ttc`（雅黑）→ `simsun.ttc`（宋体）— Windows 上真正的字体风格

bold/normal 区分靠 reportlab `<b>` 标签（faux bold），因为 wqy-zenhei 只有一个字重。
Windows 环境下 msyh.ttc / simsun.ttc 有真正的字重变体，但代码不依赖于此。

PDF 字号严格模板：
- 标题 18pt bold（之前误写成 22pt）
- 表头/分类/节次 14/11pt bold
- 时间 11pt normal
- 课程名 14pt bold
- 教师名 11pt normal #444444

## 验证脚本

每次改完导出逻辑，运行：

```bash
cd /opt/campus_pro/website && \
python3 /opt/campus_pro/.trae/skills/timetable-export-grid/scripts/verify_timetable.py
```

脚本会：
1. 直接 import `_collect_timetable` + `_timetable_xlsx` + `_timetable_pdf`
2. 用真实 production 数据（2403 班 / 2026-2027-1 学期）跑一遍
3. 断言 13R×10C、合并正确、行高列宽匹配模板
4. 扫描 xlsx 无残留教室关键字（`1-307`、`实操室`、`机房` 等）
5. 检查 PDF 头 `%PDF-1.4`

## uvicorn 重载

修改 `academic.py` 后 **必须重启 uvicorn** 才能生效：

```bash
pkill -f "uvicorn app.main:app"
sleep 2
cd /opt/campus_pro/website && nohup .venv/bin/python -m uvicorn app.main:app \
  --host 127.0.0.1 --port 5005 --workers 2 --proxy-headers \
  --forwarded-allow-ips 127.0.0.1 > /tmp/uvicorn.log 2>&1 &
sleep 3
ss -tlnp | grep 5005   # 确认端口起来
```

## period 分类的关键设计

**后端 `kind` 字段不可信！** 真实 production 数据中 period=11/12 的 label 是"晚自习二/三"，但 kind 却是 `'class'` 不是 `'evening_study'`。
如果只按 kind 分桶，evening_study 桶只有 1 个 period，晚自习二/三永远空白。

**必须用 `_classify_period()` 推断**，三层 fallback：
1. kind 精确匹配（`morning_study` → morning, `evening_study` → evening）
2. label 关键字兜底（含"早自习"→ morning，含"晚自习"→ evening）
3. 开始时间兜底（h<12 上午，h<17 下午，否则晚上）
4. period 编号最后兜底（≤5 上午，≤9 下午，否则晚上）

时间格式：**所有 11 个槽位的 C 列都填 `HH:MM至HH:MM`**（保留冒号，不要 `.replace(":", "")`）。
之前只给 morning_study 填、且删了冒号 → 错误。

## 常见坑

1. **uvicorn 没 reload** — 进程不自动热更 Python 文件，磁盘代码改了没用，必须 kill 重启
2. **grid 格式 vs pool 格式** — `grid|wd|pd|subject|teacher|room` 6 段 vs `pool|subject|teacher|room` 4 段，按 source 动态偏移下标，不能硬写 `parts[3]`
3. **openpyxl StyleProxy unhashable** — 不能 `cell.border = cell.border`，只给 cell.border 赋新 Border 对象
4. **TTC subfontIndex** — reportlab 处理 `.ttc` 必须显式 `subfontIndex=0`，否则报 "not a valid font file"
5. **period 排序键不能只看 kind** — 必须用 `_classify_period()` 推断后的 `_cat` 字段分桶，否则晚自习二/三这种 kind='class' 的漏分类
6. **时间格式不要删冒号** — 模板要 `06:45至07:25`，之前 `.replace(":", "")` 产生 `0645至0725`

## 相关文件

- 实现：`/opt/campus_pro/website/app/api/v1/academic.py` 中的 `_build_timetable_data_grid`、`_timetable_xlsx`、`_timetable_pdf`
- 运行时：`ps -fp $(pgrep -f "uvicorn app.main:app")`，监听 `127.0.0.1:5005`
- nginx 反代：`/etc/nginx/conf.d/zz-campus.conf`，19003 → upstream `campus_web`
