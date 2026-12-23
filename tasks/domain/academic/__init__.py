# -*- coding: utf-8 -*-
"""教务处业务域：班级课程表 / 校级考试 / 成绩分析。

analysis 为只读统计口径，不建表、不需要 init。
"""

from tasks.domain.academic import timetable, exams, analysis


def init():
    timetable.init()
    exams.init()
