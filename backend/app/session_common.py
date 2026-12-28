"""Shared v1/v2 capabilities, transaction locking and original PDF delivery."""
import hashlib
import re
import secrets
from datetime import timezone
from typing import Annotated
from uuid import UUID

from fastapi import Depends
from fastapi.responses import Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import func, select

from .db import sessions
from .domain import DomainError, checked_bytes, unavailable

CAPACITY = 500
bearer = HTTPBearer(auto_error=False)
Credentials = Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]

def now(conn):
    return conn.scalar(select(func.clock_timestamp())).astimezone(timezone.utc)


def digest(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def denied():
    return DomainError(401, "INVALID_CAPABILITY", "Недействительный или истёкший доступ.")


def authorized(conn, session_id, credentials, *, write=False, workflow_version=1):
    if credentials is None or not re.fullmatch(r"[A-Za-z0-9_-]{43}", credentials.credentials):
        raise denied()
    try:
        sid = UUID(session_id)
    except (ValueError, AttributeError):
        raise denied() from None
    # Share-lock read snapshots, exclusive lock mutation: row and history are consistent.
    row = conn.execute(select(sessions).where(sessions.c.id == sid).with_for_update(read=not write)).mappings().one_or_none()
    if row is None or row["workflow_version"] != workflow_version:
        raise denied()
    h = digest(credentials.credentials)
    employee = secrets.compare_digest(h, row["employee_hash"])
    reader = secrets.compare_digest(h, row["reader_hash"])
    if not (employee or reader) or row["expires_at"] <= now(conn):
        raise denied()
    if write and not employee:
        raise DomainError(403, "READ_ONLY", "Доступ только для чтения.")
    return row


def pdf_response(stage):
    if stage == "received":
        raise DomainError(409, "INVOICE_UNAVAILABLE", "Счёт пока недоступен.")
    content = checked_bytes("invoice-demo.pdf")
    if len(content) != 79481:
        raise unavailable()
    return Response(content, media_type="application/pdf", headers={"Content-Disposition": 'attachment; filename="invoice-demo.pdf"'})
