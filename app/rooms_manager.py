import itertools
import json
import re
import time
from collections import deque
from typing import Dict, List

from fastapi import WebSocket

from app.languages import DEFAULT_LANGUAGE, LANGUAGES, is_valid_language
from app.pet_manager import PET_STAGES
from config import EXERCISES_DIR

ROOM_ID_RE = re.compile(r"^sala-\d{1,2}$")
MAX_MEMBERS = 30
MAX_CODE = 50000
MAX_CHAT = 500
CHAT_HISTORY = 50
CHAT_LIMIT = (6, 10.0)  # 6 mensajes cada 10 segundos por persona
RUN_LIMIT = (6, 20.0)
MAX_OUTPUT = 4000


def _sql_setup() -> str:
    """Tablas de ejemplo para practicar SQL en la sala (las del primer reto de SQL)."""
    try:
        items = json.loads((EXERCISES_DIR / "sql.json").read_text(encoding="utf-8"))
        return next((i["setup"] for i in items if i.get("setup")), "")
    except (OSError, ValueError):
        return ""


def starter_code(language: str, room_id: str) -> str:
    info = LANGUAGES[language]
    c = info["comment"]
    return f"{c} {room_id}: espacio compartido de {info['name']}\n{c} Escriban juntos, ejecuten con el botón y comenten en el chat.\n"


def is_starter(code: str, room_id: str) -> bool:
    """True si el codigo es solo una plantilla (o esta vacio), para poder cambiarla al cambiar de lenguaje."""
    text = code.strip()
    return not text or any(text == starter_code(lang, room_id).strip() for lang in LANGUAGES)


class Room:
    def __init__(self, room_id: str, language: str = DEFAULT_LANGUAGE):
        self.id = room_id
        self.language = language
        self.code = starter_code(language, room_id)
        self.chat: deque = deque(maxlen=CHAT_HISTORY)
        self.last_run: dict | None = None
        self.connections: List[tuple] = []  # (member_id, websocket)
        self.members: List[dict] = []


