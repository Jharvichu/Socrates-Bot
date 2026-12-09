from datetime import datetime, timedelta, timezone

from tests.conftest import register

CODE = "docente-test"


def teacher_and_student(make_client, tag):
    teacher = make_client()
    assert register(teacher, f"prof-{tag}@example.com", role="teacher", code=CODE, name=f"Prof {tag}").status_code == 200
    room = teacher.post("/api/teacher/classrooms", json={"name": f"Clase {tag}"}).json()
    student = make_client()
    assert register(student, f"alu-{tag}@example.com", name=f"Alumno {tag}").status_code == 200
    joined = student.post("/api/classrooms/join", json={"code": room["join_code"]})
    assert joined.status_code == 200
    return teacher, student, room


def student_id(teacher, room):
    return teacher.get(f"/api/teacher/classrooms/{room['id']}/overview").json()["students"][0]["id"]


CUSTOM = {
    "language": "python",
    "title": "Doble de un número",
    "topic": "funciones",
    "difficulty": "Intermedio",
    "points": 30,
    "prompt": "Define doble(n) que devuelva el doble de n.",
    "initial_code": "# tu función aquí\n",
    "solution_code": "def doble(n):\n    return n * 2\n",
    "tests": [
        {"name": "doble(4) es 8", "type": "stdout_equals", "expected": "8", "last_line": True, "append": "print(doble(4))"},
        {"name": "usa def", "type": "code_regex", "pattern": "def\\s+doble", "flags": "m"},
    ],
}


# ------------------------------------------------------------------ clases
def test_class_code_and_joining(make_client):
    teacher, student, room = teacher_and_student(make_client, "a")
    assert len(room["join_code"]) == 6
    assert student.post("/api/classrooms/join", json={"code": "ZZZZZZ"}).status_code == 404
    again = student.post("/api/classrooms/join", json={"code": room["join_code"].lower()})
    assert again.json()["already_member"] is True
    assert teacher.post("/api/classrooms/join", json={"code": room["join_code"]}).status_code == 403
    mine = student.get("/api/classrooms/mine").json()["classrooms"]
    assert mine[0]["name"] == "Clase a" and mine[0]["teacher_name"] == "Prof a"


def test_teachers_cannot_see_each_others_classes(make_client):
    teacher, _student, room = teacher_and_student(make_client, "b")
    other = make_client()
    register(other, "prof-otro@example.com", role="teacher", code=CODE)
    assert other.get(f"/api/teacher/classrooms/{room['id']}/overview").status_code == 404
    assert other.patch(f"/api/teacher/classrooms/{room['id']}", json={"archived": True}).status_code == 404
    assert other.get("/api/teacher/classrooms").json()["classrooms"] == []


def test_regenerate_and_archive(make_client):
    teacher, student, room = teacher_and_student(make_client, "c")
    new = teacher.patch(f"/api/teacher/classrooms/{room['id']}", json={"regenerate_code": True}).json()
    assert new["join_code"] != room["join_code"]
    teacher.patch(f"/api/teacher/classrooms/{room['id']}", json={"archived": True})
    assert student.get("/api/classrooms/mine").json()["classrooms"] == []
    other = make_client()
    register(other, "alu-late@example.com")
    assert other.post("/api/classrooms/join", json={"code": new["join_code"]}).status_code == 404


# ------------------------------------------------------------------ seguimiento
def test_overview_flags_students_at_risk(make_client):
    teacher, student, room = teacher_and_student(make_client, "d")
    ov = teacher.get(f"/api/teacher/classrooms/{room['id']}/overview").json()
    assert ov["students"][0]["status"] == "sin_actividad"

    for _ in range(3):
        student.post("/api/attempts", json={"exercise_id": "ej-03", "passed": False, "tests_total": 4})
    student.post("/api/attempts", json={"exercise_id": "ej-01", "passed": True, "tests_total": 3, "tests_passed": 3})

    ov = teacher.get(f"/api/teacher/classrooms/{room['id']}/overview").json()
    row = ov["students"][0]
    assert row["attempts"] == 4 and row["points"] == 15
    # El ultimo intento fue correcto: se reinician los fallos seguidos, pero la frustracion sigue alta
    assert ov["metrics"]["success_rate"] == 25
    assert ov["topic_errors"]["condicionales"] == 3
    assert ov["hardest_exercises"][0]["exercise_id"] == "ej-03"
    assert ov["hardest_exercises"][0]["fail_rate"] == 100
    assert len(ov["activity"]) == 7 and ov["activity"][-1]["attempts"] == 4

    for _ in range(3):
        student.post("/api/attempts", json={"exercise_id": "ej-04", "passed": False})
    ov = teacher.get(f"/api/teacher/classrooms/{room['id']}/overview").json()
    assert ov["students"][0]["status"] == "en_riesgo"
    assert ov["metrics"]["alerts"] == 1
    assert any("fallidos seguidos" in r for r in ov["alerts"][0]["reasons"])


