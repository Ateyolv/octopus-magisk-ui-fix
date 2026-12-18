#!/system/bin/sh
# Magisk late_start service. Wait a bounded time for Android boot completion.
MODDIR="${0%/*}"
export OCTOPUS_MODULE_DIR="$MODDIR"

(
n=0
while [ "$n" -lt 45 ]; do
  [ "$(getprop sys.boot_completed 2>/dev/null)" = "1" ] && break
  sleep 2
  n=$((n + 1))
done

[ -e "$MODDIR/disable" ] && exit 0
[ -e "$MODDIR/remove" ] && exit 0
sh "$MODDIR/scripts/control.sh" start >/dev/null 2>&1
) </dev/null >/dev/null 2>&1 &
exit 0
