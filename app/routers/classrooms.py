from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import live
from app.auth import current_user
from app.db import get_db
from app.exercises import can_access_exercise
from app.models import Assignment, Attempt, Classroom, Enrollment, Exercise, Message, User
from app.user_profile import UserProfileManager

# Lado del estudiante: unirse a clases, ver tareas, recibir mensajes del docente
router = APIRouter(prefix="/api", tags=["classrooms"])


class JoinRequest(BaseModel):
    code: str = Field(min_length=3, max_length=12)


class SnapshotRequest(BaseModel):
    exercise_id: str = Field(max_length=40)
    code: str = Field(default="", max_length=20000)


class ReadRequest(BaseModel):
    ids: list[int] = Field(default_factory=list, max_length=100)


def _aware(dt):
    return dt if dt is None or dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def enrolled_classrooms(db: Session, user: User) -> list[Classroom]:
    return (
        db.query(Classroom)
        .join(Enrollment, Enrollment.classroom_id == Classroom.id)
        .filter(Enrollment.user_id == user.id, Classroom.archived.is_(False))
        .order_by(Classroom.name)
        .all()
    )


@router.get("/classrooms/mine")
def my_classrooms(user: User = Depends(current_user), db: Session = Depends(get_db)):
    solved = set(UserProfileManager(db).load_profile(user)["progress"]["exercises_solved"])
    result = []
    for room in enrolled_classrooms(db, user):
        teacher = db.get(User, room.teacher_id)
        assigned = db.query(Assignment.exercise_id).filter(Assignment.classroom_id == room.id).all()
        pending = sum(1 for (eid,) in assigned if eid not in solved)
        result.append(
            {"id": room.id, "name": room.name, "teacher_name": teacher.name if teacher else "", "pending_assignments": pending}
        )
    return {"classrooms": result}


@router.post("/classrooms/join")
def join_classroom(payload: JoinRequest, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if user.role != "student":
        raise HTTPException(status_code=403, detail="Las cuentas de docente crean clases, no se unen a ellas")
    code = payload.code.strip().upper()
    room = db.query(Classroom).filter(Classroom.join_code == code, Classroom.archived.is_(False)).first()
    if not room:
        raise HTTPException(status_code=404, detail="No encontramos una clase con ese código")
    exists = db.query(Enrollment).filter_by(classroom_id=room.id, user_id=user.id).first()
    if not exists:
        db.add(Enrollment(classroom_id=room.id, user_id=user.id))
        db.commit()
    return {"id": room.id, "name": room.name, "already_member": bool(exists)}


@router.delete("/classrooms/{classroom_id}/membership")
def leave_classroom(classroom_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    row = db.query(Enrollment).filter_by(classroom_id=classroom_id, user_id=user.id).first()
    if not row:
        raise HTTPException(status_code=404, detail="No perteneces a esa clase")
    db.delete(row)
    db.commit()
    live.clear(user.id)
    return {"ok": True}


@router.get("/assignments/mine")
def my_assignments(user: User = Depends(current_user), db: Session = Depends(get_db)):
    solved = set(UserProfileManager(db).load_profile(user)["progress"]["exercises_solved"])
    rows = (
        db.query(Assignment, Classroom, Exercise)
        .join(Classroom, Classroom.id == Assignment.classroom_id)
        .join(Enrollment, Enrollment.classroom_id == Classroom.id)
        .join(Exercise, Exercise.id == Assignment.exercise_id)
        .filter(Enrollment.user_id == user.id, Classroom.archived.is_(False), Exercise.active.is_(True))
        .all()
    )
    now = datetime.now(timezone.utc)
    items = []
    for assignment, room, exercise in rows:
        due = _aware(assignment.due_at)
        items.append(
            {
                "exercise_id": exercise.id,
                "title": exercise.title,
                "language": exercise.language,
                "points": exercise.points,
                "classroom": room.name,
                "due_at": due.isoformat() if due else None,
                "overdue": bool(due and due < now and exercise.id not in solved),
                "solved": exercise.id in solved,
            }
        )
    # Primero lo pendiente con fecha mas cercana
    items.sort(key=lambda i: (i["solved"], i["due_at"] is None, i["due_at"] or ""))
    return {"assignments": items}


# Instantanea del editor: solo se guarda si el alumno pertenece a una clase activa
@router.put("/live/snapshot")
def live_snapshot(payload: SnapshotRequest, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if user.role != "student" or not enrolled_classrooms(db, user):
        return {"stored": False}
    exercise = db.get(Exercise, payload.exercise_id)
    if not exercise or not can_access_exercise(db, user, exercise):
        return {"stored": False}
    live.put(user.id, exercise.id, exercise.language, payload.code)
    return {"stored": True}


@router.get("/messages/unread")
def unread_messages(user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = (
        db.query(Message)
        .filter(Message.to_user_id == user.id, Message.read_at.is_(None))
        .order_by(Message.created_at)
        .limit(20)
        .all()
    )
    out = []
    for m in rows:
        sender = db.get(User, m.from_user_id)
        out.append({"id": m.id, "from": sender.name if sender else "Docente", "kind": m.kind, "body": m.body})
    return {"messages": out}


@router.post("/messages/read")
def mark_read(payload: ReadRequest, user: User = Depends(current_user), db: Session = Depends(get_db)):
    now = datetime.now(timezone.utc)
    for m in db.query(Message).filter(Message.to_user_id == user.id, Message.id.in_(payload.ids)).all():
        m.read_at = now
    db.commit()
    return {"ok": True}
