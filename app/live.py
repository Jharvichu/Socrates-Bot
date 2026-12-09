"""Instantanea del codigo que cada alumno esta escribiendo, para que su docente lo vea en vivo.

Vive solo en memoria (no se guarda en la base de datos) y expira sola.
"""
import time

_SNAPSHOTS: dict[int, dict] = {}
STALE_AFTER_SECONDS = 600


def put(user_id: int, exercise_id: str, language: str, code: str):
    _SNAPSHOTS[user_id] = {
        "exercise_id": exercise_id,
        "language": language,
        "code": code[:20000],
        "updated_at": time.time(),
    }


def get(user_id: int) -> dict | None:
    snap = _SNAPSHOTS.get(user_id)
    if not snap:
        return None
    age = time.time() - snap["updated_at"]
    return {**snap, "age_seconds": int(age), "stale": age > STALE_AFTER_SECONDS}


def clear(user_id: int):
    _SNAPSHOTS.pop(user_id, None)
