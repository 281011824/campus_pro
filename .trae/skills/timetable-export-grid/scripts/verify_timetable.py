#!/usr/bin/env python3
"""课程表导出验证脚本 —— 每次改完 academic.py 跑一次。

用法：
    cd /opt/campus_pro/website && python3 /opt/campus_pro/.trae/skills/timetable-export-grid/scripts/verify_timetable.py

用真实 production 数据（2403 班 / 2026-2027-1 学期）生成 xlsx 和 pdf，
并断言：13R×10C、合并正确、行高列宽匹配模板、无教室残留、PDF 有效。
"""
import sys, os, re

SYS_PATH = "/opt/campus_pro/website"
sys.path.insert(0, SYS_PATH)

# 1. import 测试
print("=" * 60)
print("1) import academic 模块...")
try:
    from app.api.v1.academic import (
        _collect_timetable,
        _timetable_xlsx,
        _timetable_pdf,
    )
    print("   ✅ import 成功")
except Exception as e:
    print(f"   ❌ import 失败: {e}")
    sys.exit(1)

# 2. 真实数据采集
print("\n2) 采集 production 数据（2403 / 2026-2027-1）...")
try:
    data = _collect_timetable("2403", "2026-2027-1")
    periods = data.get("periods", [])
    grid = data.get("grid", {})
    print(f"   class_name: {data.get('class_name')}")
    print(f"   periods: {len(periods)} 个 ({', '.join(sorted(set(p.get('kind','?') for p in periods)))})")
    print(f"   grid entries: {len(grid)} 个槽位")
except Exception as e:
    print(f"   ❌ 数据采集失败: {e}")
    sys.exit(1)

# 3. 生成
print("\n3) 生成导出文件...")
xlsx_bytes = _timetable_xlsx(data)
pdf_bytes  = _timetable_pdf(data)
open("/tmp/tt_verify.xlsx", "wb").write(xlsx_bytes)
open("/tmp/tt_verify.pdf",  "wb").write(pdf_bytes)
print(f"   xlsx: {len(xlsx_bytes)} bytes")
print(f"   pdf:  {len(pdf_bytes)} bytes")

# 4. XLSX 断言
print("\n4) XLSX 结构验证...")
from openpyxl import load_workbook
wb = load_workbook("/tmp/tt_verify.xlsx")
ws = wb.active

errors = []

# 4a 行列数
if ws.max_row != 13:
    errors.append(f"行数应为 13，实际 {ws.max_row}")
else:
    print("   ✅ 13 行")
if ws.max_column != 10:
    errors.append(f"列数应为 10，实际 {ws.max_column}")
else:
    print("   ✅ 10 列")

# 4b 合并单元格
merges = {str(m) for m in ws.merged_cells.ranges}
expected_merges = {"A1:J1", "A2:B2", "A3:A7", "A8:A10", "A11:A13"}
missing = expected_merges - merges
extra   = merges - expected_merges
if missing:
    errors.append(f"缺少合并: {missing}")
else:
    print("   ✅ 全部 5 个合并区域正确")
if extra:
    print(f"   ⚠️  多余合并: {extra}")

# 4c 行高
expected_heights = [38, 35] + [42] * 11
actual_heights = [ws.row_dimensions[r].height for r in range(1, 14)]
for i, (exp, act) in enumerate(zip(expected_heights, actual_heights), 1):
    if act != exp:
        errors.append(f"Row{i} 行高应为 {exp}，实际 {act}")
        break
else:
    print("   ✅ 行高匹配模板 [38,35,42×11]")

# 4d 列宽 — 严格模板实际值（D-I=13.0，只有 J=15.64）
expected_widths = [5.64, 12.64, 15.64, 13.0, 13.0, 13.0, 13.0, 13.0, 13.0, 15.64]
col_letters = [chr(64 + c) for c in range(1, 11)]
actual_widths = [ws.column_dimensions[l].width for l in col_letters]
for exp, act, l in zip(expected_widths, actual_widths, col_letters):
    if act != exp:
        errors.append(f"列 {l} 宽应为 {exp}，实际 {act}")
        break
else:
    print("   ✅ 列宽匹配模板 [5.64,12.64,15.64,13.0×6,15.64]")

# 4e 课程数据格格式（学科\n教师）
bad_format = []
for ri in range(3, 14):
    for ci in range(4, 11):
        v = ws.cell(ri, ci).value
        if v and v.strip():
            s = str(v)
            if "/" in s.split("\n")[0]:
                bad_format.append(f"[{ri},{ci}] {s!r} — 老格式斜杠拼接")
            if "\n" not in s:
                bad_format.append(f"[{ri},{ci}] {s!r} — 缺少教师换行")
if bad_format:
    errors.append(f"课程格式错误 {len(bad_format)} 处: {bad_format[:5]}")
else:
    print("   ✅ 所有课程格为 '学科\\n教师' 两行格式")

# 4f 教室残留扫描
all_text = "\n".join(
    str(ws.cell(r, c).value or "")
    for r in range(1, 14) for c in range(1, 11)
)
room_patterns = [
    (r"\d+-\d+", "房间号（如 1-307）"),
    ("实操室",   "实操室"),
    ("机房",     "机房"),
    ("实训室",   "实训室"),
    ("实验室",   "实验室"),
    ("多媒体",   "多媒体教室"),
    ("阶梯",     "阶梯教室"),
    ("教室",     "教室"),
    ("操场",     "操场"),
]
room_hits = []
for pat, label in room_patterns:
    hits = re.findall(pat, all_text)
    if hits:
        room_hits.append(f"{label}: {hits[:3]}")
if room_hits:
    errors.append(f"教室关键字残留: {'; '.join(room_hits)}")
else:
    print("   ✅ 无任何教室信息残留")

# 5. PDF 验证
print("\n5) PDF 验证...")
pdf_head = pdf_bytes[:8]
if not pdf_head.startswith(b"%PDF-"):
    errors.append(f"PDF 头错误: {pdf_head}")
else:
    print(f"   ✅ PDF 头有效 ({pdf_head})")
if b"EOF" not in pdf_bytes[-20:]:
    errors.append("PDF 尾无效")
else:
    print("   ✅ PDF 尾有效（含 EOF）")

# 6. 课程内容预览
print("\n6) 课程内容预览（上午区 Row 3-4）:")
for ri in range(3, 5):
    row_vals = []
    for ci in range(1, 11):
        v = ws.cell(ri, ci).value
        if v is not None:
            row_vals.append(f"C{ci}:{str(v)[:20]}")
    print(f"   R{ri}: {' | '.join(row_vals)}")

# 7. 结论
print("\n" + "=" * 60)
if errors:
    print(f"❌ {len(errors)} 个错误:")
    for e in errors:
        print(f"   - {e}")
    sys.exit(1)
else:
    print("✅ 全部验证通过！")
    print(f"   xlsx → /tmp/tt_verify.xlsx")
    print(f"   pdf  → /tmp/tt_verify.pdf")
    sys.exit(0)
