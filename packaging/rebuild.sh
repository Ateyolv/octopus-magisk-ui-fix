#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"
: "${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to NDK r28 or a compatible NDK}"
GO=${GO:-go}
export GOTOOLCHAIN=${GOTOOLCHAIN:-go1.26.10}
export ANDROID_API=28
BASE_APP_VERSION=${VITE_APP_VERSION:-v0.13.17.1-magisk.1}
BUILD_COMMIT=$(git rev-parse --short=12 HEAD 2>/dev/null || true)
if [ -n "$BUILD_COMMIT" ]; then
    export VITE_APP_VERSION="$BASE_APP_VERSION-$BUILD_COMMIT"
else
    export VITE_APP_VERSION="$BASE_APP_VERSION"
fi
export VITE_GITHUB_REPO=https://github.com/xiaocqaq/octopus
pnpm --dir web install --frozen-lockfile
pnpm --dir web run build
mkdir -p packaging/magisk/bin build
OUTPUT_BINARY=${OCTOPUS_BINARY_OUT:-packaging/magisk/bin/octopus}
case "$OUTPUT_BINARY" in /*) ;; *) OUTPUT_BINARY="$ROOT/$OUTPUT_BINARY" ;; esac
OUTPUT_DIR=$(dirname -- "$OUTPUT_BINARY")
mkdir -p "$OUTPUT_DIR"
if [ -e "$OUTPUT_BINARY" ]; then
    echo "Refusing to overwrite existing Android binary: $OUTPUT_BINARY" >&2
    exit 1
fi
case "$(uname -m)" in
    aarch64|arm64)
        export CC="$ROOT/packaging/android-cc.sh"
        export CGO_LDFLAGS="-fuse-ld=${HOST_LLD:-/usr/bin/ld.lld-18} -Wl,-z,max-page-size=16384"
        ;;
    x86_64)
        export CC="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android28-clang"
        export CGO_LDFLAGS="-Wl,-z,max-page-size=16384"
        ;;
    *) echo "Unsupported build host CPU" >&2; exit 1 ;;
esac
if [ ! -c /dev/null ]; then
    export OCTOPUS_REAL_CC="$CC"
    export CC="$ROOT/packaging/cc-discard.py"
fi
GOOS=android GOARCH=arm64 CGO_ENABLED=1 GOMAXPROCS=2 "$GO" build -p 2     -trimpath -tags=jsoniter -buildmode=pie     -ldflags="-s -w -X github.com/bestruirui/octopus/internal/conf.Version=$VITE_APP_VERSION -X github.com/bestruirui/octopus/internal/conf.Commit=8b2b901-magisk1 -X github.com/bestruirui/octopus/internal/conf.Repo=$VITE_GITHUB_REPO"     -o "$OUTPUT_BINARY" .
sha256sum "$OUTPUT_BINARY"
printf '%s
' 'Android binary built. Run the acceptance tests before packaging a distributable module.'
