#!/bin/sh
# Run all host tests through BusyBox ash and its applets, storing a plain log.
set -eu
HERE="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
BB="${OCTOPUS_BUSYBOX:-/bin/busybox}"
[ -x "$BB" ] || { printf 'BusyBox missing: %s\n' "$BB"; exit 1; }
if [ "${OCTOPUS_TEST_LOG_INNER:-0}" != 1 ]; then
  mkdir -p "$HERE/test-results"
  test_status=0
  OCTOPUS_TEST_LOG_INNER=1 "$BB" ash "$0" > "$HERE/test-results/busybox-validation.log" 2>&1 || test_status=$?
  "$BB" cat "$HERE/test-results/busybox-validation.log"
  exit "$test_status"
fi
TMP="$(mktemp -d /tmp/octopus-busybox-test.XXXXXX)"
cleanup() { case "$TMP" in /tmp/octopus-busybox-test.*) rm -rf "$TMP" ;; *) exit 1 ;; esac; }
trap cleanup EXIT HUP INT TERM
mkdir "$TMP/applets"
"$BB" --install -s "$TMP/applets"
export PATH="$TMP/applets:$PATH" ASH_STANDALONE=1 OCTOPUS_BUSYBOX="$BB"
printf 'BusyBox: '; "$BB" | "$BB" head -n 1
printf 'ash + BusyBox applets; ASH_STANDALONE=%s\n' "$ASH_STANDALONE"
for f in "$HERE"/*.sh "$HERE"/scripts/*.sh "$HERE/META-INF/com/google/android/update-binary"; do "$BB" ash -n "$f"; done
printf 'PASS: BusyBox ash syntax\n'
"$BB" ash "$HERE/scripts/test-installer.sh"
"$BB" ash "$HERE/scripts/test-control.sh"
