import os
import tempfile
from pathlib import Path

# La configuracion se lee al importar: se fija antes de cargar la aplicacion
_tmp = tempfile.mkdtemp(prefix="socrates-tests-")
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_tmp, 'test.db').as_posix()}"
os.environ["TEACHER_INVITE_CODE"] = "docente-test"
os.environ["GROQ_API_KEY"] = ""
os.environ["APP_ENV"] = "test"

import pytest
from fastapi.testclient import TestClient

from main import app


@pytest.fixture()
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture()
def guest(client):
    r = client.post("/api/auth/guest")
    assert r.status_code == 200
    return client


def register(client, email, role="student", code="", name="Persona Prueba", password="clave-segura-1"):
    return client.post(
        "/api/auth/register",
        json={"name": name, "email": email, "password": password, "role": role, "invite_code": code},
    )


@pytest.fixture()
def make_client():
    """Crea varios clientes con cookies independientes (docente, alumno, otro docente...)."""
    opened = []

    def _make():
        c = TestClient(app)
        c.__enter__()
        opened.append(c)
        return c

    yield _make
    for c in opened:
        c.__exit__(None, None, None)


@pytest.fixture(autouse=True)
def _reset_rate_limits():
    """Cada prueba parte sin intentos acumulados en los limitadores de abuso."""
    from app.auth import hint_limiter, login_limiter

    login_limiter._hits.clear()
    hint_limiter._hits.clear()
    yield
