#!/system/bin/sh
set -u
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
. "$SCRIPT_DIR/runtime.sh"
say() { printf '%s\n' "$*"; }

lock_owner_alive() {
  [ -r "$LOCK/pid" ] || return 1
  lo_pid="$(awk 'NR==1 {print; exit}' "$LOCK/pid")"
  lo_start="$(awk 'NR==2 {print; exit}' "$LOCK/pid")"
  same_start "$lo_pid" "$lo_start"
}

older_than_grace() {
  ot_mtime="$(stat -c %Y "$1" 2>/dev/null)" || return 1
  ot_now="$(date +%s)"
  [ "$((ot_now - ot_mtime))" -ge 5 ]
}

acquire_lock() {
  mkdir -p "$DATA_DIR" || return 1
  chmod 700 "$DATA_DIR" || return 1
  al_wait=0
  while ! mkdir "$LOCK" 2>/dev/null; do
    # rmdir is atomic and succeeds only when still empty. A writer creating
    # the owner record wins; old empty directories from a power cut recover.
    if [ ! -e "$LOCK/pid" ] && older_than_grace "$LOCK"; then
      rmdir "$LOCK" 2>/dev/null || :
    elif [ -r "$LOCK/pid" ] && ! lock_owner_alive; then
      # Claim reaping inside this specific lock instance, then recheck owner.
      # No replacement lock can appear until the old directory is removed.
      if mkdir "$LOCK/reaper" 2>/dev/null; then
        if ! lock_owner_alive; then rm -f "$LOCK/pid"; fi
        rmdir "$LOCK/reaper" 2>/dev/null || :
        rmdir "$LOCK" 2>/dev/null || :
      fi
    fi
    # A reaper interrupted before removing its empty guard is recoverable.
    if [ -d "$LOCK/reaper" ] && older_than_grace "$LOCK/reaper" && ! lock_owner_alive; then
      rmdir "$LOCK/reaper" 2>/dev/null || :
    fi
    al_wait=$((al_wait + 1))
    [ "$al_wait" -lt 30 ] || return 1
    sleep 1
  done
  # Prepare outside the lock directory so a power cut cannot leave an
  # uncommitted pid.tmp file that prevents atomic rmdir recovery.
  al_start="$(process_start "$$")" || return 1
  printf '%s\n%s\n' "$$" "$al_start" > "$DATA_DIR/control-owner.$$" || return 1
  chmod 600 "$DATA_DIR/control-owner.$$" || return 1
  mv -f "$DATA_DIR/control-owner.$$" "$LOCK/pid" || return 1
  return 0
}

release_lock() {
  if [ "$(awk 'NR==1 {print; exit}' "$LOCK/pid" 2>/dev/null)" = "$$" ]; then
    rm -f "$LOCK/pid"
    rmdir "$LOCK" 2>/dev/null || :
  fi
}

prepare_data() {
  [ -x "$BIN" ] || { say "Missing executable: $BIN"; return 1; }
  if [ ! -f "$CONFIG" ]; then cp "$MODULE_DIR/config.json" "$CONFIG" || return 1; fi
  chmod 600 "$CONFIG" || return 1
  if [ -n "${OCTOPUS_PORT:-}" ]; then
    case "$OCTOPUS_PORT" in ''|*[!0-9]*) return 1 ;; esac
    [ "$OCTOPUS_PORT" -ge 1 ] && [ "$OCTOPUS_PORT" -le 65535 ] || return 1
  fi
  if [ ! -f "$DATA_DIR/initial-password" ]; then
    pd_random="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
    [ "${#pd_random}" -eq 48 ] || return 1
    printf '%s\n' "$pd_random" > "$DATA_DIR/initial-password.tmp.$$" || return 1
    chmod 600 "$DATA_DIR/initial-password.tmp.$$" || return 1
    mv -f "$DATA_DIR/initial-password.tmp.$$" "$DATA_DIR/initial-password" || return 1
  fi
  [ -s "$DATA_DIR/initial-password" ] || return 1
  chmod 600 "$DATA_DIR/initial-password" || return 1
  launch_environment
}

