import csv
import io
import json
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import case, func
from sqlalchemy.orm import Session

from app import live
from app.auth import teacher_user
from app.db import get_db
from app.languages import LANGUAGES, is_valid_language
from app.models import Assignment, Attempt, Classroom, Enrollment, Exercise, HintLog, Message, User
from app.routers.learning import socratic_router
from app.user_profile import UserProfileManager
from config import DATA_DIR

router = APIRouter(prefix="/api/teacher", tags=["teacher"])

JOIN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # sin 0/O/1/I para evitar confusiones
ACTIVE_WINDOW = timedelta(minutes=15)
INACTIVE_AFTER = timedelta(days=7)
DIFFICULTIES = ("Inicial", "Intermedio", "Avanzado", "Maestría")


# ---------------------------------------------------------------------------
# Modelos de entrada
# ---------------------------------------------------------------------------
class ClassroomIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)


class ClassroomPatch(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    archived: bool | None = None
    regenerate_code: bool = False


class AssignmentIn(BaseModel):
    exercise_id: str = Field(max_length=40)
    due_at: datetime | None = None


class MessageIn(BaseModel):
    body: str = Field(min_length=1, max_length=1000)
    kind: Literal["message", "hint"] = "message"

    @field_validator("body")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("El mensaje no puede estar vacío")
        return value


class TestSpec(BaseModel):
    model_config = {"extra": "forbid"}

    name: str = Field(min_length=1, max_length=200)
    type: Literal["code_regex", "stdout_equals", "stdout_contains", "stdout_regex", "rows_equal"]
    expected: Any = None
    pattern: str | None = Field(default=None, max_length=500)
    flags: str = Field(default="", max_length=4)
    ordered: bool = False
    hidden: bool = False
    hint: str = Field(default="", max_length=300)
    append: str = Field(default="", max_length=500)
    replace: list[str] | None = None
    stdin: str = Field(default="", max_length=500)
    last_line: bool = False
    negate: bool = False

    @field_validator("flags")
    @classmethod
    def _flags(cls, value: str) -> str:
        if any(ch not in "imsu" for ch in value):
            raise ValueError("Opciones de expresión regular no válidas")
        return value

    @field_validator("replace")
    @classmethod
    def _replace(cls, value):
        if value is not None and (len(value) != 2 or not value[0]):
            raise ValueError("replace debe ser [buscar, reemplazar]")
        return value

    def check(self):
        if self.type in ("code_regex", "stdout_regex") and not self.pattern:
            raise ValueError(f"La prueba «{self.name}» necesita un patrón")
        if self.type in ("stdout_equals", "stdout_contains") and not isinstance(self.expected, str):
            raise ValueError(f"La prueba «{self.name}» necesita un texto esperado")
        if self.type == "rows_equal":
            ok = isinstance(self.expected, list) and all(isinstance(r, list) for r in self.expected)
            if not ok:
                raise ValueError(f"La prueba «{self.name}» necesita filas esperadas, por ejemplo [[1, \"a\"]]")


class ExerciseIn(BaseModel):
    language: str
    title: str = Field(min_length=3, max_length=200)
    topic: str = Field(max_length=40)
    difficulty: str = "Inicial"
    points: int = Field(default=15, ge=5, le=100)
    prompt: str = Field(min_length=5, max_length=3000)
    initial_code: str = Field(default="", max_length=5000)
    setup: str = Field(default="", max_length=8000)
    tests: list[TestSpec] = Field(min_length=1, max_length=20)
    solution_code: str = Field(default="", max_length=5000)
    solution_concept: str = Field(default="", max_length=500)


# ---------------------------------------------------------------------------
# Utilidades
# ---------------------------------------------------------------------------
def _aware(dt):
    return dt if dt is None or dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _iso(dt):
    dt = _aware(dt)
    return dt.isoformat() if dt else None


def get_classroom(db: Session, teacher: User, classroom_id: int) -> Classroom:
    room = db.get(Classroom, classroom_id)
    if not room or room.teacher_id != teacher.id:
        raise HTTPException(status_code=404, detail="Clase no encontrada")
    return room


def class_students(db: Session, room: Classroom) -> list[User]:
    return (
        db.query(User)
        .join(Enrollment, Enrollment.user_id == User.id)
        .filter(Enrollment.classroom_id == room.id)
        .order_by(User.name)
        .all()
    )


def get_student(db: Session, room: Classroom, student_id: int) -> User:
    user = db.get(User, student_id)
    enrolled = db.query(Enrollment).filter_by(classroom_id=room.id, user_id=student_id).first()
    if not user or not enrolled:
        raise HTTPException(status_code=404, detail="Estudiante no encontrado en esta clase")
    return user


def new_join_code(db: Session) -> str:
    for _ in range(20):
        code = "".join(secrets.choice(JOIN_ALPHABET) for _ in range(6))
        if not db.query(Classroom).filter_by(join_code=code).first():
            return code
    raise HTTPException(status_code=500, detail="No se pudo generar un código de clase")


def serialize_room(db: Session, room: Classroom) -> dict:
    students = db.query(func.count(Enrollment.id)).filter(Enrollment.classroom_id == room.id).scalar() or 0
    assignments = db.query(func.count(Assignment.id)).filter(Assignment.classroom_id == room.id).scalar() or 0
    return {
        "id": room.id,
        "name": room.name,
        "join_code": room.join_code,
        "archived": room.archived,
        "student_count": students,
        "assignment_count": assignments,
    }


def attempt_totals(db: Session, user_ids: list[int]) -> dict[int, dict]:
    if not user_ids:
        return {}
    rows = (
        db.query(
            Attempt.user_id,
            func.count(Attempt.id),
            func.sum(case((Attempt.passed.is_(True), 1), else_=0)),
            func.max(Attempt.created_at),
        )
        .filter(Attempt.user_id.in_(user_ids))
        .group_by(Attempt.user_id)
        .all()
    )
    return {uid: {"attempts": n, "passed": int(p or 0), "last_attempt": last} for uid, n, p, last in rows}


def student_state(user: User, profile: dict, totals: dict, now: datetime, joined_at=None) -> tuple[str, list[str]]:
    """Clasifica al estudiante y explica por que (para que el docente sepa que hacer)."""
    prog = profile["progress"]
    aff = profile["affective_state"]
    attempts = totals.get("attempts", 0)
    reasons = []
    if prog.get("consecutive_errors", 0) >= 3:
        reasons.append(f"{prog['consecutive_errors']} intentos fallidos seguidos")
    if aff.get("frustration_level", 0) >= 50:
        reasons.append("Nivel de frustración alto")
    if attempts >= 8 and totals.get("passed", 0) / attempts < 0.25:
        reasons.append("Menos del 25% de sus intentos son correctos")
    reference = _aware(user.last_seen_at) or _aware(joined_at)
    if attempts > 0 and reference and now - reference > INACTIVE_AFTER:
        reasons.append("Más de 7 días sin actividad")

    if reasons:
        return "en_riesgo", reasons
    if attempts == 0:
        return "sin_actividad", []
    if prog.get("points", 0) >= 100:
        return "destacado", []
    return "avanzando", []


def build_student_rows(db: Session, room: Classroom, students: list[User]) -> list[dict]:
    manager = UserProfileManager(db)
    totals = attempt_totals(db, [u.id for u in students])
    joined = {
        e.user_id: e.joined_at for e in db.query(Enrollment).filter(Enrollment.classroom_id == room.id).all()
    }
    now = datetime.now(timezone.utc)
    rows = []
    for user in students:
        profile = manager.load_profile(user)
        t = totals.get(user.id, {"attempts": 0, "passed": 0})
        status, reasons = student_state(user, profile, t, now, joined.get(user.id))
        attempts = t["attempts"]
        rows.append(
            {
                "id": user.id,
                "name": user.name,
                "is_guest": user.is_guest,
                "points": profile["progress"].get("points", 0),
                "solved_count": len(profile["progress"].get("exercises_solved", [])),
                "attempts": attempts,
                "passed_attempts": t["passed"],
                "pass_rate": round(100 * t["passed"] / attempts) if attempts else None,
                "pet_stage": profile.get("pet_stage", "huevo"),
                "emotion": profile["affective_state"].get("inferred_emotion", "curioso"),
                "last_seen_at": _iso(user.last_seen_at),
                "status": status,
                "reasons": reasons,
            }
        )
    return rows


# ---------------------------------------------------------------------------
# Clases
# ---------------------------------------------------------------------------
@router.get("/classrooms")
def list_classrooms(teacher: User = Depends(teacher_user), db: Session = Depends(get_db)):
    rooms = db.query(Classroom).filter(Classroom.teacher_id == teacher.id).order_by(Classroom.archived, Classroom.name).all()
    return {"classrooms": [serialize_room(db, r) for r in rooms]}


@router.post("/classrooms", status_code=201)
def create_classroom(payload: ClassroomIn, teacher: User = Depends(teacher_user), db: Session = Depends(get_db)):
    room = Classroom(name=payload.name.strip(), teacher_id=teacher.id, join_code=new_join_code(db))
    db.add(room)
    db.commit()
    return serialize_room(db, room)


@router.patch("/classrooms/{classroom_id}")
def update_classroom(
    classroom_id: int, payload: ClassroomPatch, teacher: User = Depends(teacher_user), db: Session = Depends(get_db)
):
    room = get_classroom(db, teacher, classroom_id)
    if payload.name is not None:
        room.name = payload.name.strip()
    if payload.archived is not None:
        room.archived = payload.archived
    if payload.regenerate_code:
        room.join_code = new_join_code(db)
    db.commit()
    return serialize_room(db, room)


@router.get("/classrooms/{classroom_id}/overview")
def classroom_overview(classroom_id: int, teacher: User = Depends(teacher_user), db: Session = Depends(get_db)):
    room = get_classroom(db, teacher, classroom_id)
    students = class_students(db, room)
    rows = build_student_rows(db, room, students)
    ids = [u.id for u in students]
    now = datetime.now(timezone.utc)

    active_since = now - ACTIVE_WINDOW
    active_now = sum(1 for u in students if u.last_seen_at and _aware(u.last_seen_at) >= active_since)
    total_attempts = sum(r["attempts"] for r in rows)
    total_passed = sum(r["passed_attempts"] for r in rows)
    alerts = [
        {"student_id": r["id"], "name": r["name"], "reasons": r["reasons"]} for r in rows if r["status"] == "en_riesgo"
    ]

    topic_errors: dict[str, int] = {}
    hardest: list[dict] = []
    activity: list[dict] = []
    if ids:
        for topic, count in (
            db.query(Exercise.topic, func.count(Attempt.id))
            .join(Attempt, Attempt.exercise_id == Exercise.id)
            .filter(Attempt.user_id.in_(ids), Attempt.passed.is_(False))
            .group_by(Exercise.topic)
            .all()
        ):
            topic_errors[topic] = count

        per_exercise = (
            db.query(
                Attempt.exercise_id,
                func.count(Attempt.id),
                func.sum(case((Attempt.passed.is_(True), 1), else_=0)),
                func.count(func.distinct(Attempt.user_id)),
            )
            .filter(Attempt.user_id.in_(ids))
            .group_by(Attempt.exercise_id)
            .all()
        )
        titles = {e.id: e for e in db.query(Exercise).filter(Exercise.id.in_([r[0] for r in per_exercise] or [""])).all()}
        for eid, attempts, passed, users in per_exercise:
            ex = titles.get(eid)
            if not ex or attempts < 2:
                continue
            fails = attempts - int(passed or 0)
            hardest.append(
                {
                    "exercise_id": eid,
                    "title": ex.title,
                    "language": ex.language,
                    "attempts": attempts,
                    "students": users,
                    "fail_rate": round(100 * fails / attempts),
                }
            )
        hardest.sort(key=lambda h: (-h["fail_rate"], -h["attempts"]))
        hardest = hardest[:6]

        since = (now - timedelta(days=6)).replace(hour=0, minute=0, second=0, microsecond=0)
        buckets = {(since + timedelta(days=i)).date().isoformat(): [0, 0] for i in range(7)}
        for created, passed in (
            db.query(Attempt.created_at, Attempt.passed).filter(Attempt.user_id.in_(ids), Attempt.created_at >= since).all()
        ):
            key = _aware(created).date().isoformat()
            if key in buckets:
                buckets[key][0] += 1
                buckets[key][1] += 1 if passed else 0
        activity = [{"date": d, "attempts": v[0], "passed": v[1]} for d, v in buckets.items()]

    assignments = _assignment_rows(db, room, ids)
    assigned_pairs = len(ids) * len(assignments)
    completed_pairs = sum(a["completed"] for a in assignments)

    return {
        "classroom": serialize_room(db, room),
        "metrics": {
            "students": len(students),
            "active_now": active_now,
            "average_points": round(sum(r["points"] for r in rows) / len(rows), 1) if rows else 0,
            "alerts": len(alerts),
            "success_rate": round(100 * total_passed / total_attempts) if total_attempts else None,
            "assignment_completion": round(100 * completed_pairs / assigned_pairs) if assigned_pairs else None,
        },
        "students": sorted(rows, key=lambda r: (r["status"] != "en_riesgo", r["name"].lower())),
        "alerts": alerts,
        "topic_errors": topic_errors,
        "hardest_exercises": hardest,
        "activity": activity,
    }


# ---------------------------------------------------------------------------
# Detalle de un estudiante
# ---------------------------------------------------------------------------
@router.get("/classrooms/{classroom_id}/students/{student_id}")
def student_detail(
    classroom_id: int, student_id: int, teacher: User = Depends(teacher_user), db: Session = Depends(get_db)
):
    room = get_classroom(db, teacher, classroom_id)
    student = get_student(db, room, student_id)
    row = build_student_rows(db, room, [student])[0]
    profile = UserProfileManager(db).load_profile(student)

    attempts = (
        db.query(Attempt, Exercise)
        .join(Exercise, Exercise.id == Attempt.exercise_id)
        .filter(Attempt.user_id == student.id)
        .order_by(Attempt.created_at.desc())
        .limit(40)
        .all()
    )
    solved_ids = profile["progress"].get("exercises_solved", [])
    solved = [
        {"id": e.id, "title": e.title, "language": e.language}
        for e in db.query(Exercise).filter(Exercise.id.in_(solved_ids or [""])).all()
    ]
    errors = {
        topic: count
        for topic, count in db.query(Exercise.topic, func.count(Attempt.id))
        .join(Attempt, Attempt.exercise_id == Exercise.id)
        .filter(Attempt.user_id == student.id, Attempt.passed.is_(False))
        .group_by(Exercise.topic)
        .all()
    }
    pending = (
        db.query(Assignment, Exercise)
        .join(Exercise, Exercise.id == Assignment.exercise_id)
        .filter(Assignment.classroom_id == room.id)
        .all()
    )
    hint_rows = (
        db.query(HintLog, Exercise)
        .join(Exercise, Exercise.id == HintLog.exercise_id)
        .filter(HintLog.user_id == student.id)
        .order_by(HintLog.created_at.desc())
        .limit(30)
        .all()
    )
    hint_total = db.query(func.count(HintLog.id)).filter(HintLog.user_id == student.id).scalar() or 0
    return {
        "hints": {
            "total": hint_total,
            "recent": [
                {"title": ex.title, "level": h.level, "question": h.question, "hint": h.hint,
                 "provider": h.provider, "created_at": _iso(h.created_at)}
                for h, ex in hint_rows[:10]
            ],
        },
        "student": row,
        "profile": {
            "frustration_level": profile["affective_state"].get("frustration_level", 0),
            "motivation_level": profile["affective_state"].get("motivation_level", 0),
            "consecutive_errors": profile["progress"].get("consecutive_errors", 0),
            "language": profile.get("language"),
            "profile_type": profile.get("profile_type"),
        },
        "solved": solved,
        "errors_by_topic": errors,
        "tasks": [
            {
                "exercise_id": ex.id,
                "title": ex.title,
                "language": ex.language,
                "due_at": _iso(a.due_at),
                "solved": ex.id in solved_ids,
            }
            for a, ex in pending
        ],
        "attempts": [
            {
                "id": a.id,
                "exercise_id": a.exercise_id,
                "title": ex.title,
                "language": a.language,
                "passed": a.passed,
                "tests_passed": a.tests_passed,
                "tests_total": a.tests_total,
                "error_type": a.error_type,
                "created_at": _iso(a.created_at),
            }
            for a, ex in attempts
        ],
    }


@router.get("/classrooms/{classroom_id}/students/{student_id}/attempts/{attempt_id}")
def student_attempt_code(
    classroom_id: int, student_id: int, attempt_id: int, teacher: User = Depends(teacher_user), db: Session = Depends(get_db)
):
    room = get_classroom(db, teacher, classroom_id)
    get_student(db, room, student_id)
    attempt = db.get(Attempt, attempt_id)
    if not attempt or attempt.user_id != student_id:
        raise HTTPException(status_code=404, detail="Intento no encontrado")
    return {"code": attempt.code, "language": attempt.language}


@router.get("/classrooms/{classroom_id}/students/{student_id}/live")
def student_live(
    classroom_id: int, student_id: int, teacher: User = Depends(teacher_user), db: Session = Depends(get_db)
):
    room = get_classroom(db, teacher, classroom_id)
    get_student(db, room, student_id)
    snap = live.get(student_id)
    if not snap:
        return {"available": False}
    exercise = db.get(Exercise, snap["exercise_id"])
    return {"available": True, "exercise_title": exercise.title if exercise else "", **snap}


@router.post("/classrooms/{classroom_id}/students/{student_id}/messages", status_code=201)
def send_message(
    classroom_id: int,
    student_id: int,
    payload: MessageIn,
    teacher: User = Depends(teacher_user),
    db: Session = Depends(get_db),
):
    room = get_classroom(db, teacher, classroom_id)
    student = get_student(db, room, student_id)
    db.add(Message(from_user_id=teacher.id, to_user_id=student.id, classroom_id=room.id, kind=payload.kind, body=payload.body.strip()))
    db.commit()
    return {"ok": True}


@router.delete("/classrooms/{classroom_id}/students/{student_id}")
def remove_student(
    classroom_id: int, student_id: int, teacher: User = Depends(teacher_user), db: Session = Depends(get_db)
):
    room = get_classroom(db, teacher, classroom_id)
    get_student(db, room, student_id)
    db.query(Enrollment).filter_by(classroom_id=room.id, user_id=student_id).delete()
    db.commit()
    live.clear(student_id)
    return {"ok": True}


# ---------------------------------------------------------------------------
# Tareas
# ---------------------------------------------------------------------------
def _assignment_rows(db: Session, room: Classroom, student_ids: list[int]) -> list[dict]:
    pairs = (
        db.query(Assignment, Exercise)
        .join(Exercise, Exercise.id == Assignment.exercise_id)
        .filter(Assignment.classroom_id == room.id, Exercise.active.is_(True))
        .order_by(Assignment.created_at)
        .all()
    )
    completed: dict[str, int] = {}
    if student_ids and pairs:
        for eid, n in (
            db.query(Attempt.exercise_id, func.count(func.distinct(Attempt.user_id)))
            .filter(
                Attempt.user_id.in_(student_ids),
                Attempt.passed.is_(True),
                Attempt.exercise_id.in_([ex.id for _, ex in pairs]),
            )
            .group_by(Attempt.exercise_id)
            .all()
        ):
            completed[eid] = n
    return [
        {
            "exercise_id": ex.id,
            "title": ex.title,
            "language": ex.language,
            "topic": ex.topic,
            "points": ex.points,
            "due_at": _iso(a.due_at),
            "completed": completed.get(ex.id, 0),
            "total": len(student_ids),
        }
        for a, ex in pairs
    ]


@router.get("/classrooms/{classroom_id}/assignments")
def list_assignments(classroom_id: int, teacher: User = Depends(teacher_user), db: Session = Depends(get_db)):
    room = get_classroom(db, teacher, classroom_id)
    ids = [u.id for u in class_students(db, room)]
    return {"assignments": _assignment_rows(db, room, ids)}


@router.post("/classrooms/{classroom_id}/assignments", status_code=201)
def assign_exercise(
    classroom_id: int, payload: AssignmentIn, teacher: User = Depends(teacher_user), db: Session = Depends(get_db)
):
    room = get_classroom(db, teacher, classroom_id)
    exercise = db.get(Exercise, payload.exercise_id)
    if not exercise or not exercise.active or (exercise.created_by not in (None, teacher.id)):
        raise HTTPException(status_code=404, detail="Reto no encontrado")
    row = db.query(Assignment).filter_by(classroom_id=room.id, exercise_id=exercise.id).first()
    if not row:
        row = Assignment(classroom_id=room.id, exercise_id=exercise.id)
        db.add(row)
    row.due_at = payload.due_at
    db.commit()
    return {"ok": True}


@router.delete("/classrooms/{classroom_id}/assignments/{exercise_id}")
def unassign_exercise(
    classroom_id: int, exercise_id: str, teacher: User = Depends(teacher_user), db: Session = Depends(get_db)
):
    room = get_classroom(db, teacher, classroom_id)
    db.query(Assignment).filter_by(classroom_id=room.id, exercise_id=exercise_id).delete()
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Retos propios del docente
# ---------------------------------------------------------------------------
def _validate_exercise(payload: ExerciseIn):
    if not is_valid_language(payload.language):
        raise HTTPException(status_code=422, detail="Lenguaje no disponible")
    if payload.topic not in LANGUAGES[payload.language]["topics"]:
        raise HTTPException(status_code=422, detail="El tema no corresponde a ese lenguaje")
    if payload.difficulty not in DIFFICULTIES:
        raise HTTPException(status_code=422, detail="Dificultad no válida")
    for spec in payload.tests:
        try:
            spec.check()
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc))


