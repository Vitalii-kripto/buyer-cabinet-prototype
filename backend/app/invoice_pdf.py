"""Generate a self-contained invoice from the immutable issue payload only."""
import hashlib
import io
from pathlib import Path
from threading import RLock
from functools import lru_cache
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, LongTable, TableStyle, KeepTogether

FONT = Path(__file__).resolve().parents[1] / "fonts" / "NotoSans-Regular.ttf"
FONT_SHA = "b85c38ecea8a7cfb39c24e395a4007474fa5a4fc864f6ee33309eb4948d232d5"
NAME = "BuyerNotoSans"
LOCK = RLock()


@lru_cache(maxsize=1)
def font():
    if hashlib.sha256(FONT.read_bytes()).hexdigest() != FONT_SHA:
        raise RuntimeError("Invoice font integrity check failed")
    f = TTFont(NAME, str(FONT))
    pdfmetrics.registerFont(f)
    return f


def supported(text):
    with LOCK:
        glyphs = font().face.charToGlyph
        return all(c.isprintable() and ord(c) in glyphs for c in text)


def money(k):
    r, c = divmod(k, 100)
    return f"{r:,}".replace(",", " ") + f",{c:02d}"


def generate_invoice(*, number, issued_at, payer, lines, total, pending, warehouse=None, selected_warehouses=None):
    # ReportLab registers fonts globally. Serializing the bounded generation avoids
    # shared font-state races; there is no network or filesystem write in this path.
    with LOCK:
        font()
        buffer = io.BytesIO()
        page_size = landscape(A4) if selected_warehouses is not None else A4
        doc = SimpleDocTemplate(
            buffer, pagesize=page_size, leftMargin=28, rightMargin=28, topMargin=34,
            bottomMargin=36, title=f"Счёт {number}", author="Кабинет покупателя",
        )
        normal = ParagraphStyle("invoice", fontName=NAME, fontSize=9, leading=13, textColor=colors.HexColor("#172b42"), spaceAfter=4, splitLongWords=True)
        small = ParagraphStyle("cell", parent=normal, fontSize=8, leading=11, spaceAfter=0)
        right = ParagraphStyle("amount", parent=small, alignment=TA_RIGHT)
        head = ParagraphStyle("header", parent=small, textColor=colors.white)
        title = ParagraphStyle("title", parent=normal, fontSize=18 if warehouse is None and selected_warehouses is None else 14, leading=24 if warehouse is None and selected_warehouses is None else 19, spaceAfter=9)
        total_style = ParagraphStyle("total", parent=normal, fontSize=14, leading=19, alignment=TA_RIGHT, spaceBefore=8)

        def para(value, style=normal):
            return Paragraph(escape(str(value)), style)

        story = [
            para("Счёт " + number, title),
            para("Не для оплаты"),
            para("Дата выставления (UTC): " + issued_at.strftime("%d.%m.%Y %H:%M:%S")),
            para("Заявка № 853933"),
            Spacer(1, 6),
            para("Плательщик: " + payer["name"]),
            para("ИНН: " + payer["inn"] + " · КПП: " + payer["kpp"]),
            para("Адрес: " + payer["address"]),
            para("Email: " + payer["email"]),
            Spacer(1, 8),
            para(f"Включено позиций: {len(lines)}. Не включено (ожидают подбора): {pending}.") if warehouse is None and selected_warehouses is None else para(f"Включено позиций в этот счёт: {len(lines)}. Остальные количества и другие склады не включены."),
        ]
        if warehouse is not None:
            upper = max(i["leadBusinessDays"] for i in lines)
            story.extend([para("Склад: " + warehouse["name"]),
                          para(f"Сроки указаны по товарам. Плановый крайний срок отгрузки партии: {upper} раб. дн. после оплаты.")])
        headings = ["ID", "Заявка", "Предложение / артикул", "Кол-во / ед.", "Цена, ₽", "Сумма, ₽", "Срок"]
        if selected_warehouses is not None:
            story.append(para("Один счёт, одна оплата; отгрузка отдельными партиями по складам. Сроки указаны по товарам."))
            headings.insert(6,"Склад")
        rows = [[para(s, head) for s in headings]]
        for i in lines:
            rows.append([
                para(i["id"], small),
                para(i["clientName"], small),
                Paragraph(escape(i["supplierName"]) + "<br/>" + escape(i["supplierSku"]), small),
                para(str(i["quantity"]) + " " + i["unit"], small),
                para(money(i["unitPriceKopecks"]), right),
                para(money(i["lineTotalKopecks"]), right),
                para(i["shippingEta"] or "Не определён", small),
            ])
            if selected_warehouses is not None:
                rows[-1].insert(6,para(selected_warehouses[i["warehouseId"]], small))
        widths = [24, 145, 168, 65, 70, 78, 96, 126] if selected_warehouses is not None else [24, 104, 112, 58, 68, 74, 84]
        table = LongTable(rows, colWidths=widths, repeatRows=1, hAlign="LEFT", splitByRow=1, splitInRow=0)
        table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#284765")),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f1f5f9")]),
            ("LINEBELOW", (0, 0), (-1, 0), 0.5, colors.HexColor("#284765")),
            ("LINEBELOW", (0, 1), (-1, -1), 0.3, colors.HexColor("#dbe3eb")),
            ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
            ("TOPPADDING", (0, 0), (-1, -1), 6 if warehouse is None and selected_warehouses is None else 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 6 if warehouse is None and selected_warehouses is None else 4),
        ]))
        story += [table, KeepTogether([
            para("Итого: " + money(total) + " ₽", total_style),
            para("В сумму включены только указанные в счёте позиции. Действия не инициируют реальные платежи и отгрузки."),
        ])]

        def page(canvas, document):
            canvas.saveState()
            canvas.setFont(NAME, 8)
            canvas.setFillColor(colors.HexColor("#526579"))
            canvas.drawString(28, 18, f"Счёт {number} · Не для оплаты")
            canvas.drawRightString(page_size[0] - 28, 18, f"Стр. {document.page}")
            canvas.restoreState()

        doc.build(story, onFirstPage=page, onLaterPages=page)
        data = buffer.getvalue()
        if not data.startswith(b"%PDF-") or not data:
            raise RuntimeError("Invalid generated PDF")
        return data
