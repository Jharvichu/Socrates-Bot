from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from app.auth import current_user, hint_limiter
from app.db import get_db
from app.exercises import can_access_exercise, list_exercises
from app.languages import DEFAULT_LANGUAGE, LANGUAGES, is_valid_language
from app.models import Attempt, Exercise, HintLog, User
from app.socratic_tutor import MAX_LEVEL, SocraticRouter
from app.user_profile import UserProfileManager
from config import HINT_LIMIT_PER_HOUR

router = APIRouter(prefix="/api", tags=["learning"])
socratic_router = SocraticRouter()


class AttemptRequest(BaseModel):
    exercise_id: str
    passed: bool
    tests_passed: int = Field(default=0, ge=0, le=100)
    tests_total: int = Field(default=0, ge=0, le=100)
    error_type: str = Field(default="", max_length=60)
    code: str = Field(default="", max_length=20000)


class SocraticHintRequest(BaseModel):
    exercise_id: str
    user_code: str = Field(default="", max_length=20000)
    execution_output: str = Field(default="", max_length=5000)
    test_feedback: str = Field(default="", max_length=2000)
    consecutive_errors: int = Field(default=0, ge=0, le=1000)
    user_emotion: str = Field(default="curioso", max_length=30)
    question: str = Field(default="", max_length=400)


PROFILE_TYPES = ("estandar", "motora", "visual")
RECOGNITION_LANGS = ("", "es-PE", "es-ES", "es-MX", "es-AR", "es-CO", "es-CL", "es-US")
FONT_SCALES = (1.0, 1.15, 1.3, 1.5)


class AccessibilitySettings(BaseModel):
    """Ajustes de accesibilidad y voz. Todo es opcional: solo se guardan los que llegan."""

    screen_reader_optimized: bool | None = None
    hands_free_voice: bool | None = None
    high_contrast: bool | None = None
    tts_speed: float | None = Field(default=None, ge=0.5, le=2.0)
    tts_volume: float | None = Field(default=None, ge=0.0, le=1.0)
    tts_pitch: float | None = Field(default=None, ge=0.5, le=1.5)
    tts_voice: str | None = Field(default=None, max_length=120)
    font_scale: float | None = None
    auto_read_hints: bool | None = None
    earcons: bool | None = None
    recognition_lang: str | None = None
    reduce_motion: bool | None = None
    text_spacing: bool | None = None
    editor_font_size: int | None = Field(default=None, ge=11, le=26)

    @field_validator("font_scale")
    @classmethod
    def _scale(cls, value):
        if value is not None and value not in FONT_SCALES:
            raise ValueError("Tamaño de texto no válido")
        return value

    @field_validator("recognition_lang")
    @classmethod
    def _lang(cls, value):
        if value is not None and value not in RECOGNITION_LANGS:
            raise ValueError("Idioma de reconocimiento no válido")
        return value


class AccessibilityUpdateRequest(BaseModel):
    profile_type: Literal["estandar", "motora", "visual"] = "estandar"
    settings: AccessibilitySettings = Field(default_factory=AccessibilitySettings)


class PreferencesRequest(BaseModel):
    language: str


@router.get("/languages")
def get_languages(user: User = Depends(current_user)):
    return {"languages": list(LANGUAGES.values()), "default": DEFAULT_LANGUAGE}


@router.get("/exercises")
def get_exercises(language: str = DEFAULT_LANGUAGE, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not is_valid_language(language):
        raise HTTPException(status_code=404, detail="Lenguaje no disponible")
    return {"language": language, "exercises": list_exercises(db, language, user)}


@router.get("/profile")
def get_profile(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return UserProfileManager(db).load_profile(user)


@router.post("/accessibility")
def update_accessibility(
    payload: AccessibilityUpdateRequest, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    return UserProfileManager(db).update_accessibility(
        user, payload.profile_type, payload.settings.model_dump(exclude_none=True)
    )


@router.post("/preferences")
def update_preferences(payload: PreferencesRequest, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not is_valid_language(payload.language):
        raise HTTPException(status_code=404, detail="Lenguaje no disponible")
    return UserProfileManager(db).set_language(user, payload.language)


# El codigo se ejecuta en el navegador; el servidor solo registra el resultado del intento.
@router.post("/attempts")
def record_attempt(payload: AttemptRequest, user: User = Depends(current_user), db: Session = Depends(get_db)):
    exercise = db.get(Exercise, payload.exercise_id)
    if not exercise or not can_access_exercise(db, user, exercise):
        raise HTTPException(status_code=404, detail="Ejercicio no encontrado")
    return UserProfileManager(db).record_attempt(
        user,
        exercise,
        passed=payload.passed,
        tests_passed=payload.tests_passed,
        tests_total=payload.tests_total,
        error_type=payload.error_type,
        code=payload.code,
    )


# Consulta socratica mediante Groq o respaldo local
@router.post("/socratic-hint")
def socratic_hint(payload: SocraticHintRequest, user: User = Depends(current_user), db: Session = Depends(get_db)):
    exercise = db.get(Exercise, payload.exercise_id)
    if not exercise or not can_access_exercise(db, user, exercise):
        raise HTTPException(status_code=404, detail="Ejercicio no encontrado")
    # Al superar el limite por hora se responde con el tutor local, sin gastar cupo de la IA externa
    allow_remote = hint_limiter.check(f"hint:{user.id}", HINT_LIMIT_PER_HOUR, 3600)

    # Memoria del tutor: las pistas dadas desde la ultima vez que resolvio este reto
    logs_q = db.query(HintLog).filter(HintLog.user_id == user.id, HintLog.exercise_id == exercise.id)
    last_pass = (
        db.query(func.max(Attempt.created_at))
        .filter(Attempt.user_id == user.id, Attempt.exercise_id == exercise.id, Attempt.passed.is_(True))
        .scalar()
    )
    if last_pass:
        logs_q = logs_q.filter(HintLog.created_at > last_pass)
    previous = logs_q.order_by(HintLog.created_at).all()
    level = min(len(previous) + 1, MAX_LEVEL)

    errors = UserProfileManager(db).load_profile(user)["progress"].get("errors_by_topic", {})
    weak = [t for t, n in sorted(errors.items(), key=lambda kv: -kv[1])[:2] if n >= 2]

    result = socratic_router.get_guidance(
        language=exercise.language,
        exercise_title=exercise.title,
        exercise_prompt=exercise.prompt,
        user_code=payload.user_code,
        execution_output=payload.execution_output,
        test_feedback=payload.test_feedback,
        error_count=payload.consecutive_errors,
        user_emotion=payload.user_emotion,
        allow_remote=allow_remote,
        level=level,
        history=[h.hint for h in previous],
        question=payload.question.strip(),
        weak_topics=weak,
        solution_code=exercise.solution_code if exercise.created_by is not None else "",
    )
    db.add(HintLog(user_id=user.id, exercise_id=exercise.id, level=result["level"], question=payload.question.strip(),
                   hint=result["hint"], provider=result["provider"]))
    db.commit()
    return result
