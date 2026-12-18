# Isolated Linux ARM64 gateway E2E

Run from any directory with Python 3.9+ and an executable **Linux AArch64** build:

```sh
python3 /root/workspace/octopus-build-v013171/packaging/tests/e2e.py \
  --binary /absolute/path/to/linux-arm64/octopus \
  --output-dir /absolute/path/to/a-new-results-directory
```

The output directory must not exist. The script exits 0 only when every executed
check passes and there are no blocked checks; otherwise it exits 1. It creates
`report.json` plus sanitized logs for each gateway process. No random password,
API key, upstream credential or session token is intentionally written to these
artifacts. Runtime SQLite databases and password files live in a private,
marker-checked temporary directory and are removed after the run. Cleanup
failure itself is a failed check. The binary hash is checked throughout.

The CLI refuses non-AArch64 ELF files, Android interpreters and non-Linux ARM64
hosts. It does not install, boot, or flash a Magisk module and cannot establish
native Android compatibility.

Coverage:

- Real initial HTML and every local resource referenced by its script/link/image
  tags; identity and gzip representations are compared.
- Health readiness with `{status: "ok", version: string}`; unauthenticated
  management and model endpoints rejected; `admin/admin` rejected when a random
  `OCTOPUS_INITIAL_ADMIN_PASSWORD_FILE` is provisioned.
- True management payloads create model prices, channels, channel grants,
  failover groups and an API key.
- All 3 client protocols (OpenAI Chat, OpenAI Responses, Anthropic Messages)
  against each of 3 mock upstream protocols, for JSON and SSE: 18 relay requests.
  The mock checks model mapping, prompt preservation, authentication and
  Anthropic version headers. The client checks text, usage and terminal events.
  The mock supports the gateway's forced upstream streaming behavior.
- Total, group, channel and API-key request/token statistics.
- SIGTERM normal exit, two restarts, database entities and statistics surviving,
  password change rejecting the old password before and after restart, and a
  real post-restart relay call.
- Disabled POST update paths, including trailing slash/case/repeated slash
  variants, checked with and without administrator authentication. Redirects
  are not followed; only 403/404/405 are accepted.
- Malformed configuration, unknown database driver, occupied port, missing
  password file and overly permissive password-file mode must exit nonzero.

All LLM traffic uses a mock bound to `127.0.0.1`; no external LLM provider or real
credentials are used. Background behavior built into the tested application is
not a network sandbox. This script is for testing the supplied local binary;
its report is not proof of native Android/Magisk execution.

Syntax/CLI checks:

```sh
python3 -m py_compile packaging/tests/e2e.py
python3 packaging/tests/e2e.py --help
```
