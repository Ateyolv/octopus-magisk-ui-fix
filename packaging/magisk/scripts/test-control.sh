#!/bin/sh
# Host-side lifecycle test. Run with sh scripts/test-control.sh from this dir.
set -eu
HERE="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d /tmp/octopus-magisk-test.XXXXXX)"
cleanup() {
  OCTOPUS_MODULE_DIR="$TMP/module" OCTOPUS_DATA_DIR="$TMP/data" OCTOPUS_BIN="$TMP/fake-octopus" sh "$HERE/scripts/control.sh" stop >/dev/null 2>&1 || :
  case "$TMP" in /tmp/octopus-magisk-test.*) rm -rf "$TMP" ;; *) printf 'Refusing unexpected test cleanup path: %s\n' "$TMP" >&2; exit 1 ;; esac
}
trap cleanup EXIT HUP INT TERM
mkdir -p "$TMP/data" "$TMP/module/scripts"
cp "$HERE/config.json" "$TMP/module/config.json"
for script in control.sh supervisor.sh runtime.sh; do cp "$HERE/scripts/$script" "$TMP/module/scripts/$script"; done
cat > "$TMP/fake-octopus.c" <<'FAKE'
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
static volatile sig_atomic_t running = 1;
static void stop(int sig) { (void)sig; running = 0; }
int main(void) { const char *p = getenv("FAKE_MARKER"); FILE *f = p ? fopen(p, "a") : NULL; if (f) { fputs("started\n", f); fclose(f); } if (getenv("FAKE_CRASH")) { sleep((unsigned)atoi(getenv("FAKE_CRASH"))); return 7; } signal(SIGTERM, stop); signal(SIGINT, stop); while (running) sleep(1); return 0; }
FAKE
cc -O2 -o "$TMP/fake-octopus" "$TMP/fake-octopus.c"
export OCTOPUS_MODULE_DIR="$TMP/module"
export OCTOPUS_DATA_DIR="$TMP/data"
export OCTOPUS_BIN="$TMP/fake-octopus"
export OCTOPUS_PORT=18080
export FAKE_MARKER="$TMP/started"

# Runtime shell selection must not depend on Android readlink -f support.
mkdir -p "$TMP/no-readlink"
cat > "$TMP/no-readlink/readlink" <<'NO_READLINK'
#!/bin/sh
printf 'readlink was called\n' >> "$READLINK_MARKER"
exit 127
NO_READLINK
chmod 700 "$TMP/no-readlink/readlink"
runtime_status=0
READLINK_MARKER="$TMP/readlink-called" PATH="$TMP/no-readlink:$PATH" OCTOPUS_BUSYBOX= \
  sh "$HERE/scripts/control.sh" status >/dev/null || runtime_status=$?
[ "$runtime_status" -eq 3 ] || { printf 'Runtime failed under readlink failure injection (status %s).\n' "$runtime_status" >&2; exit 1; }
READLINK_MARKER="$TMP/readlink-called" PATH="$TMP/no-readlink:$PATH" OCTOPUS_BUSYBOX= \
  sh "$HERE/scripts/control.sh" start >/dev/null
READLINK_MARKER="$TMP/readlink-called" PATH="$TMP/no-readlink:$PATH" OCTOPUS_BUSYBOX= \
  sh "$HERE/scripts/control.sh" status | grep 'Octopus running (pid' >/dev/null
READLINK_MARKER="$TMP/readlink-called" PATH="$TMP/no-readlink:$PATH" OCTOPUS_BUSYBOX= \
  sh "$HERE/scripts/control.sh" stop >/dev/null
[ ! -e "$TMP/readlink-called" ] || { printf 'Runtime unexpectedly invoked readlink.\n' >&2; exit 1; }

# Keep the later single-launch concurrency assertion independent of this probe.
: > "$FAKE_MARKER"
sh "$HERE/scripts/control.sh" start > "$TMP/start-1.log" &
c1=$!
sh "$HERE/scripts/control.sh" start > "$TMP/start-2.log" &
c2=$!
sh "$HERE/scripts/control.sh" start > "$TMP/start-3.log" &
c3=$!
wait "$c1"
wait "$c2"
wait "$c3"
sleep 1
sh "$HERE/scripts/control.sh" status | tee "$TMP/status"
grep 'Octopus running (pid' "$TMP/status" >/dev/null
app_count="$(wc -l < "$FAKE_MARKER" | tr -d ' ')"
[ "$app_count" -eq 1 ] || { printf 'Expected one app launch, found %s\n' "$app_count"; exit 1; }
# The active service log is truncated and archived without restarting the app.
dd if=/dev/zero of="$TMP/data/octopus.log" bs=1048576 count=3 2>/dev/null
sleep 3
[ -f "$TMP/data/octopus.log.1" ]
[ "$(wc -c < "$TMP/data/octopus.log.1")" -le 2097152 ]
[ "$(wc -c < "$TMP/data/octopus.log")" -lt 2097152 ]
sh "$HERE/scripts/control.sh" stop
sh "$HERE/scripts/control.sh" status && exit 1 || [ "$?" -eq 3 ]
sh "$HERE/scripts/control.sh" start
held_sup="$(head -n 1 "$TMP/data/supervisor.pid")"
kill -STOP "$held_sup"
: > "$TMP/data/manual-stop"
if sh "$HERE/scripts/control.sh" start; then
  printf 'Start reported success while a stopped supervisor still owned a live service.\n' >&2
  exit 1
fi
[ -f "$TMP/data/manual-stop" ]
kill -CONT "$held_sup"
sh "$HERE/scripts/control.sh" stop
sh "$HERE/scripts/control.sh" start
sh "$HERE/scripts/control.sh" restart
sh "$HERE/scripts/control.sh" stop

