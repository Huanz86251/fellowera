#!/usr/bin/env bash
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
bash .github/format-checks/maven-reader.sh \
  org/apache/pdfbox/pdfbox-app/3.0.8/pdfbox-app-3.0.8.jar \
  f6b3a80c39747ff0ef5d06708bc03882152403de58dbef4a1fbffbee568eceb1 20000000 "$work/pdfbox.jar"
node .github/format-checks/xfdf.mjs "$work"
timeout 45 java -Xmx192m -Djava.awt.headless=true -Duser.home="$work" -cp "$work/pdfbox.jar" .github/format-checks/CheckXfdf.java "$work"
node .github/format-checks/xfdf.mjs "$work" reopen
node .github/format-checks/review-pdf.mjs "$work"
timeout 45 java -Xmx192m -Djava.awt.headless=true -Duser.home="$work" -cp "$work/pdfbox.jar" .github/format-checks/CheckReview.java "$work"