def test_student_detail_and_attempt_code(make_client):
    teacher, student, room = teacher_and_student(make_client, "e")
    student.post("/api/attempts", json={"exercise_id": "ej-01", "passed": True, "code": "print('hola')"})
    sid = student_id(teacher, room)
    detail = teacher.get(f"/api/teacher/classrooms/{room['id']}/students/{sid}").json()
    assert detail["solved"][0]["id"] == "ej-01"
    attempt = detail["attempts"][0]
    code = teacher.get(f"/api/teacher/classrooms/{room['id']}/students/{sid}/attempts/{attempt['id']}").json()
    assert code["code"] == "print('hola')"
    assert teacher.get(f"/api/teacher/classrooms/{room['id']}/students/99999").status_code == 404


# ------------------------------------------------------------------ tareas
def test_assignments_and_due_dates(make_client):
    teacher, student, room = teacher_and_student(make_client, "f")
    past = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
    future = (datetime.now(timezone.utc) + timedelta(days=3)).isoformat()
    assert teacher.post(f"/api/teacher/classrooms/{room['id']}/assignments", json={"exercise_id": "ej-05", "due_at": past}).status_code == 201
    teacher.post(f"/api/teacher/classrooms/{room['id']}/assignments", json={"exercise_id": "js-01", "due_at": future})
    assert teacher.post(f"/api/teacher/classrooms/{room['id']}/assignments", json={"exercise_id": "nope"}).status_code == 404

    tasks = student.get("/api/assignments/mine").json()["assignments"]
    by_id = {t["exercise_id"]: t for t in tasks}
    assert by_id["ej-05"]["overdue"] is True and by_id["js-01"]["overdue"] is False
    assert student.get("/api/classrooms/mine").json()["classrooms"][0]["pending_assignments"] == 2

    student.post("/api/attempts", json={"exercise_id": "ej-05", "passed": True})
    listing = teacher.get(f"/api/teacher/classrooms/{room['id']}/assignments").json()["assignments"]
    assert {a["exercise_id"]: a["completed"] for a in listing} == {"ej-05": 1, "js-01": 0}
    assert student.get("/api/assignments/mine").json()["assignments"][0]["exercise_id"] == "js-01"

    teacher.delete(f"/api/teacher/classrooms/{room['id']}/assignments/js-01")
    assert len(student.get("/api/assignments/mine").json()["assignments"]) == 1


# ------------------------------------------------------------------ retos propios
def test_custom_exercise_visibility_and_privacy(make_client):
    teacher, student, room = teacher_and_student(make_client, "g")
    created = teacher.post("/api/teacher/exercises", json=CUSTOM)
    assert created.status_code == 201
    ex = created.json()
    assert ex["solution_code"].startswith("def doble")

    # Sin asignar, el alumno ni lo ve ni puede enviar intentos
    listing = student.get("/api/exercises", params={"language": "python"}).json()["exercises"]
    assert all(e["id"] != ex["id"] for e in listing)
    assert student.post("/api/attempts", json={"exercise_id": ex["id"], "passed": True}).status_code == 404

    teacher.post(f"/api/teacher/classrooms/{room['id']}/assignments", json={"exercise_id": ex["id"]})
    listing = student.get("/api/exercises", params={"language": "python"}).json()["exercises"]
    mine = next(e for e in listing if e["id"] == ex["id"])
    assert mine["custom"] is True
    assert "solution_code" not in mine
    assert student.post("/api/attempts", json={"exercise_id": ex["id"], "passed": True}).json()["points_awarded"] == 30

    # Otro docente no puede tocarlo
    other = make_client()
    register(other, "prof-ajeno@example.com", role="teacher", code=CODE)
    assert other.put(f"/api/teacher/exercises/{ex['id']}", json=CUSTOM).status_code == 404
    assert other.delete(f"/api/teacher/exercises/{ex['id']}").status_code == 404

    # Con historial, borrar solo archiva el reto
    gone = teacher.delete(f"/api/teacher/exercises/{ex['id']}").json()
    assert gone["archived"] is True
    assert all(e["id"] != ex["id"] for e in student.get("/api/exercises", params={"language": "python"}).json()["exercises"])


