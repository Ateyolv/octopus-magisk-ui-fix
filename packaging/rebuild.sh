#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"
: "${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to NDK r28 or a compatible NDK}"
GO=${GO:-go}
export GOTOOLCHAIN=${GOTOOLCHAIN:-go1.26.10}
export ANDROID_API=28
export VITE_APP_VERSION=v0.13.17.1-magisk.4
export VITE_GITHUB_REPO=https://github.com/xiaocqaq/octopus
pnpm --dir web install --frozen-lockfile
pnpm --dir web run build
mkdir -p packaging/magisk/bin build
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
GOOS=android GOARCH=arm64 CGO_ENABLED=1 GOMAXPROCS=2 "$GO" build -p 2     -trimpath -tags=jsoniter -buildmode=pie     -ldflags="-s -w -X github.com/bestruirui/octopus/internal/conf.Version=$VITE_APP_VERSION -X github.com/bestruirui/octopus/internal/conf.Commit=8b2b901-github-image-merge -X github.com/bestruirui/octopus/internal/conf.Repo=$VITE_GITHUB_REPO"     -o packaging/magisk/bin/octopus .
sha256sum packaging/magisk/bin/octopus
printf '%s
' 'Android binary built. Run the acceptance tests before packaging a distributable module.'
