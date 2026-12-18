#!/system/bin/sh
# Stop the managed process on module removal or upgrade; retain user data.
MODDIR="${0%/*}"
export OCTOPUS_MODULE_DIR="$MODDIR"
"$MODDIR/scripts/control.sh" stop >/dev/null 2>&1
exit 0
