#!/bin/sh
set -eu
: "${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to an Android NDK directory}"
NDK_LLVM="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64"
CLANG_RESOURCE=""
for candidate in "$NDK_LLVM"/lib/clang/*; do
    [ ! -d "$candidate" ] || CLANG_RESOURCE="$candidate"
done
[ -n "$CLANG_RESOURCE" ] || { echo "NDK compiler-rt resource directory missing" >&2; exit 1; }
exec "${HOST_CLANG:-/usr/lib/llvm-18/bin/clang}"     --target="aarch64-linux-android${ANDROID_API:-28}"     --sysroot="$NDK_LLVM/sysroot" -resource-dir="$CLANG_RESOURCE"     -rtlib=compiler-rt "$@"
