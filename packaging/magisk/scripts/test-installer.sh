#!/bin/sh
# Isolated installer tests: no access to real /data paths or live modules.
set -eu
HERE="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d /tmp/octopus-installer-test.XXXXXX)"
cleanup() {
  case "$TMP" in /tmp/octopus-installer-test.*) rm -rf "$TMP" ;; *) exit 1 ;; esac
}
trap cleanup EXIT HUP INT TERM
MODPATH="$TMP/module"
mkdir -p "$MODPATH/scripts" "$MODPATH/bin"
for f in module.prop skip_mount customize.sh service.sh action.sh uninstall.sh config.json; do cp "$HERE/$f" "$MODPATH/$f"; done
for f in control.sh supervisor.sh runtime.sh; do cp "$HERE/scripts/$f" "$MODPATH/scripts/$f"; done
printf 'test binary placeholder\n' > "$MODPATH/bin/octopus"
(cd "$MODPATH" && sha256sum bin/octopus > bin/octopus.sha256)
(cd "$MODPATH" && sha256sum module.prop skip_mount customize.sh service.sh action.sh uninstall.sh config.json scripts/control.sh scripts/supervisor.sh scripts/runtime.sh bin/octopus bin/octopus.sha256 > SHA256SUMS)
cat > "$TMP/harness.sh" <<'HARNESS'
#!/bin/sh
set -eu
getprop() {
  case "$1" in
    ro.product.cpu.abi) printf '%s\n' "${TEST_ARCH:-arm64-v8a}" ;;
    ro.build.version.sdk) printf '%s\n' "${TEST_SDK:-28}" ;;
  esac
}
ui_print() { :; }
abort() { printf '%s\n' "$*" >&2; exit 1; }
set_perm() { :; }
set_perm_recursive() { :; }
export OCTOPUS_OLD_MODULE_DIR="$MODPATH/no-old-module"
. "$MODPATH/customize.sh"
HARNESS
export MODPATH
sh "$TMP/harness.sh"
if TEST_ARCH=x86_64 sh "$TMP/harness.sh" > "$TMP/arch.log" 2>&1; then printf 'Unsupported architecture accepted\n'; exit 1; fi
if TEST_SDK=27 sh "$TMP/harness.sh" > "$TMP/sdk.log" 2>&1; then printf 'Old Android API accepted\n'; exit 1; fi
if TEST_SDK=unknown sh "$TMP/harness.sh" > "$TMP/sdk-unknown.log" 2>&1; then printf 'Unknown Android API accepted\n'; exit 1; fi
printf 'corruption\n' >> "$MODPATH/bin/octopus"
if sh "$TMP/harness.sh" > "$TMP/corrupt.log" 2>&1; then printf 'Corrupted binary accepted\n'; exit 1; fi
printf 'test binary placeholder\n' > "$MODPATH/bin/octopus"
printf '\n# modified\n' >> "$MODPATH/scripts/control.sh"
if sh "$TMP/harness.sh" > "$TMP/script.log" 2>&1; then printf 'Corrupted script accepted\n'; exit 1; fi
cp "$HERE/scripts/control.sh" "$MODPATH/scripts/control.sh"
# Regenerate the package manifest but leave the dedicated binary hash invalid.
printf '%064d  bin/octopus\n' 0 > "$MODPATH/bin/octopus.sha256"
(cd "$MODPATH" && sha256sum module.prop skip_mount customize.sh service.sh action.sh uninstall.sh config.json scripts/control.sh scripts/supervisor.sh scripts/runtime.sh bin/octopus bin/octopus.sha256 > SHA256SUMS)
if sh "$TMP/harness.sh" > "$TMP/hash.log" 2>&1; then printf 'Invalid dedicated binary hash accepted\n'; exit 1; fi
printf '%s\n' 'PASS: valid installer, ARM64 + API28 gate, corrupted binary/runtime script rejection, dedicated binary hash rejection'