# A foreign/stale PID must never be signalled or reported as Octopus.
printf '%s\n' "$$" > "$TMP/data/octopus.pid"
sh "$HERE/scripts/control.sh" status && exit 1 || [ "$?" -eq 3 ]
kill -0 "$$"
rm -f "$TMP/data/octopus.pid"

# Module markers must stop the real child and prevent further launches.
for marker in disable remove; do
  sh "$HERE/scripts/control.sh" start
  before="$(wc -l < "$FAKE_MARKER")"
  : > "$TMP/module/$marker"
  sleep 3
  sh "$HERE/scripts/control.sh" status && exit 1 || [ "$?" -eq 3 ]
  sh "$HERE/scripts/control.sh" start && exit 1 || :
  after="$(wc -l < "$FAKE_MARKER")"
  [ "$before" = "$after" ]
  rm "$TMP/module/$marker"
  sh "$HERE/scripts/control.sh" stop
 done

# A stale supervisor PID must not be trusted or signalled.
printf '%s\n' "$$" > "$TMP/data/supervisor.pid"
sh "$HERE/scripts/control.sh" status && exit 1 || [ "$?" -eq 3 ]
sh "$HERE/scripts/control.sh" stop
kill -0 "$$"

# Forged shell argv containing the supervisor path must not pass identity checks.
"${OCTOPUS_BUSYBOX:-/bin/busybox}" ash -c 'while :; do sleep 1; done' "$HERE/scripts/supervisor.sh" &
foreign=$!
sleep 1
foreign_stat="$(awk '{sub(/^.*\) /, ""); print $20}' "/proc/$foreign/stat")"
printf '%s\n%s\n' "$foreign" "$foreign_stat" > "$TMP/data/supervisor.pid"
sh "$HERE/scripts/control.sh" status && exit 1 || [ "$?" -eq 3 ]
sh "$HERE/scripts/control.sh" stop
kill -0 "$foreign"
kill -TERM "$foreign"
wait "$foreign" 2>/dev/null || :

# Even the right executable must have the right config arguments/start time.
"$OCTOPUS_BIN" other --config "$TMP/foreign-config.json" &
foreign=$!
sleep 1
foreign_stat="$(awk '{sub(/^.*\) /, ""); print $20}' "/proc/$foreign/stat")"
printf '%s\n%s\n' "$foreign" "$foreign_stat" > "$TMP/data/octopus.pid"
sh "$HERE/scripts/control.sh" status && exit 1 || [ "$?" -eq 3 ]
sh "$HERE/scripts/control.sh" stop
kill -0 "$foreign"
kill -TERM "$foreign"
wait "$foreign" 2>/dev/null || :
"$OCTOPUS_BIN" start --config "$TMP/data/config.json" &
foreign=$!
sleep 1
printf '%s\n0\n' "$foreign" > "$TMP/data/octopus.pid"
sh "$HERE/scripts/control.sh" status && exit 1 || [ "$?" -eq 3 ]
sh "$HERE/scripts/control.sh" stop
kill -0 "$foreign"
kill -TERM "$foreign"
wait "$foreign" 2>/dev/null || :

# The manual stop flag must suppress supervisor relaunches.
: > "$TMP/data/manual-stop"
sh "$HERE/scripts/supervisor.sh" &
sup=$!
sleep 1
[ ! -f "$TMP/data/octopus.pid" ]
kill -TERM "$sup" 2>/dev/null || :
wait "$sup" 2>/dev/null || :

# Recover both empty directories and an empty pid record after a power cut.
for stale in empty-dir empty-pid; do
  mkdir "$TMP/data/control.lock"
  [ "$stale" != empty-pid ] || : > "$TMP/data/control.lock/pid"
  sh "$HERE/scripts/control.sh" start
  sh "$HERE/scripts/control.sh" stop
done

# The Magisk action alone reveals the password, while status/logs do not.
sh "$HERE/action.sh" > "$TMP/action-output"
password="$(awk 'NR==1 {print; exit}' "$TMP/data/initial-password")"
grep -F "$password" "$TMP/action-output" >/dev/null
sh "$HERE/scripts/control.sh" status > "$TMP/status-output" || [ "$?" -eq 3 ]
sh "$HERE/scripts/control.sh" logs > "$TMP/log-output"
if grep -F "$password" "$TMP/status-output" "$TMP/log-output"; then printf 'Password leaked by status/logs\n'; exit 1; fi
unset password

# Five failed starts are the lifetime cap (2+4+8+16 seconds backoff).
rm -f "$TMP/data/manual-stop"
: > "$FAKE_MARKER"
export FAKE_CRASH=2
if sh "$HERE/scripts/control.sh" start; then printf 'Crashed child falsely reported healthy\n'; exit 1; fi
sleep 33
[ "$(wc -l < "$FAKE_MARKER" | tr -d ' ')" -eq 5 ]
sh "$HERE/scripts/control.sh" status && exit 1 || [ "$?" -eq 3 ]
unset FAKE_CRASH
sh "$HERE/scripts/control.sh" stop

[ -s "$TMP/data/initial-password" ]
[ "$(wc -c < "$TMP/data/initial-password")" -gt 20 ]
[ "$(stat -c %a "$TMP/data/initial-password")" = 600 ]
printf '%s\n' 'PASS: concurrent starts, stop/restart, exact shell argv/executable/start/config identity, disable/remove/manual-stop markers, empty lock recovery, failed startup reporting, five-attempt crash cap, active log rotation, action-only password'
