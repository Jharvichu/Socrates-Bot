import os
from pathlib import Path
from dotenv import load_dotenv

# Carga variables desde el archivo .env si existe
env_path = Path(__file__).resolve().parent / ".env"
load_dotenv(dotenv_path=env_path)

# Rutas base
BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
TEMPLATES_DIR = BASE_DIR / "templates"
DATA_DIR = BASE_DIR / "data"
EXERCISES_DIR = DATA_DIR / "exercises"
PET_IMG_DIR = STATIC_DIR / "img" / "mascota"


def _normalize_db_url(url: str) -> str:
    # Render, Neon y Supabase entregan "postgres://..." o "postgresql://...";
    # SQLAlchemy con psycopg 3 necesita el prefijo "postgresql+psycopg://"
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    return url


# ---------------------------------------------------------------------------
# Tutor con IA: cadena de proveedores gratuitos (se prueban en orden; si uno falla o se
# agota su cupo, se pasa al siguiente y, al final, al tutor local que no necesita internet).
# Los tres hablan el protocolo "chat completions" compatible con OpenAI.
# Los modelos gratuitos cambian con frecuencia: ajusta *_MODEL en el entorno sin tocar el codigo.
# ---------------------------------------------------------------------------
AI_PROVIDERS = [p.strip().lower() for p in os.getenv("AI_PROVIDERS", "groq,gemini,openrouter").split(",") if p.strip()]
AI_TIMEOUT_SECONDS = float(os.getenv("AI_TIMEOUT_SECONDS", "6"))
AI_TOTAL_BUDGET_SECONDS = float(os.getenv("AI_TOTAL_BUDGET_SECONDS", "12"))
AI_COOLDOWN_SECONDS = int(os.getenv("AI_COOLDOWN_SECONDS", "90"))
AI_MAX_TOKENS = int(os.getenv("AI_MAX_TOKENS", "220"))

GROQ_API_KEY = os.getenv("GROQ_API_KEY", "").strip()
GROQ_MODEL = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile").strip()
GROQ_API_URL = os.getenv("GROQ_API_URL", "https://api.groq.com/openai/v1/chat/completions")

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-flash-latest").strip()
GEMINI_API_URL = os.getenv("GEMINI_API_URL", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions")

OPENROUTER_API_KEY = os.getenv("OPENROUTER_API_KEY", "").strip()
# Sin modelo por defecto: elige uno con sufijo ":free" de https://openrouter.ai/models?q=free
OPENROUTER_MODEL = os.getenv("OPENROUTER_MODEL", "").strip()
OPENROUTER_API_URL = os.getenv("OPENROUTER_API_URL", "https://openrouter.ai/api/v1/chat/completions")

# Parametros del servidor (en Render/Heroku el puerto llega en la variable PORT)
APP_HOST = os.getenv("APP_HOST", "0.0.0.0")
APP_PORT = int(os.getenv("PORT") or os.getenv("APP_PORT", "8000"))
APP_ENV = os.getenv("APP_ENV", "development").strip().lower()
LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").strip().upper()

# Base de datos: SQLite local por defecto; Postgres en produccion mediante DATABASE_URL
DATABASE_URL = _normalize_db_url(
    os.getenv("DATABASE_URL", "").strip() or f"sqlite:///{(DATA_DIR / 'socrates.db').as_posix()}"
)

# Sesiones y cuentas
SESSION_COOKIE_NAME = "sid"
SESSION_DAYS = int(os.getenv("SESSION_DAYS", "14"))
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "true" if APP_ENV == "production" else "false").lower() == "true"
# Codigo de invitacion para crear cuentas de docente; si esta vacio, no se puede registrar docentes
TEACHER_INVITE_CODE = os.getenv("TEACHER_INVITE_CODE", "").strip()

# Limites de uso
HINT_LIMIT_PER_HOUR = int(os.getenv("HINT_LIMIT_PER_HOUR", "30"))
LOGIN_MAX_ATTEMPTS = int(os.getenv("LOGIN_MAX_ATTEMPTS", "8"))
LOGIN_WINDOW_SECONDS = int(os.getenv("LOGIN_WINDOW_SECONDS", "600"))
