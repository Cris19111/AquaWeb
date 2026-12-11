"""Gestor de conexiones WebSocket en tiempo real (/ws/live) aislado por usuario."""

from __future__ import annotations

import asyncio
from typing import Any
from fastapi import WebSocket


class LiveWebSocketManager:
    """Administra clientes WebSocket conectados por usuario y difunde eventos en tiempo real."""

    def __init__(self) -> None:
        self._connections: dict[WebSocket, str | None] = {}
        self._loop: asyncio.AbstractEventLoop | None = None

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    async def connect(self, websocket: WebSocket, user_id: str | None = None) -> None:
        await websocket.accept()
        self._connections[websocket] = user_id

    def disconnect(self, websocket: WebSocket) -> None:
        self._connections.pop(websocket, None)

    async def broadcast(self, message: dict[str, Any], target_user_id: str | None = None) -> None:
        dead: list[WebSocket] = []
        for ws, owner_id in list(self._connections.items()):
            if target_user_id is not None and owner_id != target_user_id:
                continue
            if target_user_id is None and owner_id is not None:
                continue
            try:
                await ws.send_json(message)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self._connections.pop(ws, None)

    def broadcast_threadsafe(self, message: dict[str, Any], target_user_id: str | None = None) -> None:
        if self._loop is None or not self._connections:
            return
        try:
            asyncio.run_coroutine_threadsafe(
                self.broadcast(message, target_user_id=target_user_id),
                self._loop,
            )
        except RuntimeError:
            pass


ws_manager = LiveWebSocketManager()
