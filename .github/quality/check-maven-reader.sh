#!/usr/bin/env bash
# Simulate both Maven endpoints without making network requests.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export TRACE="$tmp/trace"
cat > "$tmp/curl" <<'MOCK'
#!/usr/bin/env bash
set -eu
[[ $* == *'--connect-timeout 10 --max-time 45 --max-filesize '"$LIMIT"' '* ]] || exit 90
while [[ $1 != --output ]]; do shift; done
file=$2
case ${!#} in
  https://repo.maven.apache.org/maven2/example.jar) response=$PRIMARY; echo primary >> "$TRACE" ;;
  https://maven-central.storage-download.googleapis.com/maven2/example.jar) response=$MIRROR; echo mirror >> "$TRACE" ;;
  *) exit 91 ;;
esac
case $response in
  ok) printf good > "$file"; echo 200 ;;
  corrupt) printf fake > "$file"; echo 200 ;;
  timeout) printf part > "$file"; echo 000; exit 28 ;;
  oversized) echo 200; exit 63 ;;
  certificate) echo 000; exit 60 ;;
  *) echo "$response"; exit 22 ;;
esac
MOCK
chmod +x "$tmp/curl"
pin=$(printf good | sha256sum | cut -d' ' -f1)
check() {
  local result=pass limit=${5:-4}
  rm -f "$tmp/reader.jar"
  : > "$TRACE"
  PATH="$tmp:$PATH" PRIMARY=$1 MIRROR=$2 LIMIT=$limit bash .github/format-checks/maven-reader.sh \
    example.jar "$pin" "$limit" "$tmp/reader.jar" > "$tmp/log" 2>&1 || result=fail
  if [[ $result != "$3" || $(paste -sd ' ' "$TRACE") != "$4" ]]; then
    echo "Unexpected download result for $1 / $2"
    cat "$TRACE" "$tmp/log"
    exit 1
  fi
  if [[ $result == pass ]]; then
    [[ $(cat "$tmp/reader.jar") == good ]]
  else
    [[ ! -e "$tmp/reader.jar" ]]
  fi
}
check ok ok pass primary
check 429 ok pass 'primary mirror'
check 503 ok pass 'primary mirror'
check timeout ok pass 'primary mirror'
check 404 ok fail primary
check certificate ok fail primary
check oversized ok fail primary
check ok ok fail primary 3
check corrupt ok fail primary
check 429 corrupt fail 'primary mirror'
check 429 503 fail 'primary mirror'
echo 'Verified Maven reader deadlines, fallback and integrity failures offline.'
