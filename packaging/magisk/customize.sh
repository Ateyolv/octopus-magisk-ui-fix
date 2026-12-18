#!/system/bin/sh
# Magisk installer entrypoint. Keep this file POSIX ash compatible.

ui_print "*******************************"
ui_print " Octopus v0.13.17.1-magisk.5 (ARM64)"
ui_print "*******************************"

ARCH="$(getprop ro.product.cpu.abi 2>/dev/null)"
case "$ARCH" in
  arm64-v8a|arm64) ;;
  *) abort "Octopus module supports ARM64 only (detected: ${ARCH:-unknown})." ;;
esac

SDK="$(getprop ro.build.version.sdk 2>/dev/null)"
case "$SDK" in ''|*[!0-9]*) abort "Cannot determine Android SDK level." ;; esac
[ "$SDK" -ge 28 ] || abort "Android 9 / API 28 or newer is required (detected API $SDK)."

[ -f "$MODPATH/SHA256SUMS" ] || abort "Missing package SHA256SUMS manifest."
command -v sha256sum >/dev/null 2>&1 || abort "sha256sum is unavailable in installer environment."
cd "$MODPATH" || abort "Cannot enter module directory."
for required in module.prop skip_mount customize.sh service.sh action.sh uninstall.sh config.json scripts/control.sh scripts/supervisor.sh scripts/runtime.sh bin/octopus bin/octopus.sha256; do
  awk -v name="$required" '$2 == name || $2 == "./" name { found=1 } END { exit !found }' SHA256SUMS || abort "SHA256SUMS does not cover $required."
done
sha256sum -c SHA256SUMS >/dev/null 2>&1 || abort "Module payload SHA-256 verification failed."

BIN="$MODPATH/bin/octopus"
HASH_FILE="$MODPATH/bin/octopus.sha256"
[ -f "$BIN" ] || abort "Missing bundled bin/octopus."
[ -f "$HASH_FILE" ] || abort "Missing bundled bin/octopus.sha256."
EXPECTED="$(awk 'NR==1 {print $1}' "$HASH_FILE" 2>/dev/null)"
case "$EXPECTED" in
  ''|*[!0-9a-fA-F]*) abort "Invalid SHA-256 in bin/octopus.sha256." ;;
esac
[ "${#EXPECTED}" -eq 64 ] || abort "Invalid SHA-256 length in bin/octopus.sha256."
ACTUAL="$(sha256sum "$BIN" 2>/dev/null | awk 'NR==1 {print $1}')"
[ "$ACTUAL" = "$EXPECTED" ] || abort "Bundled octopus binary SHA-256 mismatch."

# Stop the active version before an upgrade; never replace a running executable.
OLD_MODULE="${OCTOPUS_OLD_MODULE_DIR:-/data/adb/modules/octopus}"
if [ -f "$OLD_MODULE/scripts/control.sh" ]; then
  OCTOPUS_MODULE_DIR="$OLD_MODULE" sh "$OLD_MODULE/scripts/control.sh" stop || abort "Existing Octopus did not stop gracefully; upgrade aborted."
fi

set_perm_recursive "$MODPATH" 0 0 0755 0644
set_perm "$MODPATH/customize.sh" 0 0 0755
set_perm "$MODPATH/service.sh" 0 0 0755
set_perm "$MODPATH/action.sh" 0 0 0755
set_perm "$MODPATH/uninstall.sh" 0 0 0755
set_perm_recursive "$MODPATH/scripts" 0 0 0755 0755
set_perm "$MODPATH/bin/octopus" 0 0 0755
set_perm "$MODPATH/bin/octopus.sha256" 0 0 0644
ui_print "ARM64 binary SHA-256 verified."
ui_print "Data is stored persistently in /data/adb/octopus."
