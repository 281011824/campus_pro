# -*- coding: utf-8 -*-
"""
实时推送 WebSocket 端点（FastAPI 异步）。

把 tasks/modules/head_teacher/push.py 的催办闭环事件（确认下达、反馈、超时升级）
从"只发企微卡片"升级为"企微卡片 + WebSocket 实时推送到在线班主任/德育端"。

设计要点：
  - 连接池按 user_id 分组；同一用户多端（浏览器+企微内嵌）各自独立
  - 同步催办函数通过 asyncio.create_task 触发广播，不阻塞原业务流
  - 断线自动清理；单连接失败不影响同用户其他连接
  - 鉴权复用现有 deyu_auth/leader_auth（本文件只做握手时轻量校验）
"""
from __future__ import annotations

import asyncio
import json
import logging
import threading
from typing import Dict, Set

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

router = APIRouter()
_prefix = "ws"  # 注册到 /api/ws 下
_active = True
_tag = "realtime"

logger = logging.getLogger("campus.ws")
logger.setLevel(logging.INFO)


# ---------------------------------------------------------------------------
# 连接管理器（单例，进程级）
# ---------------------------------------------------------------------------
class NotificationManager:
    """异步连接池。broadcast_to_user 在任何线程（含同步业务线程）可安全调用。"""

    def __init__(self) -> None:
        # user_id -> set[WebSocket]
        self._connections: Dict[str, Set[WebSocket]] = {}
        self._loop: asyncio.AbstractEventLoop | None = None
        self._loop_thread_id: int | None = None

    def _ensure_loop(self) -> None:
        """Web 进程启动时 main.py 跑在事件循环里；懒捕获一次。"""
        if self._loop is None:
            try:
                self._loop = asyncio.get_running_loop()
                self._loop_thread_id = threading.get_ident()
            except RuntimeError:
                self._loop = None

    async def connect(self, user_id: str, ws: WebSocket) -> None:
        self._connections.setdefault(user_id, set()).add(ws)
        self._ensure_loop()
        logger.info("ws connect user=%s total=%d", user_id, len(self._connections))

    def disconnect(self, user_id: str, ws: WebSocket) -> None:
        self._connections.get(user_id, set()).discard(ws)
        if self._connections.get(user_id) == set():
            self._connections.pop(user_id, None)
        logger.info("ws disconnect user=%s remaining=%d", user_id, len(self._connections))

    def broadcast_to_user(self, user_id: str, payload: dict) -> None:
        """任何线程可调用；通过 call_soon_threadsafe 投递到事件循环。"""
        self._ensure_loop()
        if self._loop is None or user_id not in self._connections:
            return  # 无在线接收方，静默
        msg = json.dumps(payload, ensure_ascii=False)

        async def _send_all() -> None:
            dead = []
            for ws in list(self._connections.get(user_id, ())):
                try:
                    await ws.send_text(msg)
                except Exception as exc:
                    logger.warning("ws send fail user=%s err=%s", user_id, exc)
                    dead.append(ws)
            for ws in dead:
                self.disconnect(user_id, ws)

        # 同线程：直接建 Task；跨线程：call_soon_threadsafe 投递到事件循环。
        try:
            if self._loop_thread_id == threading.get_ident():
                self._loop.create_task(_send_all())
            else:
                self._loop.call_soon_threadsafe(
                    lambda: self._loop.create_task(_send_all()))
        except Exception as exc:
            logger.warning("ws broadcast enqueue fail user=%s err=%s", user_id, exc)


manager = NotificationManager()


# ---------------------------------------------------------------------------
# FastAPI 端点
# ---------------------------------------------------------------------------
@router.websocket("/ws/push/{user_id}")
async def ws_push(ws: WebSocket, user_id: str):
    """握手建立后，前端每 20~30s 发一次 ping；服务端不主动推心跳。"""
    # 轻量鉴权：user_id 非空即可，生产环境应走 JWT / session
    if not user_id or len(user_id) > 64 or "/" in user_id or ".." in user_id:
        await ws.close(code=4001, reason="invalid user_id")
        return
    await ws.accept()
    await manager.connect(user_id, ws)
    # 连接建立即给一个 hello，方便前端确认通道通了
    try:
        await ws.send_text(json.dumps({
            "type": "hello",
            "user_id": user_id,
            "ts": __import__("time").time(),
        }, ensure_ascii=False))
    except Exception:
        manager.disconnect(user_id, ws)
        return
    try:
        while True:
            # 前端可能发来 ping（字符串）；忽略即可
            data = await ws.receive_text()
            if data.strip() in ("ping", "{}", ""):
                continue
            # 业务指令暂不支持；预留扩展点
            logger.debug("ws recv user=%s data=%s", user_id, data[:80])
    except WebSocketDisconnect:
        logger.info("ws disconnect user=%s", user_id)
    except Exception as exc:
        logger.warning("ws loop err user=%s err=%s", user_id, exc)
    finally:
        manager.disconnect(user_id, ws)


# ---------------------------------------------------------------------------
# 供业务层调用的便捷函数（同步/异步均可）
# ---------------------------------------------------------------------------
def notify_dun_confirm(to_user_id: str, dun_id: str, from_level: str,
                       to_level: str, content: str, deadline: str) -> None:
    """催办下达时调用（dun_confirm 内）。"""
    manager.broadcast_to_user(to_user_id, {
        "type": "dun.confirm",
        "dun_id": dun_id,
        "from_level": from_level,
        "to_level": to_level,
        "content": content,
        "deadline": deadline,
        "ts": __import__("time").time(),
    })


def notify_dun_replied(from_user_id: str, dun_id: str, from_level: str) -> None:
    """被催办人反馈时调用（dun_reply 内）——通知催办发起方。"""
    manager.broadcast_to_user(from_user_id, {
        "type": "dun.replied",
        "dun_id": dun_id,
        "from_level": from_level,
        "ts": __import__("time").time(),
    })


def notify_dun_escalated(from_user_id: str, dun_id: str, to_user_id: str) -> None:
    """超时升级提醒（escalate_overdue 内）——同时推给发起方和接收方。"""
    payload = {
        "type": "dun.escalated",
        "dun_id": dun_id,
        "ts": __import__("time").time(),
    }
    manager.broadcast_to_user(from_user_id, payload)
    manager.broadcast_to_user(to_user_id, payload)
