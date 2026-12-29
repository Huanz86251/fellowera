#!/usr/bin/env bash
# Publish a Maven Central reader only after checking its size and pinned digest.
set -euo pipefail
artifact=$1
pin=$2
limit=$3
output=$4
part=$(mktemp "$output.XXXXXXXX")
trap 'rm -f -- "$part"' EXIT

for host in repo.maven.apache.org maven-central.storage-download.googleapis.com; do
  result=0
  : > "$part"
  status=$(curl -q --fail --silent --show-error \
    --connect-timeout 10 --max-time 45 --max-filesize "$limit" \
    --output "$part" --write-out '%{http_code}' "https://$host/maven2/$artifact") || result=$?
  case "$result:$status" in
    0:200)
      if [[ $(wc -c < "$part") -gt $limit ]]; then
        echo "$artifact exceeds the $limit byte limit." >&2
        exit 1
      fi
      echo "$pin  $part" | sha256sum -c -
      mv -- "$part" "$output"
      exit 0 ;;
    # Retry only transient HTTP, connection or interrupted transfer errors.
    22:408|22:429|22:500|22:502|22:503|22:504|\
    [567]:000|18:200|28:000|28:200|52:000|56:000|56:200|92:000|92:200)
      if [[ $host == repo.maven.apache.org ]]; then
        echo "::warning::Maven Central failed (curl $result, HTTP $status). Trying Google's Maven Central mirror."
        continue
      fi ;;
  esac
  echo "Failed to download $artifact from $host (curl $result, HTTP $status)." >&2
  exit 1
done
