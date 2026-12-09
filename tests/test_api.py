import json
from pathlib import Path

import pytest

from tests.conftest import register

EXERCISES_DIR = Path(__file__).resolve().parent.parent / "data" / "exercises"


# ------------------------------------------------------------------ datos de retos
@pytest.mark.parametrize("language", ["python", "javascript", "sql"])
def test_exercise_files_are_well_formed(language):
    items = json.loads((EXERCISES_DIR / f"{language}.json").read_text(encoding="utf-8"))
    assert len(items) >= 8
    valid = {"stdout_equals", "stdout_contains", "stdout_regex", "code_regex", "rows_equal"}
    ids = [i["id"] for i in items]
    assert len(ids) == len(set(ids))
    for item in items:
        assert item["language"] == language
        assert item["tests"], f"{item['id']} no tiene pruebas"
        for t in item["tests"]:
            assert t["type"] in valid
            assert t["name"]
        if language == "sql":
            assert "CREATE TABLE" in item["setup"]


# ------------------------------------------------------------------ autenticacion
def test_unauthenticated_requests_are_rejected(client):
    assert client.get("/api/profile").status_code == 401
    assert client.get("/api/exercises").status_code == 401
    assert client.get("/api/auth/me").json() == {"authenticated": False}


def test_register_login_logout_flow(client):
    r = register(client, "ana@example.com")
    assert r.status_code == 200
    assert r.json()["user"]["role"] == "student"
    assert client.get("/api/auth/me").json()["authenticated"] is True

    assert client.post("/api/auth/logout").status_code == 200
    assert client.get("/api/auth/me").json()["authenticated"] is False

    bad = client.post("/api/auth/login", json={"email": "ana@example.com", "password": "otra-clave-1"})
    assert bad.status_code == 401
    ok = client.post("/api/auth/login", json={"email": "ANA@example.com", "password": "clave-segura-1"})
    assert ok.status_code == 200


def test_register_validations(client):
    assert register(client, "no-es-correo").status_code == 422
    assert client.post(
        "/api/auth/register", json={"name": "Ana", "email": "a@b.co", "password": "corta"}
    ).status_code == 422
    assert register(client, "dup@example.com").status_code == 200
    client.post("/api/auth/logout")
    assert register(client, "dup@example.com").status_code == 409


def test_teacher_registration_requires_invite_code(client):
    assert register(client, "doc1@example.com", role="teacher").status_code == 403
    assert register(client, "doc1@example.com", role="teacher", code="incorrecto").status_code == 403
    r = register(client, "doc1@example.com", role="teacher", code="docente-test")
    assert r.status_code == 200 and r.json()["user"]["role"] == "teacher"


def test_guest_keeps_progress_when_creating_account(guest):
    guest.post("/api/attempts", json={"exercise_id": "ej-01", "passed": True, "tests_passed": 3, "tests_total": 3})
    before = guest.get("/api/profile").json()["progress"]["points"]
    assert before == 15
    r = register(guest, "convertido@example.com")
    assert r.status_code == 200
    assert r.json()["user"]["is_guest"] is False
    assert guest.get("/api/profile").json()["progress"]["points"] == 15


# ------------------------------------------------------------------ lenguajes y retos
def test_languages_and_exercises(guest):
    langs = guest.get("/api/languages").json()["languages"]
    assert {l["id"] for l in langs} == {"python", "javascript", "sql"}
    for lang in ("python", "javascript", "sql"):
        data = guest.get("/api/exercises", params={"language": lang}).json()
        assert len(data["exercises"]) == 8
        assert all(e["language"] == lang and e["tests"] for e in data["exercises"])
    assert guest.get("/api/exercises", params={"language": "cobol"}).status_code == 404


# ------------------------------------------------------------------ intentos y progreso
def test_passing_awards_points_once_and_evolves_pet(guest):
    r = guest.post("/api/attempts", json={"exercise_id": "ej-01", "passed": True, "tests_passed": 3, "tests_total": 3})
    body = r.json()
    assert body["first_solve"] is True and body["points_awarded"] == 15
    assert body["pet_state"]["stage_key"] == "huevo"

    again = guest.post("/api/attempts", json={"exercise_id": "ej-01", "passed": True}).json()
    assert again["first_solve"] is False and again["points_awarded"] == 0

    r = guest.post("/api/attempts", json={"exercise_id": "ej-02", "passed": True}).json()
    assert r["profile"]["progress"]["points"] == 30
    assert r["pet_state"]["stage_key"] == "aprendiz"


