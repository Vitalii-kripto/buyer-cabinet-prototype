from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

Stage = Literal["received", "matching", "offer", "invoiced", "paid", "preparing", "shipped"]
InitialStage = Literal["received", "matching"]
Nonnegative = Annotated[int, Field(strict=True, ge=0)]


class CreateSession(BaseModel):
    model_config = ConfigDict(extra="forbid")
    initialStage: InitialStage


class Advance(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expectedRevision: Nonnegative


class Payer(BaseModel):
    name: str
    inn: str
    kpp: str
    address: str
    email: str
    isFictional: Literal[True]
    note: str


class Invoice(BaseModel):
    number: str
    filename: str
    url: str
    isTraining: Literal[True]
    note: str


class Item(BaseModel):
    id: int
    clientName: str
    supplierName: str | None
    supplierSku: str | None
    quantity: int
    unit: str
    unitPriceKopecks: int | None
    lineTotalKopecks: int | None
    shippingEta: str | None
    status: Literal["matched", "pending"]


class StageDetails(BaseModel):
    id: Stage
    label: str
    description: str
    next: str
    action: str


class View(BaseModel):
    items: list[Item]
    matched: int
    pending: int
    count: int
    totalKopecks: int | None
    invoiceAvailable: bool
    paymentLabel: str
    paymentStatus: Literal["not_invoiced", "unpaid", "paid"]
    paidKopecks: int | None
    fulfillmentStatus: Literal["not_started", "preparing", "shipped"]


class HistoryEntry(BaseModel):
    revision: int
    stage: Stage
    at: datetime


class Snapshot(BaseModel):
    sessionId: str | None
    orderNumber: str
    payer: Payer
    invoice: Invoice
    stage: Stage
    revision: int
    stages: list[StageDetails]
    view: View
    history: list[HistoryEntry]
    expiresAt: datetime | None


class SessionCreated(BaseModel):
    sessionId: str
    readerToken: str
    employeeToken: str
    expiresAt: datetime
    snapshot: Snapshot


class Health(BaseModel):
    status: Literal["ok"]
    database: Literal["ok"]
