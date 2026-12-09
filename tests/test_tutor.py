import pytest

from app.routers.learning import socratic_router
from app.socratic_tutor import OpenAICompatProvider, ProviderError
from tests.conftest import register

GOOD = "¿Qué valor tiene la variable edad justo antes del if? Piensa qué condición necesitas comparar."


class Fake(OpenAICompatProvider):
    """Proveedor falso: responde con lo que se le programe, sin red."""

    def __init__(self, name, replies):
        super().__init__(name, "http://fake", "k" * 12, f"{name}-model")
        self.replies = list(replies)
        self.prompts = []

    def _post(self, payload, timeout):
        self.prompts.append(payload["messages"])
        item = self.replies.pop(0) if self.replies else GOOD
        if isinstance(item, Exception):
            raise item
        return {"choices": [{"message": {"content": item}}]}


@pytest.fixture()
def chain(monkeypatch):
    def install(*providers):
        monkeypatch.setattr(socratic_router, "providers", list(providers))
        return providers
    return install


def hint(client, **extra):
    body = {"exercise_id": "ej-03", "user_code": "edad = 15\nprint('x')", "execution_output": "", **extra}
    r = client.post("/api/socratic-hint", json=body)
    assert r.status_code == 200
    return r.json()


def test_chain_falls_over_and_cools_down(guest, chain):
    a, b = chain(Fake("groq", [ProviderError("HTTP 429", retry_after=120)]), Fake("gemini", [GOOD, GOOD]))
    first = hint(guest)
    assert first["provider"] == "gemini" and first["model"] == "gemini-model" and first["hint"] == GOOD
    assert a.cooldown_left() > 100  # Retry-After respetado
    hint(guest)
    assert len(a.prompts) == 1 and len(b.prompts) == 2  # groq en espera: no se vuelve a llamar
    status = {p["name"]: p for p in socratic_router.status()}
    assert status["groq"]["state"] == "en_espera" and status["gemini"]["ok"] == 2


def test_all_fail_uses_local_tutor(guest, chain):
    chain(Fake("groq", [RuntimeError("caido")]), Fake("gemini", [ProviderError("HTTP 500")]))
    r = hint(guest)
    assert r["provider"] == "fallback_failover" and r["model"] == "motor_socratico_local" and len(r["hint"]) > 20


def test_unconfigured_chain_is_local(guest, chain):
    chain(OpenAICompatProvider("groq", "http://x", "", "m"))
    assert hint(guest)["provider"] == "fallback_local"


def test_code_blocks_and_empty_answers_are_rejected(guest, chain):
    chain(Fake("groq", ["```python\nif edad > 18:\n    print('x')\n```"]), Fake("gemini", [f"```x```\n**{GOOD}**"]))
    r = hint(guest)
    assert r["provider"] == "gemini" and "```" not in r["hint"] and "*" not in r["hint"]


def test_hint_levels_escalate_and_reset_after_solving(guest, chain):
    (p,) = chain(Fake("groq", []))
    levels = [hint(guest)["level"] for _ in range(5)]
    assert levels == [1, 2, 3, 4, 4]
    system = p.prompts[2][0]["content"]
    assert "Nivel 3 de 4" in system
    # La tercera pista recibe las dos anteriores para no repetirlas
    assert GOOD in p.prompts[2][1]["content"]
    guest.post("/api/attempts", json={"exercise_id": "ej-03", "passed": True, "tests_total": 4, "tests_passed": 4})
    assert hint(guest)["level"] == 1


def test_student_question_and_weak_topics_reach_the_prompt(guest, chain):
    (p,) = chain(Fake("groq", []))
    for _ in range(2):
        guest.post("/api/attempts", json={"exercise_id": "ej-03", "passed": False})
    hint(guest, question="¿Qué es un else?")
    user_prompt = p.prompts[0][1]["content"]
    assert "¿Qué es un else?" in user_prompt and "condicionales" in user_prompt
    assert "<codigo_estudiante>" in user_prompt


def test_local_tutor_does_not_repeat_itself(guest, chain):
    chain()  # sin proveedores
    seen = {hint(guest)["hint"] for _ in range(4)}
    assert len(seen) >= 3


def test_solution_leak_is_rejected_for_custom_exercises(make_client, chain):
    teacher = make_client()
    register(teacher, "t-leak@example.com", role="teacher", code="docente-test")
    solution = "def doble(n):\n    resultado = n * 2\n    return resultado\nprint(doble(4))\n"
    ex = teacher.post("/api/teacher/exercises", json={
        "language": "python", "title": "Doble", "topic": "funciones", "prompt": "Duplica un numero",
        "solution_code": solution, "tests": [{"name": "t", "type": "stdout_equals", "expected": "8"}],
    }).json()
    leak = "Escribe def doble(n): resultado = n * 2 return resultado y luego print(doble(4)) para terminar."
    chain(Fake("groq", [leak]), Fake("gemini", [GOOD]))
    r = teacher.post("/api/socratic-hint", json={"exercise_id": ex["id"], "user_code": "x"}).json()
    assert r["provider"] == "gemini"


def test_hints_are_logged_and_visible_to_the_teacher(make_client, chain):
    chain(Fake("groq", []))
    teacher = make_client()
    register(teacher, "t-log@example.com", role="teacher", code="docente-test")
    room = teacher.post("/api/teacher/classrooms", json={"name": "Clase tutor"}).json()
    student = make_client()
    register(student, "s-log@example.com", name="Alumna Log")
    student.post("/api/classrooms/join", json={"code": room["join_code"]})
    hint(student)
    hint(student, question="¿Y si la edad es 18?")
    sid = teacher.get(f"/api/teacher/classrooms/{room['id']}/overview").json()["students"][0]["id"]
    detail = teacher.get(f"/api/teacher/classrooms/{room['id']}/students/{sid}").json()
    assert detail["hints"]["total"] == 2
    assert detail["hints"]["recent"][0]["question"] == "¿Y si la edad es 18?" and detail["hints"]["recent"][0]["level"] == 2
    status = teacher.get("/api/teacher/tutor-status").json()
    assert status["hints_last_7_days"].get("groq", 0) >= 2
    assert all("key" not in str(p).lower() for p in status["providers"])
    assert student.get("/api/teacher/tutor-status").status_code == 403


def test_rate_limit_skips_remote(guest, chain, monkeypatch):
    (p,) = chain(Fake("groq", []))
    monkeypatch.setattr("app.routers.learning.HINT_LIMIT_PER_HOUR", 1)
    assert hint(guest)["provider"] == "groq"
    assert hint(guest)["provider"] == "fallback_limit" and len(p.prompts) == 1