wait_for_child() {
  wf_last=""; wf_stable=0; wf_wait=0
  while [ "$wf_wait" -lt 12 ]; do
    wf_pid="$(read_record "$APP_PID" app 2>/dev/null || :)"
    if [ -n "$wf_pid" ]; then
      if [ "$wf_pid" = "$wf_last" ]; then wf_stable=$((wf_stable + 1)); else wf_last="$wf_pid"; wf_stable=1; fi
      if [ "$wf_stable" -ge 3 ]; then say "Octopus running (pid $wf_pid); child identity stable for 3 checks."; return 0; fi
    else wf_stable=0; wf_last=""; fi
    wf_sup="$(read_record "$SUP_PID" supervisor 2>/dev/null || :)"
    [ -n "$wf_sup" ] || break
    sleep 1
    wf_wait=$((wf_wait + 1))
  done
  say "Octopus startup failed: no stable child within 12 seconds. Inspect control.sh logs."
  return 1
}

start_service() {
  if [ -e "$MODULE_DIR/disable" ] || [ -e "$MODULE_DIR/remove" ]; then say 'Module disabled or pending removal.'; return 1; fi
  if [ -e "$STOP_FLAG" ]; then
    if [ -n "$(read_record "$APP_PID" app 2>/dev/null || :)" ] || [ -n "$(read_record "$SUP_PID" supervisor 2>/dev/null || :)" ]; then
      say 'Octopus is still stopping; wait until it exits, then start again.'
      return 1
    fi
    rm -f "$STOP_FLAG" || { say 'Could not clear the manual stop marker.'; return 1; }
  fi
  ss_pid="$(read_record "$APP_PID" app 2>/dev/null || :)"
  ss_sup="$(read_record "$SUP_PID" supervisor 2>/dev/null || :)"
  if [ -n "$ss_pid" ] || [ -n "$ss_sup" ]; then wait_for_child; return $?; fi
  prepare_data || { say 'Failed to prepare private data/configuration.'; return 1; }
  rm -f "$STOP_FLAG" "$APP_PID" "$SUP_PID"
  rotate_log
  export OCTOPUS_MODULE_DIR="$MODULE_DIR" OCTOPUS_DATA_DIR="$DATA_DIR" OCTOPUS_BIN="$BIN"
  if [ -n "$BUSYBOX" ]; then
    "$NOHUP_BIN" "$BUSYBOX" ash "$SCRIPT_DIR/supervisor.sh" </dev/null >> "$LOG" 2>&1 &
  else
    "$NOHUP_BIN" "$SHELL_BIN" "$SCRIPT_DIR/supervisor.sh" </dev/null >> "$LOG" 2>&1 &
  fi
  ss_child=$!
  write_record "$SUP_PID" "$ss_child" || return 1
  # Wait for the interpreter to finish exec before validating shell identity.
  sleep 1
  wait_for_child
}

stop_service() {
  : > "$STOP_FLAG"
  chmod 600 "$STOP_FLAG" || return 1
  st_pid="$(read_record "$APP_PID" app 2>/dev/null || :)"
  st_sup="$(read_record "$SUP_PID" supervisor 2>/dev/null || :)"
  if [ -n "$st_pid" ]; then kill -TERM "$st_pid" 2>/dev/null || :; fi
  if [ -n "$st_sup" ]; then kill -TERM "$st_sup" 2>/dev/null || :; fi
  st_wait=0
  while [ "$st_wait" -lt 15 ]; do
    st_app_live="$(read_record "$APP_PID" app 2>/dev/null || :)"
    st_sup_live="$(read_record "$SUP_PID" supervisor 2>/dev/null || :)"
    if [ -z "$st_app_live$st_sup_live" ]; then
      rm -f "$APP_PID" "$SUP_PID"
      say "Octopus stopped; data retained: $DATA_DIR"
      return 0
    fi
    sleep 1; st_wait=$((st_wait + 1))
  done
  say 'Graceful stop timed out after 15 seconds; no SIGKILL was sent.'
  return 1
}

case "${1:-status}" in
  start|stop|restart)
    acquire_lock || { say 'Control lock busy or unavailable.'; exit 1; }
    trap release_lock EXIT
    trap 'exit 1' HUP INT TERM
    case "$1" in start) start_service ;; stop) stop_service ;; restart) stop_service && start_service ;; esac
    ;;
  status)
    cs_pid="$(read_record "$APP_PID" app 2>/dev/null || :)"
    if [ -n "$cs_pid" ]; then say "Octopus running (pid $cs_pid)."; exit 0; fi
    cs_sup="$(read_record "$SUP_PID" supervisor 2>/dev/null || :)"
    if [ -n "$cs_sup" ]; then say 'Octopus supervisor waiting/restarting; application is not running.'; exit 4; fi
    say 'Octopus stopped.'; exit 3
    ;;
  logs) [ ! -f "$LOG" ] || tail -n 100 "$LOG" ;;
  *) say 'Usage: control.sh {start|stop|restart|status|logs}'; exit 2 ;;
esac
