#!/usr/bin/env python3
"""Hermetic Octopus gateway E2E. Python standard library; Linux binaries only.

Run: python3 packaging/tests/e2e.py --binary /absolute/linux-arm64/octopus
No Android execution or Magisk installation is performed. All LLM traffic goes
only to a local mock. Runtime data and credentials are deleted after execution;
only sanitized JSON evidence and process logs remain in --output-dir.
"""
import argparse
import gzip
import hashlib
import http.client
import http.server
import json
import os
from pathlib import Path
import platform
import re
import secrets
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit

FORMATS = {"chat": ("/v1/chat/completions", 2), "responses": ("/v1/responses", 4),
           "messages": ("/v1/messages", 8)}
PROMPT = "octopus-local-e2e-prompt"
ANSWER = "Octopus mock reply"


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as src:
        for block in iter(lambda: src.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def require(condition, message):
    if not condition:
        raise AssertionError(message)


class Redactor:
    def __init__(self):
        self.secrets = set()
        self.lock = threading.Lock()

    def add(self, value):
        if value:
            with self.lock:
                self.secrets.add(value)
        return value

    def text(self, value):
        with self.lock:
            for secret in sorted(self.secrets, key=len, reverse=True):
                value = value.replace(secret, "[REDACTED]")
        value = re.sub(r"eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", "[JWT REDACTED]", value)
        value = re.sub(r"(?i)((?:authorization|x-api-key|cookie|set-cookie)\s*[:=]\s*)[^\r\n]+", r"\1[REDACTED]", value)
        return value


class Client:
    def __init__(self, port, redactor):
        self.port, self.redactor, self.cookie = port, redactor, ""

    def request(self, method, path, payload=None, auth=False, headers=None, timeout=20):
        hdr = {"Content-Type": "application/json", "Accept-Encoding": "identity"}
        hdr.update(headers or {})
        if auth:
            require(bool(self.cookie), "authenticated request lacks login cookie")
            hdr["Cookie"] = self.cookie
        body = None if payload is None else json.dumps(payload).encode()
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        try:
            conn.request(method, path, body=body, headers=hdr)
            res = conn.getresponse()
            status, response_headers, data = res.status, dict(res.getheaders()), res.read(16 * 1024 * 1024 + 1)
            require(len(data) <= 16 * 1024 * 1024, "response exceeds safety limit")
            cookie = res.getheader("Set-Cookie")
            if cookie:
                candidate = cookie.split(";", 1)[0]
                self.redactor.add(candidate)
                if candidate.startswith("auth="):
                    self.redactor.add(candidate[5:])
                    self.cookie = candidate
            if response_headers.get("Content-Encoding", "").lower() == "gzip":
                data = gzip.decompress(data)
            return status, response_headers, data
        finally:
            conn.close()

    def api(self, method, path, payload=None, auth=True):
        status, _, body = self.request(method, path, payload, auth)
        require(status == 200, f"{method} {path} returned HTTP {status}: {self.redactor.text(body.decode(errors='replace'))[:300]}")
        doc = json.loads(body)
        require(doc.get("code") == 200, f"{path} did not return successful response envelope")
        return doc.get("data")

    def login(self, password, expected=200):
        self.cookie = ""
        status, _, _ = self.request("POST", "/api/v1/user/login", {"username": "admin", "password": password, "expire": 3600})
        require(status == expected, f"login expected HTTP {expected}, got {status}")
        if expected == 200:
            require(self.cookie.startswith("auth=") and len(self.cookie) > 10, "successful login omitted auth cookie")
        return {"status": status}


class Assets(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs = set()

    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        if tag in ("script", "img", "source") and attr.get("src"):
            self.refs.add(attr["src"])
        if tag == "link" and attr.get("href"):
            self.refs.add(attr["href"])


def mock_response(fmt, model):
    if fmt == "chat":
        return {"id": "chatcmpl_local", "object": "chat.completion", "created": 1789784000, "model": model,
                "choices": [{"index": 0, "message": {"role": "assistant", "content": ANSWER}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 12, "completion_tokens": 4, "total_tokens": 16}}
    if fmt == "responses":
        return {"id": "resp_local", "object": "response", "created_at": 1789784000, "model": model, "status": "completed",
                "output": [{"id": "msg_local", "type": "message", "role": "assistant", "status": "completed",
                            "content": [{"type": "output_text", "text": ANSWER, "annotations": []}]}],
                "usage": {"input_tokens": 12, "output_tokens": 4, "total_tokens": 16}}
    return {"id": "msg_local", "type": "message", "role": "assistant", "model": model,
            "content": [{"type": "text", "text": ANSWER}], "stop_reason": "end_turn", "stop_sequence": None,
            "usage": {"input_tokens": 12, "output_tokens": 4}}


def mock_stream(fmt, model):
    events = []
    def emit(kind, value):
        if kind:
            value["type"] = kind
        events.append((kind, value))
    finish = mock_response(fmt, model)
    if fmt == "chat":
        def chunk(delta, reason=None):
            emit("", {"id": "chatcmpl_local", "object": "chat.completion.chunk", "created": 1789784000, "model": model,
                      "choices": [{"index": 0, "delta": delta, "finish_reason": reason}]})
        chunk({"role": "assistant", "content": ""})
        chunk({"content": "Octopus mock "})
        chunk({"content": "reply"})
        chunk({}, "stop")
        emit("", {"id": "chatcmpl_local", "object": "chat.completion.chunk", "created": 1789784000,
                  "model": model, "choices": [], "usage": finish["usage"]})
    elif fmt == "responses":
        def ev(kind, value):
            value["sequence_number"] = len(events)
            emit(kind, value)
        ev("response.created", {"response": {"id": "resp_local", "object": "response", "created_at": 1789784000,
                                            "status": "in_progress", "model": model, "output": []}})
        item = finish["output"][0]
        ev("response.output_item.added", {"output_index": 0, "item": {"id": "msg_local", "type": "message", "role": "assistant", "status": "in_progress", "content": []}})
        ev("response.content_part.added", {"output_index": 0, "item_id": "msg_local", "content_index": 0,
                                           "part": {"type": "output_text", "text": "", "annotations": []}})
        for text in ("Octopus mock ", "reply"):
            ev("response.output_text.delta", {"output_index": 0, "item_id": "msg_local", "content_index": 0, "delta": text})
        ev("response.output_text.done", {"output_index": 0, "item_id": "msg_local", "content_index": 0, "text": ANSWER})
        ev("response.content_part.done", {"output_index": 0, "item_id": "msg_local", "content_index": 0, "part": item["content"][0]})
        ev("response.output_item.done", {"output_index": 0, "item": item})
        ev("response.completed", {"response": finish})
    else:
        emit("message_start", {"message": {"id": "msg_local", "type": "message", "role": "assistant", "model": model,
                                           "content": [], "stop_reason": None, "usage": {"input_tokens": 12, "output_tokens": 0}}})
        emit("content_block_start", {"index": 0, "content_block": {"type": "text", "text": ""}})
        for text in ("Octopus mock ", "reply"):
            emit("content_block_delta", {"index": 0, "delta": {"type": "text_delta", "text": text}})
        emit("content_block_stop", {"index": 0})
        emit("message_delta", {"delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 4}})
        emit("message_stop", {})
    wire = []
    for kind, value in events:
        wire.append((("event: " + kind + "\n") if kind else "") + "data: " + json.dumps(value) + "\n\n")
    if fmt == "chat":
        wire.append("data: [DONE]\n\n")
    return wire


class MockLLM(http.server.ThreadingHTTPServer):
    daemon_threads = True
    def __init__(self, credential):
        super().__init__(("127.0.0.1", 0), MockHandler)
        self.credential, self.calls, self.lock = credential, [], threading.Lock()


class MockHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *_):
        pass

    def do_POST(self):
        status, error, fmt, streaming, model = 200, "", None, False, None
        try:
            fmt = next(k for k, v in FORMATS.items() if v[0] == self.path)
            size = int(self.headers.get("Content-Length", "0"))
            require(0 < size <= 1024 * 1024, "invalid mock body size")
            payload = json.loads(self.rfile.read(size))
            model, streaming = payload.get("model"), payload.get("stream") is True
            require(model == "upstream-" + fmt, "model mapping mismatch")
            require(PROMPT in json.dumps(payload), "prompt missing during protocol conversion")
            actual = self.headers.get("x-api-key") if fmt == "messages" else self.headers.get("Authorization", "").removeprefix("Bearer ")
            require(actual == self.server.credential, "upstream credential mismatch")
            if fmt == "messages":
                require(bool(self.headers.get("anthropic-version")), "Anthropic version missing")
        except Exception as exc:
            status, error = 400, str(exc)
        record = {"protocol": fmt, "stream": streaming, "status": status, "model": model, "error": error}
        with self.server.lock:
            self.server.calls.append(record)
        if status != 200:
            body = json.dumps({"error": {"message": error}}).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream" if streaming else "application/json")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        if streaming:
            for frame in mock_stream(fmt, model):
                self.wfile.write(frame.encode())
                self.wfile.flush()
        else:
            self.wfile.write(json.dumps(mock_response(fmt, model)).encode())


class Runner:
    def __init__(self, args):
        self.args, self.redactor = args, Redactor()
        self.checks, self.children, self.groups = [], [], {}
        self.proc, self.mock, self.root = None, None, None
        self.output = Path(args.output_dir).expanduser().resolve()
        require(not self.output.exists(), "output directory already exists; choose a fresh path")
        self.output.mkdir(parents=True, mode=0o700)
        self.binary = Path(args.binary).expanduser().resolve(strict=True)
        self.initial_hash = sha256(self.binary)
        self.password = self.redactor.add(secrets.token_urlsafe(30))
        self.new_password = self.redactor.add(secrets.token_urlsafe(30))
        self.upstream_key = self.redactor.add("local-only-" + secrets.token_urlsafe(24))
        self.api_key = self.redactor.add("sk-e2e-" + secrets.token_urlsafe(30))
        self.started = datetime.now(timezone.utc).isoformat()
        self.before_stats = None

    def check(self, name, fn):
        begin = time.monotonic()
        try:
            detail = fn()
            result = {"name": name, "status": "pass", "evidence": detail or {}}
        except Exception as exc:
            result = {"name": name, "status": "fail", "error": self.redactor.text(f"{type(exc).__name__}: {exc}")}
        result["duration_seconds"] = round(time.monotonic() - begin, 3)
        self.checks.append(result)
        print(json.dumps(result, ensure_ascii=False), flush=True)
        return result["status"] == "pass"

    def blocked(self, name, reason):
        self.checks.append({"name": name, "status": "blocked", "error": reason})

    def validate_binary(self):
        require(os.access(self.binary, os.X_OK), "binary is not executable")
        with self.binary.open("rb") as src:
            header = src.read(64)
            require(header[:4] == b"\x7fELF" and header[4:6] == b"\x02\x01", "expected ELF64 little-endian Linux binary")
            require(struct.unpack_from("<H", header, 18)[0] == 183, "expected AArch64 ELF")
            phoff, phentsize, phnum = struct.unpack_from("<Q", header, 32)[0], struct.unpack_from("<H", header, 54)[0], struct.unpack_from("<H", header, 56)[0]
            for index in range(phnum):
                src.seek(phoff + index * phentsize)
                entry = src.read(phentsize)
                if len(entry) >= 56 and struct.unpack_from("<I", entry)[0] == 3:
                    offset, size = struct.unpack_from("<Q", entry, 8)[0], struct.unpack_from("<Q", entry, 32)[0]
                    require(size < 4096, "invalid ELF interpreter size")
                    src.seek(offset)
                    interp = src.read(size).decode(errors="replace").strip("\0")
                    require(interp.startswith("/lib") and "android" not in interp, "Android or unknown interpreter refused")
        require(platform.system() == "Linux" and platform.machine().lower() in ("aarch64", "arm64"), "native Linux ARM64 host required; Android binary execution is not supported")
        return {"sha256": self.initial_hash, "elf": "Linux AArch64", "host": platform.machine()}

    def setup(self):
        base = Path(tempfile.gettempdir()).resolve()
        self.root = Path(tempfile.mkdtemp(prefix="octopus-e2e-", dir=base)).resolve()
        require(self.root.parent == base and self.root.name.startswith("octopus-e2e-") and not self.root.is_symlink(), "temporary path validation failed")
        self.marker = secrets.token_hex(16)
        (self.root / ".e2e-owned").write_text(self.marker)
        os.chmod(self.root, 0o700)
        self.work = self.root / "main"
        self.work.mkdir()
        self.password_file = self.work / "initial-password"
        self.password_file.write_text(self.password + "\n")
        self.password_file.chmod(0o600)
        self.mock = MockLLM(self.upstream_key)
        self.mock_thread = threading.Thread(target=self.mock.serve_forever, daemon=True)
        self.mock_thread.start()
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        self.port = sock.getsockname()[1]
        sock.close()
        self.client = Client(self.port, self.redactor)
        self.config = self.work / "config.json"
        self.write_config(self.config, self.port, self.work / "gateway.db")
        return {"runtime_isolation": True, "mock_host": "127.0.0.1", "gateway_port": self.port, "mock_port": self.mock.server_port}

    def write_config(self, path, port, dbpath, dbtype="sqlite"):
        path.write_text(json.dumps({"server": {"host": "127.0.0.1", "port": port},
                                    "database": {"type": dbtype, "path": str(dbpath)}, "log": {"level": "info"}}))
        path.chmod(0o600)

    def spawn(self, name, work, config, password_file=None):
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith("OCTOPUS_")}
        env["OCTOPUS_INITIAL_ADMIN_PASSWORD_FILE"] = str(password_file or self.password_file)
        env["NO_PROXY"] = env["no_proxy"] = "127.0.0.1,localhost,::1"
        logpath = self.output / (name + ".log")
        proc = subprocess.Popen([str(self.binary), "start", "--config", str(config)], cwd=work, env=env,
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
        def pump():
            with logpath.open("w", encoding="utf-8") as log:
                for line in iter(proc.stdout.readline, b""):
                    log.write(self.redactor.text(line.decode(errors="replace")))
                    log.flush()
            proc.stdout.close()
        thread = threading.Thread(target=pump, daemon=True)
        thread.start()
        self.children.append((proc, thread, name))
        return proc

    def start(self, label):
        self.proc = self.spawn(label, self.work, self.config)
        deadline = time.monotonic() + self.args.startup_timeout
        last = "not contacted"
        while time.monotonic() < deadline:
            require(self.proc.poll() is None, f"gateway exited during startup with code {self.proc.returncode}")
            try:
                status, _, body = self.client.request("GET", "/healthz", timeout=1)
                doc = json.loads(body)
                if status == 200 and doc.get("status") == "ok" and isinstance(doc.get("version"), str):
                    self.health_version = doc["version"]
                    require(self.proc.poll() is None, "process exited after health check")
                    return {"status": status, "version": self.health_version}
                last = f"health HTTP {status}, schema mismatch"
            except (OSError, ValueError, http.client.HTTPException) as exc:
                last = type(exc).__name__
            time.sleep(0.1)
        raise AssertionError("startup deadline expired: " + last)

    def stop(self):
        require(self.proc is not None and self.proc.poll() is None, "gateway was not running before SIGTERM")
        self.proc.send_signal(signal.SIGTERM)
        try:
            code = self.proc.wait(timeout=self.args.shutdown_timeout)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait(timeout=5)
            raise AssertionError("SIGTERM did not exit within shutdown deadline; forced SIGKILL")
        require(code == 0, f"SIGTERM expected normal exit 0, got {code}")
        require(sha256(self.binary) == self.initial_hash, "binary hash changed")
        return {"exit_code": code, "signal": "SIGTERM", "binary_unchanged": True}

    def assets(self):
        status, headers, body = self.client.request("GET", "/")
        require(status == 200 and "text/html" in headers.get("Content-Type", ""), f"root HTML unavailable: HTTP {status}")
        require(b"<html" in body.lower() and b"<script" in body.lower(), "initial page is not application HTML")
        parser = Assets()
        parser.feed(body.decode())
        local, external = [], []
        for ref in sorted(parser.refs):
            url = urlsplit(urljoin(f"http://127.0.0.1:{self.port}/", ref))
            if url.hostname != "127.0.0.1" or url.port != self.port:
                external.append(ref)
                continue
            path = url.path + (("?" + url.query) if url.query else "")
            status, hdr, raw = self.client.request("GET", path)
            require(status == 200 and bool(raw), f"HTML resource unavailable: {path}, HTTP {status}")
            if url.path.endswith((".js", ".css")):
                require("text/html" not in hdr.get("Content-Type", ""), f"resource returned HTML fallback: {path}")
            status_gz, _, gz = self.client.request("GET", path, headers={"Accept-Encoding": "gzip"})
            require(status_gz == 200 and gz == raw, f"gzip/identity resource mismatch: {path}")
            local.append({"path": path, "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()})
        require(any(x["path"].split("?")[0].endswith(".js") for x in local), "no local application JavaScript referenced by HTML")
        return {"html_bytes": len(body), "resources": local, "external_references_not_fetched": external}

    def unauthenticated(self):
        evidence = []
        for path in ("/api/v1/user/status", "/api/v1/channel/stats", "/api/v1/channel/grants", "/api/v1/group/list", "/api/v1/apikey/list", "/api/v1/stats/total", "/v1/models"):
            status, _, _ = self.client.request("GET", path)
            require(status in (401, 403), f"unauthenticated {path} expected 401/403, got {status}")
            evidence.append({"path": path, "status": status})
        return evidence

    def provision(self):
        # Pricing management was removed, but the client-facing model catalogue stays.
        for auth in (False, True):
            for method, path in (("GET", "/api/v1/model/list"), ("POST", "/api/v1/model/create"),
                                 ("POST", "/api/v1/model/update-price"), ("POST", "/api/v1/model/rebuild-price")):
                status, _, _ = self.client.request(method, path, {} if method == "POST" else None, auth=auth)
                require(status in (403, 404, 405), f"removed pricing API is still exposed: {path} HTTP {status}")
        for fmt, (_, bit) in FORMATS.items():
            upstream_model = "upstream-" + fmt
            channel = self.client.api("POST", "/api/v1/channel/create", {"name": "local-" + fmt, "dialect": "generic", "enabled": True,
                "base_url": f"http://127.0.0.1:{self.mock.server_port}", "proxy": False,
                "keys": [{"name": "local", "key": self.upstream_key, "enabled": True}], "models": [upstream_model],
                "grants": [{"model_name": upstream_model, "key_name": "local", "protocols": bit}]})
            grants = self.client.api("GET", "/api/v1/channel/grants")
            grant = next(g for g in grants if g["channel_id"] == channel["id"] and g["model_name"] == upstream_model)
            require(grant["protocols"] == bit and grant["available"], "provisioned grant not available or protocol mismatch")
            group = self.client.api("POST", "/api/v1/group/create", {"name": "e2e-" + fmt, "mode": "failover",
                "relay_config": {"member_max_attempts": 1}, "items": [{"channel_grant_id": grant["id"]}]})
            require(len(group["items"]) == 1, "group member not persisted")
            self.groups[fmt] = {"group": group, "channel_id": channel["id"], "grant_id": grant["id"]}
        key = self.client.api("POST", "/api/v1/apikey/create", {"name": "e2e-local", "api_key": self.api_key,
                "enabled": True, "max_cost": 0.0000001, "supported_models": ["e2e-" + fmt for fmt in FORMATS]})
        self.redactor.add(key.get("api_key"))
        require(key.get("api_key") == self.api_key and key.get("id", 0) > 0, "API key creation mismatch")
        require(key.get("max_cost", 0) == 0, "new API key still has a monetary quota")
        self.key_id = key["id"]
        self.config_hash = sha256(self.config)
        return {"channels": 3, "models": 3, "groups": 3, "api_key_id": self.key_id, "upstreams": "loopback mock only"}

    def relay(self, source, target, stream):
        model = "e2e-" + target
        req = {"model": model, "stream": stream}
        if source == "responses":
            req.update({"input": [{"role": "user", "content": PROMPT}], "max_output_tokens": 128})
        else:
            req.update({"messages": [{"role": "user", "content": PROMPT}], "max_tokens": 128})
            if source == "chat" and stream:
                req["stream_options"] = {"include_usage": True}
        headers = {"x-api-key": self.api_key, "anthropic-version": "2023-06-01"} if source == "messages" else {"Authorization": "Bearer " + self.api_key}
        with self.mock.lock:
            count = len(self.mock.calls)
        status, hdr, raw = self.client.request("POST", FORMATS[source][0], req, headers=headers)
        require(status == 200, f"relay HTTP {status}: {self.redactor.text(raw.decode(errors='replace'))[:300]}")
        with self.mock.lock:
            calls = list(self.mock.calls[count:])
        require(len(calls) == 1 and calls[0]["protocol"] == target and calls[0]["status"] == 200,
                f"mock observed incorrect upstream call: {calls}")
        if not stream:
            doc = json.loads(raw)
            if source == "chat":
                require(doc.get("object") == "chat.completion", "chat response object mismatch")
                text = doc["choices"][0]["message"]["content"]
                require(doc["choices"][0]["finish_reason"] == "stop", "chat completion not stopped")
            elif source == "responses":
                require(doc.get("object") == "response" and doc.get("status") == "completed", "Responses not completed")
                text = "".join(b.get("text", "") for item in doc["output"] for b in item.get("content", []))
            else:
                require(doc.get("type") == "message" and doc.get("stop_reason") == "end_turn", "Anthropic message not completed")
                text = "".join(b.get("text", "") for b in doc["content"])
            require(text == ANSWER, f"nonstream response text mismatch: {text!r}")
            usage = doc.get("usage", {})
            require(usage.get("completion_tokens", usage.get("output_tokens", 0)) == 4, f"output usage mismatch: {usage}")
            frames = 0
        else:
            require("text/event-stream" in hdr.get("Content-Type", ""), "stream missing SSE content type")
            events, done, text, wire_done, output_usage = [], False, "", False, None
            for block in raw.decode().replace("\r\n", "\n").split("\n\n"):
                data = "\n".join(line[5:].lstrip() for line in block.splitlines() if line.startswith("data:"))
                if not data:
                    continue
                if data == "[DONE]":
                    wire_done = True
                    continue
                doc = json.loads(data)
                require("error" not in doc and doc.get("type") != "error", "SSE error event")
                events.append(doc)
                usage = doc.get("usage") or doc.get("response", {}).get("usage") or {}
                if "completion_tokens" in usage or "output_tokens" in usage:
                    output_usage = usage.get("completion_tokens", usage.get("output_tokens"))
                if source == "chat":
                    for choice in doc.get("choices", []):
                        text += choice.get("delta", {}).get("content") or ""
                        if choice.get("finish_reason") == "stop":
                            done = True
                elif source == "responses":
                    if doc.get("type") == "response.output_text.delta":
                        text += doc.get("delta", "")
                    if doc.get("type") == "response.completed":
                        require(doc.get("response", {}).get("status") == "completed", "Responses terminal status mismatch")
                        done = True
                else:
                    if doc.get("type") == "content_block_delta":
                        text += doc.get("delta", {}).get("text", "")
                    if doc.get("type") == "message_stop":
                        done = True
            require(done and len(events) >= 2, "SSE lacks valid terminal event or data frames")
            if source == "chat":
                require(wire_done, "Chat SSE missing [DONE] sentinel")
            require(output_usage == 4, f"SSE output usage mismatch: {output_usage!r}")
            require(text == ANSWER, f"stream delta text mismatch: {text!r}")
            frames = len(events)
        return {"client_protocol": source, "upstream_protocol": target, "stream": stream, "status": status,
                "sse_frames": frames, "mock_calls": 1, "response_bytes": len(raw)}

    def stats(self, minimum):
        deadline = time.monotonic() + 5
        while True:
            total = self.client.api("GET", "/api/v1/stats/total")
            if total.get("request_success", 0) >= minimum or time.monotonic() > deadline:
                break
            time.sleep(0.1)
        require(total.get("request_success", 0) >= minimum, f"stats successes {total.get('request_success')} below {minimum}")
        require(total.get("input_token", 0) > 0 and total.get("output_token", 0) > 0, "token usage missing from total stats")
        groups = self.client.api("GET", "/api/v1/stats/group")
        channels = self.client.api("GET", "/api/v1/channel/stats")
        status, _, raw = self.client.request("GET", "/api/v1/apikey/stats", headers={"Authorization": "Bearer " + self.api_key})
        require(status == 200, "API key statistics unavailable")
        key_stats = json.loads(raw)["data"]["stats"]
        require(key_stats.get("request_success", 0) >= minimum, "API key success statistics missing")
        require(isinstance(groups, list) and len(groups) == 3 and all(g.get("request_success", 0) >= 6 for g in groups),
                "per-group success statistics missing")
        require(len(channels) == 3 and all(c.get("request_success", 0) >= 6 for c in channels), "per-channel statistics missing")
        require(total.get("input_cost", 0) == 0 and total.get("output_cost", 0) == 0, "new requests still accumulate monetary costs")
        self.before_stats = total
        return {"total": total, "group_count": len(groups), "channel_count": len(channels), "api_key_success": key_stats["request_success"]}

    def update_disabled(self, authenticated):
        evidence = []
        for path in ("/api/v1/update", "/api/v1/update/", "/api/v1/update/update", "/api/v1/update/update/",
                     "/API/v1/UPDATE", "/api/v1/Update/update", "/api//v1/update", "/api/v1//update/update", "/api/v1/update//update"):
            status, _, raw = self.client.request("POST", path, {}, auth=authenticated)
            require(status in (403, 404, 405), f"disabled update path {path} returned HTTP {status}")
            require(sha256(self.binary) == self.initial_hash, f"binary changed after {path}")
            require(self.proc.poll() is None, f"gateway exited after {path}")
            evidence.append({"path": path, "status": status, "binary_unchanged": True})
        return {"authenticated": authenticated, "paths": evidence}

    def persisted(self):
        require(sha256(self.config) == self.config_hash, "configuration file changed after restart")
        groups = self.client.api("GET", "/api/v1/group/list")
        require({g["name"] for g in groups} == {"e2e-" + x for x in FORMATS}, "groups lost after restart")
        for fmt, info in self.groups.items():
            channel = self.client.api("GET", f"/api/v1/channel/detail/{info['channel_id']}")
            require(channel["models"] == ["upstream-" + fmt] and channel["keys"][0]["key"] == self.upstream_key,
                    "channel model or credential lost after restart")
        status, _, raw = self.client.request("GET", "/v1/models", headers={"Authorization": "Bearer " + self.api_key})
        require(status == 200, "client model catalogue unavailable after restart")
        require({"e2e-" + x for x in FORMATS} <= {m["id"] for m in json.loads(raw)["data"]}, "client model catalogue lost groups")
        keys = self.client.api("GET", "/api/v1/apikey/list")
        require(any(k["id"] == self.key_id and k["api_key"] == self.api_key for k in keys), "API key lost after restart")
        current = self.client.api("GET", "/api/v1/stats/total")
        require(self.before_stats is not None, "no pre-restart statistics baseline")
        for name in ("request_success", "request_failed", "input_token", "output_token"):
            require(current.get(name, 0) == self.before_stats.get(name, 0), f"statistics {name} changed after restart")
        return {"groups": len(groups), "channels": 3, "api_key_persisted": True, "client_model_catalogue_persisted": True, "runtime_pricing_disabled": True,
                "config_unchanged": True, "statistics": current}

    def change_password(self):
        self.client.api("POST", "/api/v1/user/change-password", {"old_password": self.password, "new_password": self.new_password})
        self.client.login(self.password, 401)
        self.client.login(self.new_password)
        return {"new_password_accepted": True, "old_password_rejected": True}

    def bad_startup(self, case):
        work = self.root / ("bad-" + case)
        work.mkdir()
        config = work / "config.json"
        blocker = None
        self.write_config(config, self.port, work / "bad.db")
        if case == "malformed_config":
            config.write_text("{ this is invalid JSON")
        elif case == "invalid_database":
            self.write_config(config, self.port, work / "bad.db", "e2e-invalid-driver")
        elif case == "port_conflict":
            blocker = socket.socket()
            blocker.bind(("127.0.0.1", 0))
            blocker.listen(1)
            self.write_config(config, blocker.getsockname()[1], work / "bad.db")
        elif case == "bad_password_permissions":
            badpass = work / "bad-password"
            badpass.write_text(self.password + "\n")
            badpass.chmod(0o644)
        elif case == "missing_password_file":
            badpass = work / "missing-password"
        else:
            raise AssertionError("unknown startup test")
        proc = None
        try:
            proc = self.spawn("startup-" + case, work, config, locals().get("badpass"))
            try:
                code = proc.wait(timeout=self.args.startup_timeout)
            except subprocess.TimeoutExpired:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)
                raise AssertionError("invalid startup stayed alive instead of failing")
            require(code > 0, f"invalid startup expected positive nonzero exit, got {code}")
            return {"exit_code": code, "false_success": False}
        finally:
            if blocker:
                blocker.close()

    def cleanup(self):
        errors = []
        for proc, thread, name in self.children:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)
            thread.join(timeout=5)
            if thread.is_alive():
                errors.append("log collector did not exit: " + name)
        if self.mock:
            self.mock.shutdown()
            self.mock.server_close()
            self.mock_thread.join(timeout=3)
        if self.root:
            resolved = self.root.resolve(strict=True)
            expected_parent = Path(tempfile.gettempdir()).resolve()
            require(resolved == self.root and resolved.parent == expected_parent and resolved.name.startswith("octopus-e2e-"), "refused cleanup: temporary path changed")
            require(not self.root.is_symlink() and (self.root / ".e2e-owned").read_text() == self.marker, "refused cleanup: ownership marker mismatch")
            shutil.rmtree(resolved)
            require(not resolved.exists(), "runtime temporary directory survived cleanup")
        require(not errors, "; ".join(errors))
        return {"runtime_data_removed": True, "all_processes_reaped": True}

    def run(self):
        ready = self.check("linux_arm64_binary", self.validate_binary)
        ready = self.check("isolation_and_mock", self.setup) and ready
        if ready:
            ready = self.check("initial_start_healthz", lambda: self.start("gateway-initial"))
        if ready:
            self.check("initial_web_assets_identity_and_gzip", self.assets)
            self.check("unauthenticated_management_rejected", self.unauthenticated)
            self.check("default_admin_password_rejected", lambda: self.client.login("admin", 401))
            self.check("update_routes_anonymous_disabled", lambda: self.update_disabled(False))
            logged_in = self.check("initial_random_password_login", lambda: self.client.login(self.password))
            if logged_in:
                self.check("update_routes_authenticated_disabled", lambda: self.update_disabled(True))
                provisioned = self.check("create_models_channels_groups_apikey", self.provision)
                if provisioned:
                    for target in FORMATS:
                        for source in FORMATS:
                            for stream in (False, True):
                                self.check(f"relay_{source}_to_{target}_{'sse' if stream else 'json'}",
                                           lambda s=source, t=target, st=stream: self.relay(s, t, st))
                    self.check("request_token_and_channel_statistics", lambda: self.stats(18))
                    stopped = self.check("sigterm_initial_shutdown", self.stop)
                    if stopped and self.check("restart_healthz", lambda: self.start("gateway-restart")):
                        if self.check("initial_password_survives_restart", lambda: self.client.login(self.password)):
                            self.check("database_configuration_and_stats_survive_restart", self.persisted)
                            changed = self.check("password_change_old_password_rejected", self.change_password)
                            stopped2 = self.check("sigterm_after_password_change", self.stop)
                            if changed and stopped2 and self.check("password_restart_healthz", lambda: self.start("gateway-password-restart")):
                                self.check("old_password_rejected_after_restart", lambda: self.client.login(self.password, 401))
                                if self.check("changed_password_survives_restart", lambda: self.client.login(self.new_password)):
                                    self.check("database_stats_survive_password_restart", self.persisted)
                                    self.check("relay_after_password_restart", lambda: self.relay("chat", "chat", False))
                                self.check("sigterm_final_shutdown", self.stop)
                else:
                    self.blocked("relay_and_persistence", "provisioning failed")
            else:
                self.blocked("management_relay_and_persistence", "initial password login failed")
            for case in ("malformed_config", "invalid_database", "port_conflict", "bad_password_permissions", "missing_password_file"):
                self.check("startup_fails_" + case, lambda c=case: self.bad_startup(c))
        else:
            self.blocked("gateway_e2e", "binary validation, isolation or initial startup failed")
        self.check("binary_hash_unchanged", lambda: {"sha256": sha256(self.binary)} if sha256(self.binary) == self.initial_hash else require(False, "binary hash changed"))

    def finish(self):
        self.check("safe_cleanup", self.cleanup)
        with self.mock.lock if self.mock else threading.Lock():
            mock_calls = list(self.mock.calls) if self.mock else []
        counts = {status: sum(c["status"] == status for c in self.checks) for status in ("pass", "fail", "blocked")}
        report = {"schema_version": 1, "started_at": self.started, "finished_at": datetime.now(timezone.utc).isoformat(),
                  "binary": str(self.binary), "binary_sha256": self.initial_hash, "host_platform": platform.platform(),
                  "scope": "Linux ARM64 isolated process E2E; no native Android/Magisk installation validation",
                  "result": "pass" if counts["fail"] == 0 and counts["blocked"] == 0 else "fail", "counts": counts,
                  "checks": self.checks, "mock_calls": mock_calls, "limitations": ["No real upstream API use", "No physical Android/Magisk installation executed"]}
        serialized = self.redactor.text(json.dumps(report, ensure_ascii=False, indent=2))
        (self.output / "report.json").write_text(serialized + "\n")
        print(json.dumps({"report": str(self.output / 'report.json'), "result": report["result"], "counts": counts}), flush=True)
        return 0 if report["result"] == "pass" else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True, help="absolute executable Linux ARM64 build path (never Android)")
    parser.add_argument("--output-dir", default=str(Path(__file__).resolve().parent / ("results-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + secrets.token_hex(3))), help="fresh directory for sanitized report and logs")
    parser.add_argument("--startup-timeout", type=float, default=30)
    parser.add_argument("--shutdown-timeout", type=float, default=20)
    args = parser.parse_args()
    require(1 <= args.startup_timeout <= 120 and 1 <= args.shutdown_timeout <= 120, "timeouts must be 1..120 seconds")
    runner = Runner(args)
    try:
        runner.run()
    except BaseException as exc:
        runner.checks.append({"name": "unhandled_runner_error", "status": "fail", "error": runner.redactor.text(f"{type(exc).__name__}: {exc}")})
    return runner.finish()


if __name__ == "__main__":
    sys.exit(main())