class RoomManager:
    """Salas colaborativas en memoria: codigo compartido, chat, lenguaje y ultima salida."""

    def __init__(self):
        self.rooms: Dict[str, Room] = {}
        self._member_ids = itertools.count(1)
        self._msg_ids = itertools.count(1)
        self._name_counters: Dict[str, itertools.count] = {}
        self._hits: Dict[tuple, deque] = {}
        self.sql_setup = _sql_setup()
        # Un companero de ejemplo en la sala 1 para que no se vea vacia
        self._get("sala-1").members.append(
            {"id": "bot", "name": "Compañero Bot", "pet_stage": "aprendiz", "role": "par"}
        )

    # ---- utilidades
    def _get(self, room_id: str) -> Room:
        return self.rooms.setdefault(room_id, Room(room_id))

    def _allowed(self, member_id: str, kind: str, limit: tuple) -> bool:
        count, window = limit
        now = time.monotonic()
        hits = self._hits.setdefault((member_id, kind), deque())
        while hits and now - hits[0] > window:
            hits.popleft()
        if len(hits) >= count:
            return False
        hits.append(now)
        return True

    def _setup_for(self, language: str) -> str:
        return self.sql_setup if language == "sql" else ""

    @staticmethod
    def valid_room(room_id: str) -> bool:
        return bool(ROOM_ID_RE.match(room_id))

    def is_full(self, room_id: str) -> bool:
        room = self.rooms.get(room_id)
        return bool(room) and len(room.connections) >= MAX_MEMBERS

    # ---- conexion
    async def connect(self, room_id: str, websocket: WebSocket, pet_stage: str, name: str | None = None, role: str = "estudiante") -> dict:
        await websocket.accept()
        room = self._get(room_id)
        counter = self._name_counters.setdefault(room_id, itertools.count(1))

        if name:
            # Nombre real de la cuenta; si ya hay alguien igual en la sala se distingue con un numero
            taken = {m["name"] for m in room.members}
            display, n = name, 2
            while display in taken:
                display, n = f"{name} ({n})", n + 1
        else:
            display = f"Estudiante {next(counter)}"

        member = {
            "id": f"m{next(self._member_ids)}",
            "name": display,
            "pet_stage": pet_stage if pet_stage in PET_STAGES else "huevo",
            "role": role,
        }
        room.connections.append((member["id"], websocket))
        room.members.append(member)

        await websocket.send_json({
            "type": "welcome",
            "member": member,
            "code": room.code,
            "members": room.members,
            "language": room.language,
            "setup": self._setup_for(room.language),
            "chat": list(room.chat),
            "last_run": room.last_run,
        })
        await self.broadcast(room_id, {"type": "member_joined", "member": member, "members": room.members}, exclude=member["id"])
        return member

    async def disconnect(self, room_id: str, member_id: str):
        room = self.rooms.get(room_id)
        if not room:
            return
        room.connections = [(mid, ws) for mid, ws in room.connections if mid != member_id]
        left = next((m for m in room.members if m["id"] == member_id), None)
        room.members = [m for m in room.members if m["id"] != member_id]
        for key in [k for k in self._hits if k[0] == member_id]:
            del self._hits[key]
        if left:
            await self.broadcast(room_id, {"type": "member_left", "member": left, "members": room.members})

    async def broadcast(self, room_id: str, message: dict, exclude: str = None):
        room = self.rooms.get(room_id)
        if not room:
            return
        dead = []
        for mid, connection in list(room.connections):
            if mid == exclude:
                continue
            try:
                await connection.send_json(message)
            except Exception:
                dead.append(mid)
        for mid in dead:
            await self.disconnect(room_id, mid)

    # ---- mensajes del cliente
    async def handle(self, room_id: str, member: dict, websocket: WebSocket, data: dict):
        room = self._get(room_id)
        kind = data.get("type")

        if kind == "code_change":
            room.code = str(data.get("code", ""))[:MAX_CODE]
            await self.broadcast(room_id, {"type": "code_update", "code": room.code, "by": member["name"]}, exclude=member["id"])

        elif kind == "chat":
            text = str(data.get("text", "")).strip()[:MAX_CHAT]
            if not text:
                return
            if not self._allowed(member["id"], "chat", CHAT_LIMIT):
                await websocket.send_json({"type": "notice", "message": "Escribes muy rápido. Espera unos segundos."})
                return
            msg = {
                "type": "chat",
                "id": next(self._msg_ids),
                "member_id": member["id"],
                "name": member["name"],
                "role": member["role"],
                "text": text,
                "ts": int(time.time()),
            }
            room.chat.append(msg)
            await self.broadcast(room_id, msg)

        elif kind == "set_language":
            language = str(data.get("language", ""))
            if not is_valid_language(language) or language == room.language:
                return
            if is_starter(room.code, room_id):
                room.code = starter_code(language, room_id)
            room.language = language
            room.last_run = None
            await self.broadcast(room_id, {
                "type": "language_changed",
                "language": language,
                "setup": self._setup_for(language),
                "code": room.code,
                "by": member["name"],
            })

        elif kind == "run_result":
            if not self._allowed(member["id"], "run", RUN_LIMIT):
                await websocket.send_json({"type": "notice", "message": "Demasiadas ejecuciones seguidas. Espera un momento."})
                return
            ms = data.get("ms")
            room.last_run = {
                "type": "run_output",
                "by": member["name"],
                "language": room.language,
                "ok": bool(data.get("ok")),
                "stdout": str(data.get("stdout", ""))[:MAX_OUTPUT],
                "stderr": str(data.get("stderr", ""))[:MAX_OUTPUT],
                "ms": int(ms) if isinstance(ms, (int, float)) else 0,
                "timed_out": bool(data.get("timed_out")),
            }
            await self.broadcast(room_id, room.last_run)

    def get_room_state(self, room_id: str) -> dict:
        room = self.rooms.get(room_id)
        if not room:
            return {"room_id": room_id, "code": "", "active_connections": 0, "members": []}
        return {"room_id": room_id, "code": room.code, "active_connections": len(room.connections), "members": room.members}
