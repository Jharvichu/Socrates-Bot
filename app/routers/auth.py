import re

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth import (
    create_session,
    current_user,
    current_user_optional,
    destroy_session,
    enforce_login_limit,
    hash_password,
    login_limiter,
    verify_password,
)
from app.db import get_db
from app.models import User
from app.user_profile import UserProfileManager
from config import SESSION_COOKIE_NAME, TEACHER_INVITE_CODE

router = APIRouter(prefix="/api/auth", tags=["auth"])

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class RegisterRequest(BaseModel):
    name: str = Field(min_length=2, max_length=60)
    email: str = Field(max_length=255)
    password: str = Field(min_length=8, max_length=128)
    role: str = "student"
    invite_code: str = ""


class LoginRequest(BaseModel):
    email: str = Field(max_length=255)
    password: str = Field(max_length=128)


def serialize_user(db: Session, user: User) -> dict:
    return {
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "role": user.role,
        "is_guest": user.is_guest,
        "profile": UserProfileManager(db).load_profile(user),
    }


def _client_key(request: Request, extra: str = "") -> str:
    host = request.client.host if request.client else "unknown"
    return f"{host}:{extra}"


def _limit_signups(request: Request, kind: str):
    # Mas holgado que el login: un aula entera puede registrarse desde la misma IP
    if not login_limiter.check(_client_key(request, kind), 40, 600):
        raise HTTPException(status_code=429, detail="Demasiadas solicitudes desde esta red. Intenta en unos minutos.")


@router.get("/me")
def me(user: User | None = Depends(current_user_optional), db: Session = Depends(get_db)):
    if not user:
        return {"authenticated": False}
    return {"authenticated": True, "user": serialize_user(db, user)}


@router.post("/register")
def register(
    payload: RegisterRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    current: User | None = Depends(current_user_optional),
):
    _limit_signups(request, "register")
    email = payload.email.strip().lower()
    name = payload.name.strip()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=422, detail="Escribe un correo válido")
    if payload.role not in ("student", "teacher"):
        raise HTTPException(status_code=422, detail="Rol no válido")
    if payload.role == "teacher":
        if not TEACHER_INVITE_CODE:
            raise HTTPException(status_code=403, detail="El registro de docentes no está habilitado en este servidor")
        if payload.invite_code.strip() != TEACHER_INVITE_CODE:
            raise HTTPException(status_code=403, detail="El código de invitación docente no es correcto")

    existing = db.query(User).filter(User.email == email).first()
    if existing:
        raise HTTPException(status_code=409, detail="Ya existe una cuenta con ese correo")

    if current and current.is_guest:
        # El invitado conserva su progreso al crear la cuenta
        user = current
        user.is_guest = False
    else:
        user = User(profile_json="{}")
        db.add(user)
    user.name = name
    user.email = email
    user.password_hash = hash_password(payload.password)
    user.role = payload.role
    db.commit()

    create_session(db, user, response)
    return {"authenticated": True, "user": serialize_user(db, user)}


@router.post("/login")
def login(payload: LoginRequest, request: Request, response: Response, db: Session = Depends(get_db)):
    email = payload.email.strip().lower()
    key = _client_key(request, email)
    enforce_login_limit(key)
    user = db.query(User).filter(User.email == email).first()
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Correo o contraseña incorrectos")
    login_limiter.reset(key)
    create_session(db, user, response)
    return {"authenticated": True, "user": serialize_user(db, user)}


@router.post("/guest")
def guest(request: Request, response: Response, db: Session = Depends(get_db)):
    _limit_signups(request, "guest")
    user = User(name="Invitado", role="student", is_guest=True, profile_json="{}")
    db.add(user)
    db.commit()
    user.name = f"Invitado {user.id}"
    db.commit()
    create_session(db, user, response)
    return {"authenticated": True, "user": serialize_user(db, user)}


@router.post("/logout")
def logout(request: Request, response: Response, db: Session = Depends(get_db), _user: User = Depends(current_user)):
    destroy_session(db, request.cookies.get(SESSION_COOKIE_NAME), response)
    return {"ok": True}
