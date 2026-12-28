"""C5 typed command and response contract; immutable catalogue and warehouse batches."""
from datetime import datetime, date
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator
from .schemas import Payer, Nonnegative, CreateSession
from .schemas_v2 import Revision, AdvanceV2, StageV2

WarehouseId = Literal["main", "remote", "fast", "regional", "long"]
Qty = Annotated[int, Field(strict=True, ge=1, le=1_000_000)]
DraftQty = Annotated[int, Field(strict=True, ge=0, le=1_000_000)]
BatchStage = Literal["invoiced","paid","preparing","shipped","cancelled"]

class Allocation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    warehouseId: WarehouseId
    quantity: Qty

class Selection(Revision):
    targetQuantity: Qty
    excluded: Annotated[bool, Field(strict=True)] = False
    allocations: Annotated[list[Allocation], Field(max_length=3)]

    @model_validator(mode="after")
    def unique(self):
        if len({a.warehouseId for a in self.allocations}) != len(self.allocations):
            raise ValueError("Duplicate warehouse")
        if self.excluded and self.allocations:
            raise ValueError("Excluded remainder cannot have draft allocations")
        return self

class Issue(Revision):
    warehouseId: WarehouseId

class SelectedKey(BaseModel):
    model_config = ConfigDict(extra="forbid")
    productId: Annotated[int, Field(strict=True, ge=1, le=10)]
    warehouseId: WarehouseId

class IssueSelected(Revision):
    items: Annotated[list[SelectedKey], Field(min_length=1, max_length=30)]

    @model_validator(mode="after")
    def unique(self):
        if len({(i.productId,i.warehouseId) for i in self.items})!=len(self.items):
            raise ValueError("Duplicate selected row")
        return self

class BatchAction(AdvanceV2):
    warehouseId: WarehouseId | None = None
    action: Literal["pay","prepare","ship","cancel"]

class Reset(AdvanceV2):
    pass

class Warehouse(BaseModel):
    id: WarehouseId
    name: str
    leadBusinessDays: int

class StockView(BaseModel):
    warehouseId: WarehouseId
    onHand: int
    reserved: int
    available: int
    draft: int
    committed: int
    shipped: int

class Product(BaseModel):
    id: int
    clientName: str
    requestedQuantity: int
    supplierName: str
    supplierSku: str
    unit: str
    unitPriceKopecks: int
    syntheticOffer: bool

class OrderItem(BaseModel):
    id: int
    sourceId: int
    clientName: str
    requestedQuantity: int
    targetQuantity: int
    quantity: int
    unit: str
    supplierName: str | None
    supplierSku: str | None
    unitPriceKopecks: int | None
    lineTotalKopecks: int | None
    status: Literal["pending","matched","excluded"]
    excluded: bool
    selectedQuantity: int
    reservedQuantity: int
    invoicedQuantity: int
    paidQuantity: int
    shippedQuantity: int
    remainingQuantity: int
    unselectedQuantity: int
    allocations: list[StockView]
    shippingEta: str | None

class InvoiceLine(BaseModel):
    id: int
    clientName: str
    supplierName: str
    supplierSku: str
    quantity: int
    unit: str
    unitPriceKopecks: int
    lineTotalKopecks: int
    shippingEta: str
    warehouseId: WarehouseId
    leadBusinessDays: int

class Batch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    documentId: str
    number: str
    filename: str
    url: str
    warehouseId: WarehouseId
    stage: BatchStage
    revision: int
    issuedAt: datetime
    paidAt: datetime | None
    preparingAt: datetime | None
    shippedAt: datetime | None
    cancelledAt: datetime | None
    plannedDate: date | None
    totalKopecks: int
    sha256: str
    lines: list[InvoiceLine]

class SelectedPart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    warehouseId: WarehouseId
    stage: BatchStage
    paidAt: datetime | None
    preparingAt: datetime | None
    shippedAt: datetime | None
    cancelledAt: datetime | None
    plannedDate: date | None
    totalKopecks: int

class SelectedInvoice(Batch):
    model_config = ConfigDict(extra="forbid")
    warehouseId: None
    stage: Literal["invoiced","paid","preparing","partially_shipped","shipped","cancelled"]
    parts: Annotated[list[SelectedPart], Field(min_length=1,max_length=3)]

class Movement(BaseModel):
    id: str
    productId: int
    warehouseId: WarehouseId
    revision: int
    at: datetime
    type: Literal["reserve","release","commit","ship","reset_release"]
    quantity: int
    before: dict[str,int]
    after: dict[str,int]
    documentId: str | None

class Event(BaseModel):
    revision: int
    stage: StageV2
    at: datetime
    type: str
    details: dict

class Summary(BaseModel):
    items: list[OrderItem]
    matched: int
    pending: int
    excluded: int
    count: int
    totalKopecks: int | None
    selectedKopecks: int
    reservedKopecks: int
    invoicedKopecks: int
    paidKopecks: int
    shippedKopecks: int
    selectedQuantity: int
    reservedQuantity: int
    invoicedQuantity: int
    paidQuantity: int
    shippedQuantity: int
    fulfilledPositions: int
    complete: bool
    partial: bool
    statusLabel: str
    invoiceAvailable: bool

class SnapshotV3(BaseModel):
    sessionId: str
    orderNumber: str
    payer: Payer
    stage: StageV2
    revision: int
    expiresAt: datetime
    endedAt: datetime | None
    warehouses: list[Warehouse]
    catalogue: list[Product]
    invoiceSelectionAvailable: bool = False
    documents: list[Batch | SelectedInvoice]
    view: Summary
    history: list[Event]
    movements: list[Movement]

class SessionCreatedV3(BaseModel):
    sessionId: str
    readerToken: str
    employeeToken: str
    expiresAt: datetime
    snapshot: SnapshotV3
