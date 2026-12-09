import json
import logging

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.languages import LANGUAGES
from app.models import Assignment, Classroom, Enrollment, Exercise, User
from config import EXERCISES_DIR

logger = logging.getLogger("socrates.exercises")


def seed_exercises(db: Session) -> int:
    """Sincroniza data/exercises/*.json con la tabla de ejercicios.

    Solo toca las filas que no fueron creadas por un docente (created_by nulo),
    de modo que editar un JSON y reiniciar el servidor actualiza el reto.
    """
    count = 0
    for language in LANGUAGES:
        path = EXERCISES_DIR / f"{language}.json"
        if not path.exists():
            continue
        try:
            items = json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            logger.exception("JSON invalido en %s", path)
            continue
        for item in items:
            row = db.get(Exercise, item["id"])
            if row and row.created_by is not None:
                continue
            if not row:
                row = Exercise(id=item["id"], language=language)
                db.add(row)
            row.language = language
            row.number = int(item.get("number", 0))
            row.title = item["title"]
            row.topic = item.get("topic", "")
            row.difficulty = item.get("difficulty", "Inicial")
            row.points = int(item.get("points", 15))
            row.prompt = item["prompt"]
            row.initial_code = item.get("initial_code", "")
            row.setup = item.get("setup", "")
            row.tests_json = json.dumps(item.get("tests", []), ensure_ascii=False)
            row.solution_concept = item.get("solution_concept", "")
            row.active = True
            count += 1
    db.commit()
    logger.info("Ejercicios sincronizados: %s", count)
    return count


def assigned_exercise_ids(db: Session, user: User) -> set[str]:
    """Retos asignados al usuario por las clases (no archivadas) en las que esta inscrito."""
    rows = (
        db.query(Assignment.exercise_id)
        .join(Enrollment, Enrollment.classroom_id == Assignment.classroom_id)
        .join(Classroom, Classroom.id == Assignment.classroom_id)
        .filter(Enrollment.user_id == user.id, Classroom.archived.is_(False))
        .all()
    )
    return {r[0] for r in rows}


def list_exercises(db: Session, language: str, user: User) -> list[dict]:
    """Retos del catalogo, mas los retos propios de docentes que le asignaron al alumno."""
    visible = or_(Exercise.created_by.is_(None), Exercise.created_by == user.id)
    assigned = assigned_exercise_ids(db, user)
    if assigned:
        visible = or_(visible, Exercise.id.in_(assigned))
    rows = (
        db.query(Exercise)
        .filter(Exercise.language == language, Exercise.active.is_(True), visible)
        .order_by(Exercise.number, Exercise.id)
        .all()
    )
    return [row.to_dict() for row in rows]


def can_access_exercise(db: Session, user: User, exercise: Exercise) -> bool:
    if not exercise.active:
        return False
    if exercise.created_by is None or exercise.created_by == user.id:
        return True
    return exercise.id in assigned_exercise_ids(db, user)
