import base64
import hashlib
import hmac
import secrets
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone

from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import AuthSession, User
from config import (
    COOKIE_SECURE,
    LOGIN_MAX_ATTEMPTS,
    LOGIN_WINDOW_SECONDS,
    SESSION_COOKIE_NAME,
    SESSION_DAYS,
)

# ---------------------------------------------------------------------------
# Contrasenas: scrypt de la libreria estandar (sin dependencias externas)
# ---------------------------------------------------------------------------
_SCRYPT_N, _SCRYPT_R, _SCRYPT_P = 2 ** 14, 8, 1


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P)
    return "scrypt${}${}".format(
        base64.b64encode(salt).decode("ascii"), base64.b64encode(digest).decode("ascii")
    )


def verify_password(password: str, stored: str | None) -> bool:
    if not stored:
        return False
    try:
        scheme, salt_b64, digest_b64 = stored.split("$")
        if scheme != "scrypt":
            return False
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(digest_b64)
        actual = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


# ---------------------------------------------------------------------------
# Sesiones guardadas en base de datos (se pueden revocar al cerrar sesion)
# ---------------------------------------------------------------------------
def _aware(dt: datetime) -> datetime:
    # SQLite devuelve fechas sin zona horaria; se asume UTC
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def create_session(db: Session, user: User, response: Response) -> str:
    token = secrets.token_urlsafe(32)
    expires = datetime.now(timezone.utc) + timedelta(days=SESSION_DAYS)
    db.add(AuthSession(token=token, user_id=user.id, expires_at=expires))
    db.commit()
    response.set_cookie(
        SESSION_COOKIE_NAME,
        token,
        max_age=SESSION_DAYS * 86400,
        httponly=True,
        samesite="lax",
        secure=COOKIE_SECURE,
        path="/",
    )
    return token


def destroy_session(db: Session, token: str | None, response: Response):
    if token:
        row = db.get(AuthSession, token)
        if row:
            db.delete(row)
            db.commit()
    response.delete_cookie(SESSION_COOKIE_NAME, path="/")


def user_from_token(db: Session, token: str | None) -> User | None:
    if not token:
        return None
    row = db.get(AuthSession, token)
    if not row:
        return None
    now = datetime.now(timezone.utc)
    if _aware(row.expires_at) < now:
        db.delete(row)
        db.commit()
        return None
    user = db.get(User, row.user_id)
    if user and (not user.last_seen_at or (now - _aware(user.last_seen_at)).total_seconds() > 60):
        user.last_seen_at = now
        db.commit()
    return user


def current_user_optional(request: Request, db: Session = Depends(get_db)) -> User | None:
    return user_from_token(db, request.cookies.get(SESSION_COOKIE_NAME))


def current_user(user: User | None = Depends(current_user_optional)) -> User:
    if not user:
        raise HTTPException(status_code=401, detail="Inicia sesión para continuar")
    return user


def teacher_user(user: User = Depends(current_user)) -> User:
    if user.role != "teacher":
        raise HTTPException(status_code=403, detail="Esta sección es solo para docentes")
    return user


# ---------------------------------------------------------------------------
# Limitador sencillo en memoria (suficiente para un solo proceso)
# ---------------------------------------------------------------------------
class SlidingWindowLimiter:
    def __init__(self):
        self._hits: dict[str, deque] = defaultdict(deque)

    def check(self, key: str, limit: int, window_seconds: int) -> bool:
        """Devuelve True si aun hay cupo y registra el intento."""
        now = time.monotonic()
        hits = self._hits[key]
        while hits and now - hits[0] > window_seconds:
            hits.popleft()
        if len(hits) >= limit:
            return False
        hits.append(now)
        return True

    def reset(self, key: str):
        self._hits.pop(key, None)


login_limiter = SlidingWindowLimiter()
hint_limiter = SlidingWindowLimiter()


def enforce_login_limit(key: str):
    if not login_limiter.check(key, LOGIN_MAX_ATTEMPTS, LOGIN_WINDOW_SECONDS):
        raise HTTPException(
            status_code=429,
            detail="Demasiados intentos. Espera unos minutos antes de volver a intentarlo.",
        )
