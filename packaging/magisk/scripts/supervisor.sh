#!/system/bin/sh
set -u
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
. "$SCRIPT_DIR/runtime.sh"
child=""; child_start=""; watcher=""
cleanup() {
  trap '' HUP INT TERM
  if [ -n "$child" ] && is_app_process "$child" "$child_start"; then
    kill -TERM "$child" 2>/dev/null || :
    wait "$child" 2>/dev/null || :
  fi
  [ -z "$watcher" ] || kill -TERM "$watcher" 2>/dev/null || :
  [ -z "$watcher" ] || wait "$watcher" 2>/dev/null || :
  if [ "$(awk 'NR==1 {print; exit}' "$APP_PID" 2>/dev/null)" = "$child" ]; then rm -f "$APP_PID"; fi
  if [ "$(awk 'NR==1 {print; exit}' "$SUP_PID" 2>/dev/null)" = "$$" ]; then rm -f "$SUP_PID"; fi
}
trap 'cleanup; exit 0' HUP INT TERM
trap cleanup EXIT
cd "$DATA_DIR" || exit 1
launch_environment || exit 1
attempt=0
while [ "$attempt" -lt 5 ]; do
  module_stopped && exit 0
  "$BIN" start --config "$CONFIG" >> "$LOG" 2>&1 &
  child=$!
  child_start="$(process_start "$child" 2>/dev/null || :)"
  write_record "$APP_PID" "$child" || :
  (
    trap - EXIT
    trap 'exit 0' HUP INT TERM
    while same_start "$child" "$child_start"; do
      if module_stopped; then
        if is_app_process "$child" "$child_start"; then kill -TERM "$child" 2>/dev/null || :; fi
        exit 0
      fi
      rotate_log
      sleep 1
    done
  ) &
  watcher=$!
  wait "$child"
  rc=$?
  kill -TERM "$watcher" 2>/dev/null || :
  wait "$watcher" 2>/dev/null || :
  watcher=""
  if [ "$(awk 'NR==1 {print; exit}' "$APP_PID" 2>/dev/null)" = "$child" ]; then rm -f "$APP_PID"; fi
  child=""; child_start=""
  module_stopped && exit 0
  attempt=$((attempt + 1))
  [ "$attempt" -lt 5 ] || break
  delay=$((1 << attempt))
  printf 'Octopus exited (status %s); attempt %s/5 in %ss.\n' "$rc" "$((attempt + 1))" "$delay" >> "$LOG"
  while [ "$delay" -gt 0 ]; do
    module_stopped && exit 0
    sleep 1; delay=$((delay - 1))
  done
done
printf 'Octopus restart limit reached (5 starts); stopped.\n' >> "$LOG"
exit 0
