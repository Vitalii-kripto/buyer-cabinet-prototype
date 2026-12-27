"""Versioned HTTP API. All session mutations and events commit in one transaction."""
import hashlib
import logging
import re
import secrets
from datetime import timedelta, timezone
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import delete, func, insert, select, text, update
from sqlalchemy.exc import SQLAlchemyError

from .db import ConfigurationError, engine, history, sessions
from .domain import DomainError, NUMBER, STAGES, checked_bytes, load_order, snapshot, unavailable
from .schemas import Advance, CreateSession, Health, SessionCreated, Snapshot, Stage

app = FastAPI(title="Кабинет покупателя — учебный API", version="2.0", docs_url="/api/docs", redoc_url=None, openapi_url="/api/openapi.json")
log = logging.getLogger("buyer.api")
PREFIX = "/api/v1"
CAPACITY = 500
bearer = HTTPBearer(auto_error=False)
Credentials = Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]


def error_response(status, code, message):
    headers = {"Cache-Control": "no-store"}
    if status == 401:
        headers["WWW-Authenticate"] = "Bearer"
    return JSONResponse({"detail": {"code": code, "message": message}}, status_code=status, headers=headers)


@app.middleware("http")
async def no_store(request: Request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(DomainError)
async def domain_error(request, exc):
    return error_response(exc.status, exc.code, exc.message)


@app.exception_handler(SQLAlchemyError)
@app.exception_handler(ConfigurationError)
async def db_error(request, exc):
    log.warning("Database operation failed: %s", type(exc).__name__)
    error = unavailable()
    return error_response(error.status, error.code, error.message)


@app.exception_handler(RequestValidationError)
async def validation_error(request, exc):
    # Do not echo submitted values or unexpected arbitrary keys.
    return JSONResponse({"detail": [{"loc": ["request"], "msg": "Invalid request", "type": e["type"]} for e in exc.errors()]}, status_code=422, headers={"Cache-Control": "no-store"})


@app.exception_handler(Exception)
async def internal_error(request, exc):
    log.error("Unhandled API failure: %s", type(exc).__name__)
    return error_response(500, "INTERNAL_ERROR", "Внутренняя ошибка сервиса.")


def now(conn):
    return conn.scalar(select(func.clock_timestamp())).astimezone(timezone.utc)


def digest(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def denied():
    return DomainError(401, "INVALID_CAPABILITY", "Недействительный или истёкший доступ.")


def authorized(conn, session_id, credentials, *, write=False):
    if credentials is None or not re.fullmatch(r"[A-Za-z0-9_-]{43}", credentials.credentials):
        raise denied()
    try:
        sid = UUID(session_id)
    except (ValueError, AttributeError):
        raise denied() from None
    # Share-lock read snapshots, exclusive lock mutation: row and history are consistent.
    row = conn.execute(select(sessions).where(sessions.c.id == sid).with_for_update(read=not write)).mappings().one_or_none()
    if row is None:
        raise denied()
    h = digest(credentials.credentials)
    employee = secrets.compare_digest(h, row["employee_hash"])
    reader = secrets.compare_digest(h, row["reader_hash"])
    if not (employee or reader) or row["expires_at"] <= now(conn):
        raise denied()
    if write and not employee:
        raise DomainError(403, "READ_ONLY", "Доступ только для чтения.")
    return row


def session_snapshot(conn, row, order=None):
    events = conn.execute(select(history).where(history.c.session_id == row["id"]).order_by(history.c.revision)).mappings().all()
    # Reject inconsistent persistence instead of showing a fabricated history.
    if row["order_number"] != NUMBER or len(events) != row["revision"] + 1 or not events or events[-1]["stage"] != row["stage"]:
        raise unavailable()
    first = STAGES.index(events[0]["stage"])
    if first not in (0, 1) or any(e["revision"] != n or first + n >= len(STAGES) or e["stage"] != STAGES[first + n] for n, e in enumerate(events)):
        raise unavailable()
    return snapshot(order or load_order(conn), row["stage"], row, events)


def pdf_response(stage):
    if stage == "received":
        raise DomainError(409, "INVOICE_UNAVAILABLE", "Счёт пока недоступен.")
    content = checked_bytes("invoice-demo.pdf")
    if len(content) != 79481:
        raise unavailable()
    return Response(content, media_type="application/pdf", headers={"Content-Disposition": 'attachment; filename="invoice-demo.pdf"'})


@app.get(PREFIX + "/health", response_model=Health)
def health():
    with engine().connect() as conn:
        load_order(conn)
        # Verify that session/history schema is present, not just SELECT 1.
        conn.execute(select(sessions.c.id).limit(1))
        conn.execute(select(history.c.session_id).limit(1))
    return {"status": "ok", "database": "ok"}


@app.get(PREFIX + "/demo", response_model=Snapshot)
def demo(stage: Stage = "matching"):
    with engine().connect() as conn:
        return snapshot(load_order(conn), stage)


@app.get(PREFIX + "/demo/invoice", response_class=Response, responses={200: {"content": {"application/pdf": {}}}})
def demo_invoice(stage: Stage = "matching"):
    with engine().connect() as conn:
        load_order(conn)
        return pdf_response(stage)


@app.post(PREFIX + "/sessions", status_code=201, response_model=SessionCreated)
def create_session(body: CreateSession):
    with engine().begin() as conn:
        order = load_order(conn)
        # One transaction-level lock serializes admission and expiry cleanup across workers.
        conn.execute(text("SELECT pg_advisory_xact_lock(853933, 2)"))
        created = now(conn)
        conn.execute(delete(sessions).where(sessions.c.expires_at <= created))
        if conn.scalar(select(func.count()).select_from(sessions)) >= CAPACITY:
            raise DomainError(429, "SESSION_CAPACITY", "Лимит активных демонстраций достигнут.")
        reader_token, employee_token = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        while reader_token == employee_token:
            employee_token = secrets.token_urlsafe(32)
        row = conn.execute(insert(sessions).values(
            id=uuid4(), order_number=order["number"], reader_hash=digest(reader_token),
            employee_hash=digest(employee_token), stage=body.initialStage, revision=0,
            expires_at=created + timedelta(hours=24),
        ).returning(sessions)).mappings().one()
        conn.execute(insert(history).values(session_id=row["id"], revision=0, stage=row["stage"], at=created))
        result = SessionCreated.model_validate({
            "sessionId": str(row["id"]), "readerToken": reader_token, "employeeToken": employee_token,
            "expiresAt": row["expires_at"].astimezone(timezone.utc), "snapshot": session_snapshot(conn, row, order),
        })
    return result


@app.get(PREFIX + "/sessions/{sessionId}", response_model=Snapshot)
def get_session(sessionId: str, credentials: Credentials):
    with engine().begin() as conn:
        row = authorized(conn, sessionId, credentials)
        return session_snapshot(conn, row)


@app.post(PREFIX + "/sessions/{sessionId}/advance", response_model=Snapshot)
def advance(sessionId: str, body: Advance, credentials: Credentials):
    with engine().begin() as conn:
        row = authorized(conn, sessionId, credentials, write=True)
        if body.expectedRevision != row["revision"]:
            raise DomainError(409, "STALE_REVISION", "Состояние изменилось. Обновите страницу.")
        index = STAGES.index(row["stage"])
        if index == len(STAGES) - 1:
            raise DomainError(409, "TERMINAL_STAGE", "Демонстрация обработки завершена.")
        order = load_order(conn)
        # Recheck history before writing and validate the resulting public snapshot before commit.
        session_snapshot(conn, row, order)
        stage = STAGES[index + 1]
        revision = row["revision"] + 1
        updated = conn.execute(update(sessions).where(sessions.c.id == row["id"]).values(stage=stage, revision=revision).returning(sessions)).mappings().one()
        conn.execute(insert(history).values(session_id=row["id"], revision=revision, stage=stage, at=now(conn)))
        result = Snapshot.model_validate(session_snapshot(conn, updated, order))
    return result


@app.get(PREFIX + "/sessions/{sessionId}/invoice", response_class=Response, responses={200: {"content": {"application/pdf": {}}}})
def session_invoice(sessionId: str, credentials: Credentials):
    with engine().begin() as conn:
        row = authorized(conn, sessionId, credentials)
        load_order(conn)
        return pdf_response(row["stage"])
