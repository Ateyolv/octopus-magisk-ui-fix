#!/bin/sh
# Validate the real staged module payload without installing it or touching /data.
set -eu
[ "$#" -eq 1 ] || { printf 'Usage: %s MODULE_STAGING_DIR\n' "$0" >&2; exit 2; }
MODPATH="$1"
[ -d "$MODPATH" ] || { printf 'Missing module staging directory: %s\n' "$MODPATH" >&2; exit 2; }
case "$MODPATH" in
  "$RUNNER_TEMP"/*) ;;
  *) printf 'Refusing to validate unexpected staging path: %s\n' "$MODPATH" >&2; exit 2 ;;
esac
export MODPATH
export OCTOPUS_OLD_MODULE_DIR="$RUNNER_TEMP/octopus-no-existing-module"
ui_print() { :; }
abort() { printf '%s\n' "$*" >&2; exit 1; }
getprop() {
  case "$1" in
    ro.product.cpu.abi) printf '%s\n' arm64-v8a ;;
    ro.build.version.sdk) printf '%s\n' 28 ;;
    *) return 0 ;;
  esac
}
set_perm() { :; }
set_perm_recursive() { :; }
. "$MODPATH/customize.sh"
printf '%s\n' 'PASS: staged payload passes installer checks (no install performed)'
