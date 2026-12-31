"""Rebuild the three synthetic PDF evaluation fixtures from the manifest."""

import io
import json
import textwrap
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas


ROOT = Path(__file__).resolve().parent
DOCUMENTS = {
    doc["id"]: doc for doc in json.loads((ROOT / "manifest.json").read_text())["documents"]
}


def fixture_pdf(doc_id, pagesize=(612, 792)):
    doc = DOCUMENTS[doc_id]
    target = ROOT / doc["file"]
    target.parent.mkdir(exist_ok=True)
    # Keep timestamps and document IDs stable so regenerated fixtures can be compared by hash.
    pdf = Canvas(str(target), pagesize=pagesize, invariant=1)
    pdf.setTitle(doc["title"])
    pdf.setAuthor("InfraMind synthetic evaluation corpus")
    return pdf, doc["text"].splitlines()


def draw_lines(pdf, x, y, lines, size=11):
    pdf.setFont("Helvetica", size)
    for line in lines:
        pdf.drawString(x, y, line)
        y -= size + 5


def heading(pdf, y, text, size=15):
    pdf.setFont("Helvetica-Bold", size)
    pdf.drawString(46, y, text)


def grant_ledger():
    pdf, lines = fixture_pdf("grants")
    heading(pdf, 744, lines[0][2:], 20)
    heading(pdf, 715, lines[1][3:])
    for row_index, line in enumerate(lines[2:7]):
        if line.startswith("| ---"):
            continue
        y = 685 - 18 * row_index
        pdf.setFont("Helvetica-Bold" if row_index == 0 else "Helvetica", 11)
        for x, cell in zip((46, 255, 410), line.strip("|").split("|"), strict=True):
            pdf.drawString(x, y, cell.strip())
    draw_lines(pdf, 46, 584, lines[7:8])
    pdf.showPage()
    heading(pdf, 744, lines[8][3:], 18)
    draw_lines(pdf, 46, 716, [line for paragraph in lines[9:] for line in textwrap.wrap(paragraph, 86)])
    pdf.save()


def cohort_columns():
    pdf, lines = fixture_pdf("cohorts")
    heading(pdf, 744, lines[0][2:], 20)
    for x, column in ((46, lines[1:6]), (318, lines[6:])):
        pdf.setFont("Helvetica-Bold", 11)
        pdf.drawString(x, 714, column[0][3:])
        draw_lines(pdf, x, 699, column[1:], 8)
    pdf.save()


def fjord_scan():
    # Rasterize every line, including the heading. A hidden text layer would let extraction
    # pass this case without exercising OCR.
    pdf, lines = fixture_pdf("scan", (612, 520))
    image = Image.new("L", (1600, 1170), 255)
    draw = ImageDraw.Draw(image)
    title_font = ImageFont.load_default(size=56)
    text_font = ImageFont.load_default(size=44)
    draw.text((82, 100), lines[0][2:], font=title_font, fill=0)
    for index, line in enumerate(lines[1:]):
        draw.text((82, 235 + index * 95), line, font=text_font, fill=0)
    png = io.BytesIO()
    image.save(png, format="PNG")
    png.seek(0)
    pdf.drawImage(ImageReader(png), 24, 54, width=564, height=412.425)
    pdf.save()


if __name__ == "__main__":
    grant_ledger()
    cohort_columns()
    fjord_scan()