def test_failing_tracks_errors_by_topic_across_languages(guest):
    for _ in range(3):
        r = guest.post("/api/attempts", json={"exercise_id": "sql-03", "passed": False, "tests_total": 1}).json()
    prog = r["profile"]["progress"]
    assert prog["errors_by_topic"]["filtros"] == 3
    assert prog["consecutive_errors"] == 3
    assert r["profile"]["affective_state"]["inferred_emotion"] == "frustrado"
    assert guest.post("/api/attempts", json={"exercise_id": "nope", "passed": True}).status_code == 404


def test_language_preference_is_saved(guest):
    assert guest.post("/api/preferences", json={"language": "sql"}).json()["language"] == "sql"
    assert guest.get("/api/profile").json()["language"] == "sql"
    assert guest.post("/api/preferences", json={"language": "cobol"}).status_code == 404


# ------------------------------------------------------------------ tutor
@pytest.mark.parametrize(
    "exercise_id,output,expected",
    [
        ("ej-01", "NameError: name 'x' is not defined", "variable"),
        ("js-01", "ReferenceError: x is not defined", "declaraste"),
        ("sql-03", "no such column: ciudd", "columna"),
    ],
)
def test_tutor_hints_are_language_aware(guest, exercise_id, output, expected):
    r = guest.post("/api/socratic-hint", json={"exercise_id": exercise_id, "user_code": "x", "execution_output": output})
    assert r.status_code == 200
    body = r.json()
    assert body["provider"] == "fallback_local"
    assert expected in body["hint"].lower()


# ------------------------------------------------------------------ permisos de docente
def test_teacher_endpoints_are_teacher_only(client):
    register(client, "alumno@example.com", name="Alumno Real")
    assert client.get("/api/teacher/classrooms").status_code == 403
    assert client.get("/api/teacher/demo").status_code == 403


# ------------------------------------------------------------------ sala colaborativa
def test_room_requires_login_and_uses_account_name(client):
    with pytest.raises(Exception):
        with client.websocket_connect("/ws/room/sala-9"):
            pass

    register(client, "sala@example.com", name="Lucía Sala")
    with client.websocket_connect("/ws/room/sala-9") as ws:
        welcome = ws.receive_json()
        assert welcome["type"] == "welcome"
        assert welcome["member"]["name"] == "Lucía Sala"


def test_healthz(client):
    assert client.get("/healthz").json() == {"status": "ok"}


# ------------------------------------------------------------------ ajustes
def test_settings_are_saved_and_validated(guest):
    ok = guest.post("/api/accessibility", json={
        "profile_type": "visual",
        "settings": {"tts_speed": 1.25, "tts_volume": 0.5, "font_scale": 1.3, "editor_font_size": 18,
                     "auto_read_hints": False, "recognition_lang": "es-MX", "reduce_motion": True,
                     "desconocido": 1},
    })
    assert ok.status_code == 200
    acc = ok.json()["accessibility"]
    assert acc["tts_volume"] == 0.5 and acc["font_scale"] == 1.3 and acc["auto_read_hints"] is False
    assert "desconocido" not in acc
    # Persisten y llegan en /api/auth/me
    me = guest.get("/api/auth/me").json()["user"]["profile"]["accessibility"]
    assert me["editor_font_size"] == 18 and me["recognition_lang"] == "es-MX"

    for bad in (
        {"tts_speed": 9},
        {"tts_volume": -1},
        {"font_scale": 2.2},
        {"editor_font_size": 80},
        {"recognition_lang": "xx-XX"},
        {"tts_voice": "x" * 500},
    ):
        assert guest.post("/api/accessibility", json={"settings": bad}).status_code == 422
    assert guest.post("/api/accessibility", json={"profile_type": "hacker"}).status_code == 422
    # Un guardado parcial no borra lo anterior
    guest.post("/api/accessibility", json={"profile_type": "visual", "settings": {"earcons": False}})
    again = guest.get("/api/auth/me").json()["user"]["profile"]["accessibility"]
    assert again["earcons"] is False and again["font_scale"] == 1.3


def test_security_headers_and_static_assets(client):
    r = client.get("/healthz")
    assert r.headers["x-content-type-options"] == "nosniff" and r.headers["x-frame-options"] == "DENY"
    assert "microphone=(self)" in r.headers["permissions-policy"]
    assert client.get("/api/auth/me").headers["cache-control"] == "no-store"
    sw = client.get("/static/sw.js")
    assert sw.headers["cache-control"] == "no-cache"
    # Todos los recursos que precarga el service worker existen
    import re
    from pathlib import Path
    for path in re.findall(r'"(/static/[^"]+)"', Path("static/sw.js").read_text(encoding="utf-8")):
        assert client.get(path).status_code == 200, path
    assert client.get("/static/img/mascota/huevo.webp").headers["content-type"] == "image/webp"
