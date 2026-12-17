#!/system/bin/sh
# Shared ash-compatible paths, process identities and runtime environment.
umask 077
MODULE_DIR="${OCTOPUS_MODULE_DIR:-$(dirname "$SCRIPT_DIR")}"
DATA_DIR="${OCTOPUS_DATA_DIR:-/data/adb/octopus}"
BIN="${OCTOPUS_BIN:-$MODULE_DIR/bin/octopus}"
CONFIG="$DATA_DIR/config.json"
APP_PID="$DATA_DIR/octopus.pid"
SUP_PID="$DATA_DIR/supervisor.pid"
STOP_FLAG="$DATA_DIR/manual-stop"
LOG="$DATA_DIR/octopus.log"
LOG_MAX=2097152
LOCK="$DATA_DIR/control.lock"
BUSYBOX="${OCTOPUS_BUSYBOX:-}"
if [ -z "$BUSYBOX" ] && [ -x /data/adb/magisk/busybox ]; then BUSYBOX=/data/adb/magisk/busybox; fi
find_executable() {
  fe_name="$1"
  fe_rest="${PATH:-}"
  while :; do
    case "$fe_rest" in
      *:*) fe_dir="${fe_rest%%:*}"; fe_rest="${fe_rest#*:}"; fe_more=1 ;;
      *) fe_dir="$fe_rest"; fe_rest=""; fe_more=0 ;;
    esac
    case "$fe_dir" in
      /*) if [ -x "$fe_dir/$fe_name" ]; then printf '%s\n' "$fe_dir/$fe_name"; return 0; fi ;;
    esac
    [ "$fe_more" -eq 1 ] || break
  done
  return 1
}
if [ -n "$BUSYBOX" ]; then
  SHELL_BIN="$BUSYBOX"
else
  SHELL_BIN=""
  for fe_candidate in /system/bin/sh /bin/sh; do
    if [ -x "$fe_candidate" ]; then SHELL_BIN="$fe_candidate"; break; fi
  done
  [ -n "$SHELL_BIN" ] || SHELL_BIN="$(find_executable sh)" || { printf '%s\n' 'Cannot locate a shell executable.' >&2; exit 2; }
fi
case "$SHELL_BIN" in /*) ;; *) printf '%s\n' 'Shell executable path must be absolute.' >&2; exit 2 ;; esac
[ -x "$SHELL_BIN" ] || { printf '%s\n' 'Shell executable is not executable.' >&2; exit 2; }
export ASH_STANDALONE=1
case "$DATA_DIR:$MODULE_DIR:$BIN" in /*:/*:/*) ;; *) printf '%s\n' 'Runtime paths must be absolute.' >&2; exit 2 ;; esac
# NUL-separated argv is represented as newline records below; reject such paths.
case "$DATA_DIR$MODULE_DIR$BIN$SCRIPT_DIR" in *'
'*) printf '%s\n' 'Newlines in runtime paths are unsupported.' >&2; exit 2 ;; esac

pid_number() { case "${1:-}" in ''|*[!0-9]*) return 1 ;; esac; [ "$1" -gt 1 ] 2>/dev/null; }

process_start() {
  pid_number "$1" || return 1
  [ -r "/proc/$1/stat" ] || return 1
  IFS= read -r ps_line < "/proc/$1/stat" || return 1
  ps_rest="${ps_line##*) }"
  ps_state="${ps_rest%% *}"
  case "$ps_state" in Z|X) return 1 ;; esac
  printf '%s\n' "$ps_rest" | awk '{print $20}'
}

same_start() {
  [ -n "${2:-}" ] || return 1
  [ "$(process_start "$1" 2>/dev/null)" = "$2" ]
}

# Compare real kernel file identity; argv alone is never executable identity.
# proot runs native ELF through a loader: /proc/exe is then that loader. In
# that environment, require an executable mapping of the exact device+inode.
executable_matches() {
  em_pid="$1"; em_file="$2"
  if [ "/proc/$em_pid/exe" -ef "$em_file" ] 2>/dev/null; then return 0; fi
  [ -r "/proc/$em_pid/maps" ] || return 1
  em_meta="$(stat -c '%d %i' "$em_file" 2>/dev/null)" || return 1
  em_dev="${em_meta%% *}"; em_inode="${em_meta#* }"
  em_major=$(( ((em_dev >> 8) & 4095) | ((em_dev >> 32) & 4294963200) ))
  em_minor=$(( (em_dev & 255) | ((em_dev >> 12) & 4294967040) ))
  while read -r em_range em_perms em_offset em_mapdev em_mapinode em_path; do
    case "$em_perms" in *x*) ;; *) continue ;; esac
    [ "$em_mapinode" = "$em_inode" ] || continue
    em_mj="${em_mapdev%:*}"; em_mn="${em_mapdev#*:}"
    [ "$((0x$em_mj))" -eq "$em_major" ] && [ "$((0x$em_mn))" -eq "$em_minor" ] && return 0
  done < "/proc/$em_pid/maps"
  return 1
}

is_app_process() {
  same_start "$1" "$2" || return 1
  executable_matches "$1" "$BIN" || return 1
  tr '\000' '\n' < "/proc/$1/cmdline" 2>/dev/null |
    awk -v bin="$BIN" -v cfg="$CONFIG" '
      NR==1 {if ($0 != bin) bad=1}
      NR==2 {if ($0 != "start") bad=1}
      NR==3 {if ($0 != "--config") bad=1}
      NR==4 {if ($0 != cfg) bad=1; got=1}
      NR>4 && length($0) {bad=1}
      END {exit bad || !got}' || return 1
  same_start "$1" "$2"
}

is_supervisor_process() {
  same_start "$1" "$2" || return 1
  executable_matches "$1" "$SHELL_BIN" || return 1
  tr '\000' '\n' < "/proc/$1/cmdline" 2>/dev/null |
    awk -v script="$SCRIPT_DIR/supervisor.sh" -v shell="$SHELL_BIN" -v bb="$BUSYBOX" '
      NR==1 {if ($0!=shell && (bb=="" || $0!=bb)) bad=1}
      NR==2 {if (bb!="") {if ($0!="ash") bad=1} else {if ($0!=script) bad=1; got=1}}
      NR==3 {if (bb!="") {if ($0!=script) bad=1; got=1} else if (length($0)) bad=1}
      NR>3 && length($0) {bad=1}
      END {exit bad || !got}' || return 1
  same_start "$1" "$2"
}

write_record() {
  wr_start="$(process_start "$2")" || return 1
  [ -n "$wr_start" ] || return 1
  printf '%s\n%s\n' "$2" "$wr_start" > "$1.tmp.$$" || return 1
  chmod 600 "$1.tmp.$$" || return 1
  mv -f "$1.tmp.$$" "$1"
}

read_record() {
  [ -r "$1" ] || return 1
  rr_pid="$(awk 'NR==1 {print; exit}' "$1")"
  rr_start="$(awk 'NR==2 {print; exit}' "$1")"
  case "$2" in
    app) is_app_process "$rr_pid" "$rr_start" || return 1 ;;
    supervisor) is_supervisor_process "$rr_pid" "$rr_start" || return 1 ;;
    *) return 1 ;;
  esac
  printf '%s' "$rr_pid"
}

module_stopped() { [ -e "$STOP_FLAG" ] || [ -e "$MODULE_DIR/disable" ] || [ -e "$MODULE_DIR/remove" ]; }

rotate_log() {
  [ -f "$LOG" ] || return 0
  rl_size="$(wc -c < "$LOG" | tr -d ' ')"
  [ "$rl_size" -ge "$LOG_MAX" ] || return 0
  [ ! -f "$LOG.2" ] || cp "$LOG.2" "$LOG.3"
  [ ! -f "$LOG.1" ] || cp "$LOG.1" "$LOG.2"
  tail -c "$LOG_MAX" "$LOG" > "$LOG.1"
  : > "$LOG"
}

launch_environment() {
  export TMPDIR="$DATA_DIR/tmp" OCTOPUS_INITIAL_ADMIN_PASSWORD_FILE="$DATA_DIR/initial-password"
  export OCTOPUS_DATABASE_PATH="$DATA_DIR/data/data.db"
  mkdir -p "$TMPDIR" "$DATA_DIR/data" || return 1
  chmod 700 "$DATA_DIR" "$TMPDIR" "$DATA_DIR/data" || return 1
  if [ -n "${OCTOPUS_PORT:-}" ]; then export OCTOPUS_SERVER_PORT="$OCTOPUS_PORT"; fi
  if [ -z "${TZ:-}" ] && command -v getprop >/dev/null 2>&1; then TZ="$(getprop persist.sys.timezone 2>/dev/null)"; fi
  if [ -n "${TZ:-}" ]; then export TZ; fi
  le_ca=""
  for le_dir in /apex/com.android.conscrypt/cacerts /system/etc/security/cacerts; do
    [ ! -d "$le_dir" ] || le_ca="${le_ca}${le_ca:+:}$le_dir"
  done
  if [ -n "$le_ca" ]; then export SSL_CERT_DIR="$le_ca"; fi
}
