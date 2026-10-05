"""Stamps a footer with page numbers onto the rendered guide.

Separate from the HTML render because this build of wkhtmltopdf is linked
against an unpatched Qt, which silently ignores every --footer-* switch. A
partner-facing document needs page numbers — someone will print it, and
someone will cite "page 7" in an email — so they are drawn on afterwards
rather than left out.
"""
import sys
from io import BytesIO

from pypdf import PdfReader, PdfWriter
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

LEFT_TEXT = "Qoray Mobility — Partner API v1"
MARGIN_X = 45
BASELINE = 28


def overlay(page_no: int, total: int) -> PdfReader:
    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    width, _ = A4
    c.setFont("Helvetica", 7)
    c.setFillGray(0.45)
    c.drawString(MARGIN_X, BASELINE, LEFT_TEXT)
    c.drawRightString(width - MARGIN_X, BASELINE, f"{page_no} / {total}")
    c.setStrokeGray(0.82)
    c.setLineWidth(0.4)
    c.line(MARGIN_X, BASELINE + 9, width - MARGIN_X, BASELINE + 9)
    c.save()
    buf.seek(0)
    return PdfReader(buf)


def main(path: str) -> None:
    reader = PdfReader(path)
    writer = PdfWriter()
    total = len(reader.pages)

    for i, page in enumerate(reader.pages, start=1):
        # The cover carries its own identity; a running footer on it would
        # look like a mistake.
        if i > 1:
            page.merge_page(overlay(i, total).pages[0])
        writer.add_page(page)

    writer.add_metadata({
        "/Title": "Qoray Mobility — Partner API Guide (v1)",
        "/Author": "Qoray Mobility",
        "/Subject": "Integration guide for third-party developers using the Qoray Partner API v1",
        "/Keywords": "Qoray, EV charging, battery swap, API, OCPP, Nigeria, partner integration",
        "/Creator": "docs/partner-api/build.sh",
    })

    with open(path, "wb") as fh:
        writer.write(fh)
    print(f"stamped {total} pages")


if __name__ == "__main__":
    main(sys.argv[1])