def _apply_exercise(row: Exercise, payload: ExerciseIn):
    row.language = payload.language
    row.title = payload.title.strip()
    row.topic = payload.topic
    row.difficulty = payload.difficulty
    row.points = payload.points
    row.prompt = payload.prompt.strip()
    row.initial_code = payload.initial_code
    row.setup = payload.setup
    row.tests_json = json.dumps([t.model_dump(exclude_none=True) for t in payload.tests], ensure_ascii=False)
    row.solution_code = payload.solution_code
    row.solution_concept = payload.solution_concept


@router.get("/exercises")
def teacher_exercises(
    scope: Literal["mine", "catalog"] = "mine", teacher: User = Depends(teacher_user), db: Session = Depends(get_db)
):
    query = db.query(Exercise).filter(Exercise.active.is_(True))
    if scope == "mine":
        query = query.filter(Exercise.created_by == teacher.id)
    else:
        query = query.filter((Exercise.created_by.is_(None)) | (Exercise.created_by == teacher.id))
    rows = query.order_by(Exercise.language, Exercise.number, Exercise.id).all()
    return {"exercises": [r.to_dict(include_solution=r.created_by == teacher.id) for r in rows]}


@router.post("/exercises", status_code=201)
def create_exercise(payload: ExerciseIn, teacher: User = Depends(teacher_user), db: Session = Depends(get_db)):
    _validate_exercise(payload)
    last = db.query(func.max(Exercise.number)).filter(Exercise.language == payload.language).scalar() or 0
    row = Exercise(id=f"t{teacher.id}-{secrets.token_hex(3)}", number=last + 1, created_by=teacher.id, active=True)
    _apply_exercise(row, payload)
    db.add(row)
    db.commit()
    return row.to_dict(include_solution=True)


