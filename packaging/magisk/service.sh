#!/system/bin/sh
# Magisk/KernelSU late_start service. Wait for Android boot completion, then
# launch through fixed system paths because the boot environment may have no PATH.
MODDIR="${0%/*}"
SYSTEM_SHELL=/system/bin/sh
export OCTOPUS_MODULE_DIR="$MODDIR"
export OCTOPUS_SHELL="$SYSTEM_SHELL"
export OCTOPUS_NOHUP=/system/bin/nohup
export PATH=/system/bin:/system/xbin:/vendor/bin

(
  n=0
  while [ "$n" -lt 45 ]; do
    [ "$(getprop sys.boot_completed 2>/dev/null)" = "1" ] && break
    sleep 2
    n=$((n + 1))
  done

  [ -e "$MODDIR/disable" ] && exit 0
  [ -e "$MODDIR/remove" ] && exit 0

  DATA_DIR=/data/adb/octopus
  mkdir -p "$DATA_DIR" 2>/dev/null || exit 1
  chmod 700 "$DATA_DIR" 2>/dev/null || exit 1
  # Keep boot failures diagnosable without exposing passwords or request bodies.
  "$SYSTEM_SHELL" "$MODDIR/scripts/control.sh" start >> "$DATA_DIR/service.log" 2>&1
) </dev/null >/dev/null 2>&1 &
exit 0
