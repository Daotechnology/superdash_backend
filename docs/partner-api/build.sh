#!/usr/bin/env bash
# Renders the partner-facing API guide to PDF.
#
# The HTML is the source of truth and lives in git; the PDF is a build output
# that happens to be committed so it can be sent to a partner without anyone
# needing this toolchain. Edit the HTML, re-run this, commit both.
#
# Requires wkhtmltopdf (0.12+).
set -euo pipefail
cd "$(dirname "$0")"

OUT="Qoray-Partner-API-Guide-v1.pdf"

wkhtmltopdf \
  --page-size A4 \
  --encoding utf-8 \
  --enable-local-file-access \
  partner-api-guide.html \
  "$OUT"

# Page numbers and document metadata.
#
# wkhtmltopdf's --footer-* switches need a patched Qt that this build does not
# have — it accepts them and silently does nothing. Rather than ship a
# partner-facing document with no page numbers, they are drawn on afterwards.
# Runs in a container so the build needs no Python packages on the host.
docker run --rm -v "$PWD":/w -w /w python:3.12-slim sh -c \
  "pip install --quiet pypdf reportlab && python stamp_footer.py '$OUT'"

echo "built: $(pwd)/$OUT"
