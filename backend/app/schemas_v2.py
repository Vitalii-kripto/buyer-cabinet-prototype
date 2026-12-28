"""Additive v2 DTOs. Legacy response models are intentionally unchanged."""
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from .schemas import Payer, Item, Invoice, CreateSession, Nonnegative

StageV2 = Literal["received", "matching", "invoiced", "paid", "preparing", "shipped"]
EventType = Literal["created", "stage_changed", "item_added", "item_updated", "item_removed", "invoice_issued", "invoice_cancelled"]
Text240 = Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=240)]
Text120 = Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=120)]
Text40 = Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=40)]
Quantity = Annotated[int, Field(strict=True, ge=1, le=1_000_000)]
Price = Annotated[int, Field(strict=True, ge=0, le=100_000_000_000)]


class Revision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expectedRevision: Nonnegative


class AdvanceV2(Revision):
    confirmed: Annotated[bool, Field(strict=True)] = False


class Offer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    supplierName: Text240
    supplierSku: Text120
    unitPriceKopecks: Price
    shippingEta: Text240 | None = None


class AddItem(Revision):
    clientName: Text240
    quantity: Quantity
    unit: Text40


class PatchItem(Revision):
    clientName: Text240 | None = None
    quantity: Quantity | None = None
    unit: Text40 | None = None
    offer: Offer | None = None

    @model_validator(mode="after")
    def client_fields_not_null(self):
        for name in ("clientName", "quantity", "unit"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError("Client fields cannot be null")
        return self


class ItemV2(Item):
    sourceId: int | None


class Document(BaseModel):
    documentId: str
    number: str
    filename: str
    issuedAt: datetime
    revision: int
    totalKopecks: int
    matched: int
    sha256: str
    cancelledAt: datetime | None


class InvoiceV2(Invoice):
    status: Literal["unavailable", "preliminary", "issued"]
    documentId: str | None
    issuedAt: datetime | None
    totalKopecks: int | None
    matched: int | None
    sha256: str | None


class StageDetailsV2(BaseModel):
    id: StageV2
    label: str
    description: str
    next: str
    action: str


class ViewV2(BaseModel):
    items: list[ItemV2]
    matched: int
    pending: int
    count: int
    totalKopecks: int | None
    invoiceAvailable: bool
    paymentLabel: str
    paymentStatus: Literal["not_invoiced", "unpaid", "paid"]
    paidKopecks: int | None
    fulfillmentStatus: Literal["not_started", "preparing", "shipped"]


class EventV2(BaseModel):
    revision: int
    stage: StageV2
    at: datetime
    type: EventType
    details: dict


class SnapshotV2(BaseModel):
    sessionId: str
    orderNumber: str
    payer: Payer
    invoice: InvoiceV2
    stage: StageV2
    revision: int
    stages: list[StageDetailsV2]
    view: ViewV2
    history: list[EventV2]
    expiresAt: datetime
    documents: list[Document]


class SessionCreatedV2(BaseModel):
    sessionId: str
    readerToken: str
    employeeToken: str
    expiresAt: datetime
    snapshot: SnapshotV2
