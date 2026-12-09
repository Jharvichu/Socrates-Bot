import pytest

from tests.conftest import register


def join(client, tag, room="sala-7"):
    register(client, f"{tag}@example.com", name=f"Persona {tag}")
    ws = client.websocket_connect(f"/ws/room/{room}")
    return ws


def test_chat_code_and_language_flow(make_client):
    a, b = make_client(), make_client()
    with join(a, "ra", "sala-7") as wa, join(b, "rb", "sala-7") as wb:
        wel_a = wa.receive_json()
        assert wel_a["type"] == "welcome" and wel_a["language"] == "python" and wel_a["chat"] == []
        wel_b = wb.receive_json()
        assert wel_b["code"] == wel_a["code"]
        assert wa.receive_json()["type"] == "member_joined"

        # Chat: lo recibe tambien quien lo envia
        wa.send_json({"type": "chat", "text": "  Hola equipo  "})
        for w in (wa, wb):
            msg = w.receive_json()
            assert msg["type"] == "chat" and msg["text"] == "Hola equipo" and msg["name"] == "Persona ra"

        # Codigo: solo lo reciben los demas
        wb.send_json({"type": "code_change", "code": "print(1)"})
        upd = wa.receive_json()
        assert upd["type"] == "code_update" and upd["code"] == "print(1)" and upd["by"] == "Persona rb"

        # Cambiar de lenguaje conserva el codigo ya escrito
        wa.send_json({"type": "set_language", "language": "javascript"})
        for w in (wa, wb):
            ch = w.receive_json()
            assert ch["type"] == "language_changed" and ch["language"] == "javascript" and ch["code"] == "print(1)"

        # Salida compartida con limite de tamano
        wb.send_json({"type": "run_result", "ok": True, "stdout": "x" * 9000, "stderr": "", "ms": 12})
        for w in (wa, wb):
            out = w.receive_json()
            assert out["type"] == "run_output" and len(out["stdout"]) == 4000 and out["by"] == "Persona rb"

    # Quien entra despues recibe historial, lenguaje y ultima salida
    c = make_client()
    with join(c, "rc", "sala-7") as wc:
        wel = wc.receive_json()
        assert wel["chat"][0]["text"] == "Hola equipo"
        assert wel["language"] == "javascript" and wel["last_run"]["ok"] is True


def test_starter_template_follows_language(make_client):
    a = make_client()
    with join(a, "rd", "sala-8") as wa:
        wa.receive_json()
        wa.send_json({"type": "set_language", "language": "sql"})
        ch = wa.receive_json()
        assert ch["language"] == "sql" and ch["code"].startswith("--") and "CREATE TABLE" in ch["setup"]


def test_invalid_input_is_ignored_and_chat_is_rate_limited(make_client):
    a = make_client()
    with join(a, "re", "sala-6") as wa:
        wa.receive_json()
        wa.send_text("esto no es json")
        wa.send_json([1, 2, 3])
        wa.send_json({"type": "set_language", "language": "cobol"})
        wa.send_json({"type": "chat", "text": "   "})
        for i in range(6):
            wa.send_json({"type": "chat", "text": f"m{i}"})
            assert wa.receive_json()["text"] == f"m{i}"
        wa.send_json({"type": "chat", "text": "uno mas"})
        assert wa.receive_json()["type"] == "notice"


def test_bad_room_id_is_rejected(make_client):
    a = make_client()
    register(a, "rf@example.com")
    with pytest.raises(Exception):
        with a.websocket_connect("/ws/room/../../etc"):
            pass
    with pytest.raises(Exception):
        with a.websocket_connect("/ws/room/mi-sala"):
            pass
