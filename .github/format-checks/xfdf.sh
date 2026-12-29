#!/usr/bin/env bash
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl --fail --silent --show-error --retry 2 --max-time 45 --max-filesize 20000000 \
  https://repo.maven.apache.org/maven2/org/apache/pdfbox/pdfbox-app/3.0.8/pdfbox-app-3.0.8.jar -o "$work/pdfbox.jar"
echo "f6b3a80c39747ff0ef5d06708bc03882152403de58dbef4a1fbffbee568eceb1  $work/pdfbox.jar" | sha256sum -c -
node .github/format-checks/xfdf.mjs "$work"
timeout 45 java -Xmx192m -Djava.awt.headless=true -Duser.home="$work" -cp "$work/pdfbox.jar" .github/format-checks/CheckXfdf.java "$work"
node .github/format-checks/xfdf.mjs "$work" reopen