def test_custom_exercise_validation(make_client):
    teacher = make_client()
    register(teacher, "prof-val@example.com", role="teacher", code=CODE)
    bad_topic = {**CUSTOM, "topic": "joins"}
    assert teacher.post("/api/teacher/exercises", json=bad_topic).status_code == 422
    no_pattern = {**CUSTOM, "tests": [{"name": "x", "type": "code_regex"}]}
    assert teacher.post("/api/teacher/exercises", json=no_pattern).status_code == 422
    bad_flags = {**CUSTOM, "tests": [{"name": "x", "type": "code_regex", "pattern": "a", "flags": "g"}]}
    assert teacher.post("/api/teacher/exercises", json=bad_flags).status_code == 422
    no_tests = {**CUSTOM, "tests": []}
    assert teacher.post("/api/teacher/exercises", json=no_tests).status_code == 422
    unknown_field = {**CUSTOM, "tests": [{"name": "x", "type": "code_regex", "pattern": "a", "evil": 1}]}
    assert teacher.post("/api/teacher/exercises", json=unknown_field).status_code == 422
    assert teacher.post("/api/teacher/exercises", json=CUSTOM).status_code == 201
    mine = teacher.get("/api/teacher/exercises", params={"scope": "mine"}).json()["exercises"]
    catalog = teacher.get("/api/teacher/exercises", params={"scope": "catalog"}).json()["exercises"]
    assert len(mine) == 1 and len(catalog) >= 25


def test_unused_custom_exercise_is_deleted(make_client):
    teacher = make_client()
    register(teacher, "prof-del@example.com", role="teacher", code=CODE)
    ex = teacher.post("/api/teacher/exercises", json=CUSTOM).json()
    assert teacher.delete(f"/api/teacher/exercises/{ex['id']}").json()["archived"] is False
    assert teacher.get("/api/teacher/exercises").json()["exercises"] == []


# ------------------------------------------------------------------ mensajes y codigo en vivo
def test_messages_flow(make_client):
    teacher, student, room = teacher_and_student(make_client, "h")
    sid = student_id(teacher, room)
    url = f"/api/teacher/classrooms/{room['id']}/students/{sid}/messages"
    assert teacher.post(url, json={"body": "   "}).status_code == 422
    assert teacher.post(url, json={"body": "Revisa el else", "kind": "hint"}).status_code == 201
    assert teacher.post(url, json={"body": "x", "kind": "otra"}).status_code == 422

    unread = student.get("/api/messages/unread").json()["messages"]
    assert unread[0]["body"] == "Revisa el else" and unread[0]["kind"] == "hint" and unread[0]["from"] == "Prof h"
    student.post("/api/messages/read", json={"ids": [m["id"] for m in unread]})
    assert student.get("/api/messages/unread").json()["messages"] == []


def test_live_snapshot_only_for_enrolled_students(make_client):
    teacher, student, room = teacher_and_student(make_client, "i")
    sid = student_id(teacher, room)
    assert student.put("/api/live/snapshot", json={"exercise_id": "ej-01", "code": "x = 1"}).json()["stored"] is True
    live = teacher.get(f"/api/teacher/classrooms/{room['id']}/students/{sid}/live").json()
    assert live["available"] is True and live["code"] == "x = 1" and live["exercise_title"]

    loner = make_client()
    register(loner, "solo@example.com")
    assert loner.put("/api/live/snapshot", json={"exercise_id": "ej-01", "code": "x"}).json()["stored"] is False

    student.delete(f"/api/classrooms/{room['id']}/membership")
    assert teacher.get(f"/api/teacher/classrooms/{room['id']}/students/{sid}/live").status_code == 404


def test_remove_student(make_client):
    teacher, student, room = teacher_and_student(make_client, "j")
    sid = student_id(teacher, room)
    assert teacher.delete(f"/api/teacher/classrooms/{room['id']}/students/{sid}").status_code == 200
    assert student.get("/api/classrooms/mine").json()["classrooms"] == []
    assert teacher.get(f"/api/teacher/classrooms/{room['id']}/overview").json()["students"] == []


# ------------------------------------------------------------------ reportes
def test_csv_exports_are_excel_safe(make_client):
    teacher = make_client()
    register(teacher, "prof-csv@example.com", role="teacher", code=CODE)
    room = teacher.post("/api/teacher/classrooms", json={"name": "Clase CSV"}).json()
    student = make_client()
    register(student, "evil@example.com", name="=HYPERLINK(\"http://x\")")
    student.post("/api/classrooms/join", json={"code": room["join_code"]})
    student.post("/api/attempts", json={"exercise_id": "ej-01", "passed": True, "tests_passed": 3, "tests_total": 3})

    r = teacher.get(f"/api/teacher/classrooms/{room['id']}/export.csv", params={"kind": "students"})
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert r.content.startswith("\ufeff".encode("utf-8"))
    text = r.content.decode("utf-8-sig")
    assert "'=HYPERLINK" in text and "\n=HYPERLINK" not in text
    attempts = teacher.get(f"/api/teacher/classrooms/{room['id']}/export.csv", params={"kind": "attempts"}).content.decode("utf-8-sig")
    assert "Correcto" in attempts and "3/3" in attempts


def test_demo_data(make_client):
    teacher = make_client()
    register(teacher, "prof-demo@example.com", role="teacher", code=CODE)
    demo = teacher.get("/api/teacher/demo").json()
    assert demo["demo"] is True and demo["students"] and len(demo["activity"]) == 7