@router.put("/exercises/{exercise_id}")
def update_exercise(
    exercise_id: str, payload: ExerciseIn, teacher: User = Depends(teacher_user), db: Session = Depends(get_db)
):
    row = db.get(Exercise, exercise_id)
    if not row or row.created_by != teacher.id:
        raise HTTPException(status_code=404, detail="Reto no encontrado")
    _validate_exercise(payload)
    _apply_exercise(row, payload)
    db.commit()
    return row.to_dict(include_solution=True)


@router.delete("/exercises/{exercise_id}")
def delete_exercise(exercise_id: str, teacher: User = Depends(teacher_user), db: Session = Depends(get_db)):
    row = db.get(Exercise, exercise_id)
    if not row or row.created_by != teacher.id:
        raise HTTPException(status_code=404, detail="Reto no encontrado")
    has_attempts = db.query(Attempt.id).filter(Attempt.exercise_id == row.id).first() is not None
    if has_attempts:
        # Se conserva el historial de los alumnos; el reto solo deja de mostrarse
        row.active = False
        db.query(Assignment).filter_by(exercise_id=row.id).delete()
    else:
        db.delete(row)
    db.commit()
    return {"ok": True, "archived": has_attempts}


# ---------------------------------------------------------------------------
# Reportes
# ---------------------------------------------------------------------------
def _csv_cell(value) -> str:
    text = "" if value is None else str(value)
    # Evita que Excel interprete el contenido como una formula
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


