# Octopus Magisk 模块（ARM64）

这是 Octopus v0.13.17.1-magisk.5 的 **service-only** 模块：不挂载系统文件、不用 Zygisk、不调用 `su`，不修改系统设置、SELinux 或防火墙。仅支持 ARM64 与 Android 9/API 28 及以上；服务默认监听 `127.0.0.1:8080`。

## 开机启动和首次登录

通过 Magisk 安装 ZIP 并重启后，模块会在 late_start 阶段等待系统启动完成（最多 90 秒），随后后台启动 Octopus 并由 supervisor 管理异常退出。Magisk 的「操作」动作可在**本次控制台输出**里查看随机生成的初始管理员密码；账号为 `admin`。这是特意由用户点击后才显示的密码，不写入服务日志、status 输出或 logs 输出。完成首次登录后请立即修改密码；**改密后初始密码不再有效**，不要公开该动作的控制台输出。

管理界面默认是 `http://127.0.0.1:8080/`，仅本机回环接口可访问；本模块不会开放网络端口或自动打开浏览器。

管理 API 支持聊天、Responses、Anthropic 消息以及 OpenAI 图片生成/编辑端点（`/v1/images/generations`、`/v1/images/edits`）；图片请求使用分组授权与成员故障转移，保留请求取消和统计。

## 数据与生命周期

配置、SQLite 数据库、随机密码、临时目录、PID 和日志都位于持久目录 `/data/adb/octopus/`，不会放在模块目录里。配置模板 `/data/adb/octopus/config.json` 默认绑定 `127.0.0.1:8080`。密码文件为 `/data/adb/octopus/initial-password`，权限为 `0600`；数据目录权限为 `0700`。开机脚本的启动诊断写入 `/data/adb/octopus/service.log`。

升级前安装器会尝试优雅停止旧服务；停止失败则中止升级，避免覆盖仍在运行的程序。卸载会停止服务，但**升级和卸载均保留 `/data/adb/octopus/` 中的数据**，如需清除需用户自行决定并处理。禁用或待移除标记会阻止/停止服务。控制命令：

- `scripts/control.sh start|stop|restart|status|logs`
- `stop` 只发送 `SIGTERM`，等待最多 15 秒，不会默认发 `SIGKILL`。
- 异常退出采用递增退避，最多启动 5 次；手动 stop 不会被 supervisor 重启。
- 日志在 2 MiB 左右轮转，保留至多 3 个归档；`logs` 仅显示最近 100 行且不显示初始密码。

## 构建与验证

本包二进制针对 Android/Bionic `arm64`、API 28，使用 CGO 系统 DNS resolver 和 16 KiB ELF 页面布局构建。需要 Go 1.26.10、Node.js 24、pnpm 11 和 Android NDK r28c；在 ARM64 Linux 构建机设置 `ANDROID_NDK_HOME` 后运行：

```sh
export ANDROID_NDK_HOME=/path/to/android-ndk-r28c
export GOPROXY=https://goproxy.cn,direct
packaging/rebuild.sh
```

`packaging/rebuild.sh` 会按锁文件构建前端，再编译 Android ARM64 PIE。NDK 原生 Clang 可运行时使用 NDK 自带编译器；在 ARM64 主机上也可用 `packaging/android-cc.sh` 搭配本机 Clang 18 与 LLD 18。proot 里没有真正 `/dev/null` 字符设备时，脚本用 `packaging/cc-discard.py` 隔离 C 编译器探测输出。

仓库同时提供 `packaging/tests/e2e.py`，以 Linux ARM64 同源构建和 loopback mock 做 API 端到端测试；`packaging/magisk/scripts/test-busybox.sh` 在 BusyBox ash 下验证模块安装器及生命周期。它们不能替代目标手机上的 Magisk 刷入、SELinux、开机服务、DNS/TLS 和 LAN 行为测试。

此模块没有内置在线自更新；请通过 Magisk 管理模块版本。源码和相关第三方许可随源代码包提供。
