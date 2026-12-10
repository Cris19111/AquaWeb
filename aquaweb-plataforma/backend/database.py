"""Gestión de conexión SQLAlchemy 2.0 para PostgreSQL 16/17 (Supabase) con fallback SQLite."""

from __future__ import annotations

from collections.abc import Generator
import logging
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from backend.config import settings

logger = logging.getLogger("aquaweb.database")


class Base(DeclarativeBase):
    """Base declarativa SQLAlchemy 2.0."""


def create_db_engine(database_url: str | None = None) -> Engine:
    url = database_url or settings.database_url
    connect_args: dict = {}
    if url.startswith("sqlite"):
        connect_args = {"check_same_thread": False}
    else:
        connect_args = {"connect_timeout": settings.db_connect_timeout_seg}
    return create_engine(
        url,
        pool_pre_ping=True,
        connect_args=connect_args,
    )


engine: Engine = create_db_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
_active_db_engine_name: str = "sqlite" if settings.database_url.startswith("sqlite") else "postgresql"


def get_active_db_engine_name() -> str:
    """Retorna el motor activo: 'postgresql', 'sqlite' o 'sqlite_fallback'."""
    return _active_db_engine_name


def init_active_engine(database_url: str | None = None) -> tuple[Engine, sessionmaker, str]:
    """Inicializa el engine principal o conmuta automáticamente a SQLite local si falla."""
    global engine, _active_db_engine_name

    target_url = database_url or settings.database_url
    candidate = create_db_engine(target_url)
    if check_db_connection(candidate):
        engine = candidate
        SessionLocal.configure(bind=engine)
        _active_db_engine_name = "sqlite" if target_url.startswith("sqlite") else "postgresql"
        return engine, SessionLocal, _active_db_engine_name

    candidate.dispose()
    if settings.allow_sqlite_fallback and not target_url.startswith("sqlite"):
        settings.sqlite_path.parent.mkdir(parents=True, exist_ok=True)
        fallback_engine = create_db_engine(settings.sqlite_fallback_url)
        engine = fallback_engine
        SessionLocal.configure(bind=engine)
        _active_db_engine_name = "sqlite_fallback"
        logger.warning(
            "PostgreSQL no accesible; conmutando automáticamente a SQLite local (%s).",
            settings.sqlite_path,
        )
        return engine, SessionLocal, _active_db_engine_name

    _active_db_engine_name = "postgresql_unavailable"
    return engine, SessionLocal, _active_db_engine_name


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def check_db_connection(target_engine: Engine | None = None) -> bool:
    eng = target_engine or engine
    try:
        with eng.connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False
