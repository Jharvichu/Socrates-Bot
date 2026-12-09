from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from config import DATABASE_URL, DATA_DIR

_is_sqlite = DATABASE_URL.startswith("sqlite")
if _is_sqlite:
    DATA_DIR.mkdir(parents=True, exist_ok=True)

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    connect_args={"check_same_thread": False} if _is_sqlite else {},
)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


# Dependencia de FastAPI: una sesion de base de datos por peticion
def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db():
    # Importar los modelos registra las tablas en Base.metadata
    from app import models  # noqa: F401

    Base.metadata.create_all(bind=engine)
    ensure_schema()


def ensure_schema():
    """Migracion ligera: agrega las columnas nuevas a tablas que ya existian.

    create_all solo crea tablas faltantes; si en una version nueva se agrega una columna a una
    tabla existente, esta funcion la crea con ALTER TABLE para no perder los datos guardados.
    Las columnas nuevas deben ser opcionales o tener server_default.
    """
    inspector = inspect(engine)
    existing_tables = set(inspector.get_table_names())
    with engine.begin() as conn:
        for table in Base.metadata.sorted_tables:
            if table.name not in existing_tables:
                continue
            present = {col["name"] for col in inspector.get_columns(table.name)}
            for column in table.columns:
                if column.name in present:
                    continue
                col_type = column.type.compile(dialect=engine.dialect)
                ddl = f'ALTER TABLE "{table.name}" ADD COLUMN "{column.name}" {col_type}'
                if column.server_default is not None:
                    ddl += f" DEFAULT {column.server_default.arg.text if hasattr(column.server_default.arg, 'text') else repr(column.server_default.arg)}"
                conn.execute(text(ddl))
