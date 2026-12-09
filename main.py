import logging
from contextlib import asynccontextmanager
from urllib.parse import urlparse

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from app.auth import user_from_token
from app.db import SessionLocal, init_db
from app.exercises import seed_exercises
from app.rooms_manager import RoomManager
from app.routers import auth as auth_router
from app.routers import classrooms as classrooms_router
from app.routers import learning as learning_router
from app.routers import teacher as teacher_router
from app.user_profile import UserProfileManager
from config import APP_HOST, APP_PORT, LOG_LEVEL, SESSION_COOKIE_NAME, STATIC_DIR, TEMPLATES_DIR

logging.basicConfig(level=LOG_LEVEL, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger("socrates")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Crea las tablas y sincroniza los retos de data/exercises al arrancar
    init_db()
    with SessionLocal() as db:
        seed_exercises(db)
    yield


# Inicializacion de la aplicacion FastAPI
app = FastAPI(title="Socrates Bot", version="1.0.0", lifespan=lifespan)

app.add_middleware(GZipMiddleware, minimum_size=800)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    h = response.headers
    h.setdefault("X-Content-Type-Options", "nosniff")
    h.setdefault("X-Frame-Options", "DENY")
    h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    # El microfono solo se permite a la propia app (dictado y comandos de voz)
    h.setdefault("Permissions-Policy", "microphone=(self), camera=(), geolocation=()")
    path = request.url.path
    if path.startswith("/static/") and "Cache-Control" not in h:
        # Los estaticos cambian poco; sw.js debe revalidarse siempre para que lleguen las actualizaciones
        h["Cache-Control"] = "no-cache" if path.endswith(("sw.js", ".html")) else "public, max-age=3600"
        if path.endswith("sw.js"):
            h["Service-Worker-Allowed"] = "/"
    elif path.startswith("/api/"):
        h.setdefault("Cache-Control", "no-store")
    return response


# Montaje de archivos estaticos y plantillas
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
templates = Jinja2Templates(directory=str(TEMPLATES_DIR))

room_manager = RoomManager()

app.include_router(auth_router.router)
app.include_router(learning_router.router)
app.include_router(classrooms_router.router)
app.include_router(teacher_router.router)


# Ruta principal de la interfaz web PWA
@app.get("/", response_class=HTMLResponse)
async def serve_index(request: Request):
    return templates.TemplateResponse(request=request, name="index.html")


# Comprobacion de salud para el hosting (Render, Docker, etc.)
@app.get("/healthz")
async def healthz():
    return {"status": "ok"}


# Ruta para el icono de favoritos del navegador
@app.get("/favicon.ico")
async def favicon():
    icon_path = STATIC_DIR / "img" / "mascota" / "aprendiz.png"
    if icon_path.exists():
        return FileResponse(icon_path)
    return JSONResponse(status_code=204, content={})


def _same_origin(websocket: WebSocket) -> bool:
    # Evita que otras paginas abran la sala usando la sesion del usuario
    origin = websocket.headers.get("origin")
    if not origin:
        return True
    return urlparse(origin).netloc == websocket.headers.get("host", "")


# Endpoint WebSocket para salas colaborativas en tiempo real
@app.websocket("/ws/room/{room_id}")
async def room_websocket(websocket: WebSocket, room_id: str):
    if not _same_origin(websocket):
        await websocket.close(code=4403)
        return
    if not room_manager.valid_room(room_id):
        await websocket.close(code=4404)
        return
    if room_manager.is_full(room_id):
        await websocket.close(code=4409)
        return

    # La identidad sale de la cookie de sesion: nombre, rol y fase de mascota reales
    with SessionLocal() as db:
        user = user_from_token(db, websocket.cookies.get(SESSION_COOKIE_NAME))
        if not user:
            await websocket.close(code=4401)
            return
        profile = UserProfileManager(db).load_profile(user)
        name = user.name
        role = "docente" if user.role == "teacher" else "estudiante"
        pet_stage = profile.get("pet_stage", "huevo")

    member = await room_manager.connect(room_id, websocket, pet_stage, name=name, role=role)
    try:
        while True:
            try:
                data = await websocket.receive_json()
            except ValueError:
                continue  # mensaje que no es JSON: se ignora
            if isinstance(data, dict):
                await room_manager.handle(room_id, member, websocket, data)
    except WebSocketDisconnect:
        pass
    except Exception:
        logger.exception("Error en la sala %s", room_id)
    finally:
        await room_manager.disconnect(room_id, member["id"])


# Ejecucion directa del servidor
if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host=APP_HOST, port=APP_PORT, reload=True)
