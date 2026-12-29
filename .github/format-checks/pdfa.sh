#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl --fail --silent --show-error --location --retry 2 --max-time 90 \
  https://software.verapdf.org/releases/1.30/verapdf-greenfield-1.30.4-installer.zip -o "$tmp/installer.zip"
echo "04415ef3f149526a3048b9889723e81320ddf013bd891bcc7f0f297f3eadcc23  $tmp/installer.zip" | sha256sum -c -
unzip -p "$tmp/installer.zip" 'verapdf-greenfield-1.30.4/verapdf-izpack-installer-1.30.4.jar' > "$tmp/installer.jar"
# IzPack console selections for the CLI only. Keep the install inside this run.
printf '1\n%s\nO\n1\nN\nY\nN\nN\n1\nN\n' "$tmp/validator" |
  timeout 75 java -Djava.awt.headless=true -Duser.home="$tmp" -jar "$tmp/installer.jar" -console > "$tmp/install.log" ||
  { tail -24 "$tmp/install.log"; exit 1; }
cli="$tmp/validator/verapdf"
"$cli" --version
node .github/format-checks/pdfa.mjs "$tmp"
"$cli" -f 2b --format text "$tmp/text.pdf" "$tmp/image.pdf" "$tmp/both.pdf" | tee "$tmp/results"
for kind in text image both; do
  grep -Fxq "PASS $tmp/$kind.pdf 2b" "$tmp/results"
done
# A broken validator or a parse error must not count as detecting the missing XMP.
status=0
"$cli" -f 2b --format text "$tmp/missing-xmp.pdf" > "$tmp/control" || status=$?
test "$status" = 1
grep -Fxq "FAIL $tmp/missing-xmp.pdf 2b" "$tmp/control"
echo 'veraPDF detected the intentionally removed XMP metadata.'