@router.get("/classrooms/{classroom_id}/export.csv")
def export_csv(
    classroom_id: int,
    kind: Literal["students", "attempts"] = Query("students"),
    teacher: User = Depends(teacher_user),
    db: Session = Depends(get_db),
):
    room = get_classroom(db, teacher, classroom_id)
    students = class_students(db, room)
    buffer = io.StringIO()
    writer = csv.writer(buffer)

    if kind == "students":
        writer.writerow(["Estudiante", "Puntos", "Retos resueltos", "Intentos", "% aciertos", "Fase de mascota", "Estado", "Última actividad", "Motivos de alerta"])
        for r in build_student_rows(db, room, students):
            writer.writerow(
                [_csv_cell(r["name"]), r["points"], r["solved_count"], r["attempts"],
                 "" if r["pass_rate"] is None else r["pass_rate"], r["pet_stage"], r["status"],
                 r["last_seen_at"] or "", _csv_cell("; ".join(r["reasons"]))]
            )
    else:
        names = {u.id: u.name for u in students}
        writer.writerow(["Fecha (UTC)", "Estudiante", "Reto", "Lenguaje", "Resultado", "Pruebas superadas", "Tipo de error"])
        rows = (
            db.query(Attempt, Exercise)
            .join(Exercise, Exercise.id == Attempt.exercise_id)
            .filter(Attempt.user_id.in_(list(names) or [0]))
            .order_by(Attempt.created_at.desc())
            .limit(5000)
            .all()
        )
        for a, ex in rows:
            writer.writerow(
                [_iso(a.created_at), _csv_cell(names.get(a.user_id, "")), _csv_cell(ex.title), a.language,
                 "Correcto" if a.passed else "Fallido", f"{a.tests_passed}/{a.tests_total}", _csv_cell(a.error_type)]
            )

    # BOM para que Excel abra bien las tildes
    body = "﻿" + buffer.getvalue()
    safe_name = "".join(ch for ch in room.name if ch.isalnum() or ch in "-_ ").strip().replace(" ", "_") or "clase"
    return Response(
        content=body,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}_{kind}.csv"'},
    )


