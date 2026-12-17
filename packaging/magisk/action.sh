#!/system/bin/sh
# Explicit Magisk action only: credentials are never emitted by status/logs.
MODDIR="${OCTOPUS_MODULE_DIR:-${0%/*}}"
export OCTOPUS_MODULE_DIR="$MODDIR"
sh "$MODDIR/scripts/control.sh" status || :
DATA_DIR="${OCTOPUS_DATA_DIR:-/data/adb/octopus}"
PASS_FILE="$DATA_DIR/initial-password"
if [ -f "$PASS_FILE" ]; then
  printf '\n初始管理员账号：admin\n初始密码：'
  IFS= read -r password < "$PASS_FILE"
  printf '%s\n' "$password"
  unset password
  printf '改密后此初始密码不再有效。请勿公开此动作的控制台输出。\n'
  printf '访问：http://127.0.0.1:%s/\n' "${OCTOPUS_PORT:-8080}"
else
  printf '\n尚未生成初始密码，请先启动模块。\n'
fi
