#!/usr/bin/env bash
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsS --retry 2 --max-time 45 --max-filesize 15000000 \
  https://repo.maven.apache.org/maven2/org/apache/poi/poi-ooxml-full/6.0.1/poi-ooxml-full-6.0.1.jar -o "$work/poi.jar"
echo "5d6169b07ec5c97e9952db78c9a2ff41e04929849036be4948c7eaf715abdc26  $work/poi.jar" | sha256sum -c -
curl -fsS --retry 2 --max-time 30 --max-filesize 25000 https://www.w3.org/2009/01/xml.xsd -o "$work/xml.xsd"
echo "cc701736c42cc64126fad063bb95f94484b5de3b5f808a86ea098b0957aff829  $work/xml.xsd" | sha256sum -c -
node .github/format-checks/office.mjs "$work"
node .github/pptx-checks/export.mjs "$work"
node .github/docx-checks/export.mjs > "$work/report.docx"
/usr/bin/python3 -I .github/format-checks/office.py "$work"
java -Xmx128m .github/format-checks/CheckZip.java "$work"/*.xlsx "$work"/*.docx "$work"/*.pptx "$work/batch.zip"
if [[ ${STRATA_OFFICE_RENDER:-0} == 1 ]]; then
  /usr/bin/python3 -I .github/format-checks/office_render.py "$work"
fi