# ---------------------------------------------------------------------------
# Estado del tutor con IA (para diagnosticar claves, modelos y cupos)
# ---------------------------------------------------------------------------
@router.get("/tutor-status")
def tutor_status(teacher: User = Depends(teacher_user), db: Session = Depends(get_db)):
    since = datetime.now(timezone.utc) - timedelta(days=7)
    by_provider = dict(
        db.query(HintLog.provider, func.count(HintLog.id)).filter(HintLog.created_at >= since).group_by(HintLog.provider).all()
    )
    return {"providers": socratic_router.status(), "hints_last_7_days": by_provider}


# ---------------------------------------------------------------------------
# Datos de ejemplo (para presentar el panel sin estudiantes reales)
# ---------------------------------------------------------------------------
@router.get("/demo")
def demo_overview(teacher: User = Depends(teacher_user)):
    path = DATA_DIR / "simulated_data.json"
    data = json.loads(path.read_text(encoding="utf-8")).get("classroom_analytics", {}) if path.exists() else {}
    rows = []
    for s in data.get("students", []):
        rows.append(
            {
                "id": s["id"], "name": s["name"], "is_guest": False, "points": s["points"],
                "solved_count": s["completed_count"], "attempts": s["completed_count"] * 3,
                "pass_rate": 70 if s["status"] != "en_riesgo" else 22, "pet_stage": s["pet_stage"],
                "emotion": s["recent_emotion"], "last_seen_at": None, "status": s["status"],
                "reasons": ["3 intentos fallidos seguidos", "Nivel de frustración alto"] if s["status"] == "en_riesgo" else [],
            }
        )
    today = datetime.now(timezone.utc).date()
    series = [12, 18, 9, 22, 30, 14, 26]
    return {
        "demo": True,
        "classroom": {"id": 0, "name": "Clase de ejemplo", "join_code": "EJEMPLO", "archived": False,
                      "student_count": data.get("total_students_enrolled", len(rows)), "assignment_count": 0},
        "metrics": {"students": data.get("total_students_enrolled", len(rows)), "active_now": data.get("active_now", 0),
                    "average_points": data.get("group_average_points", 0),
                    "alerts": sum(1 for r in rows if r["status"] == "en_riesgo"), "success_rate": 68,
                    "assignment_completion": None},
        "students": rows,
        "alerts": [{"student_id": r["id"], "name": r["name"], "reasons": r["reasons"]} for r in rows if r["status"] == "en_riesgo"],
        "topic_errors": data.get("topic_error_heatmap", {}),
        "hardest_exercises": [
            {"exercise_id": "ej-06", "title": "Suma de Elementos en una Lista", "language": "python", "attempts": 31, "students": 5, "fail_rate": 61},
            {"exercise_id": "ej-04", "title": "Control de Semáforo", "language": "python", "attempts": 24, "students": 5, "fail_rate": 46},
        ],
        "activity": [
            {"date": (today - timedelta(days=6 - i)).isoformat(), "attempts": v, "passed": round(v * 0.6)}
            for i, v in enumerate(series)
        ],
    }
