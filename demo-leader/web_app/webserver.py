"""最简静态文件服务器 (web_app 静态资源 + 可选 /api 同源反代)

使用标准库 http.server, 避免对 FastAPI / Uvicorn 等依赖；可直接使用全局 python 运行。

用法:
    python web_app/webserver.py            # 默认 127.0.0.1:9030
    python web_app/webserver.py --port 4000 # 指定端口
    python web_app/webserver.py --api-upstream http://127.0.0.1:9031

说明:
    - 根路径 http://127.0.0.1:9030/ 自动返回 index.html (SimpleHTTPRequestHandler 默认行为)
    - 当提供 --api-upstream 时，/api/* 请求反代到 Leader API（同源 Web 入口，替代 nginx）
"""

from __future__ import annotations

import argparse
import contextlib
import http.server
import json
import os
import socket
import socketserver
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from leader.runtime_paths import resolve_web_app_root

try:
    from web_app import museum_bridge
except ImportError:
    import museum_bridge  # type: ignore[no-redef]

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 9030
DEFAULT_LEADER_API = "http://127.0.0.1:9031"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    server_version = "ACPsDemoLeaderWeb/1.0"

    def __init__(self, *args, api_upstream: str = "", **kwargs):
        self._api_upstream = (api_upstream or "").rstrip("/")
        super().__init__(*args, **kwargs)

    def log_message(self, format: str, *args):
        sys.stderr.write("[static] " + (format % args) + "\n")

    def end_headers(self):
        """Tell the browser not to cache responses so edits show immediately."""
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def _bridge_api_base(self) -> str:
        return self._api_upstream or os.environ.get("LEADER_API_UPSTREAM", "").strip() or DEFAULT_LEADER_API

    def _send_json(self, status_code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _handle_bridge_get(self) -> bool:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        if not path.startswith("/bridge/museum/"):
            return False
        try:
            if path == "/bridge/museum/status":
                self._send_json(200, museum_bridge.get_bridge_status(self._bridge_api_base()))
                return True
            if path.startswith("/bridge/museum/jobs/"):
                job_id = path[len("/bridge/museum/jobs/") :].strip("/")
                snap = museum_bridge.get_job_snapshot(job_id)
                if snap is None:
                    self._send_json(404, {"error": f"Job not found: {job_id}"})
                else:
                    self._send_json(200, snap)
                return True
            self._send_json(404, {"error": "Unknown bridge endpoint"})
            return True
        except Exception as exc:  # noqa: BLE001
            self._send_json(500, {"error": str(exc)})
            return True

    def _handle_bridge_post(self) -> bool:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        if not path.startswith("/bridge/museum/"):
            return False
        try:
            data = self._read_json_body()
            if path == "/bridge/museum/start":
                res = museum_bridge.start_curation_job(
                    api_base=self._bridge_api_base(),
                    need=data.get("need", ""),
                    mode=data.get("mode", "direct_rpc"),
                    start_step=data.get("startStep", 1),
                    end_step=data.get("endStep"),
                    existing_relays=data.get("existingRelays"),
                    step_task_override=data.get("stepTaskOverride"),
                    run_final_summary=data.get("runFinalSummary", True),
                    allow_default_audience=bool(data.get("allowDefaultAudience", False)),
                )
                self._send_json(200, res)
                return True
            if path == "/bridge/museum/summarize":
                res = museum_bridge.summarize_relays(
                    need=data.get("need", ""),
                    relays_map=data.get("relays") or {},
                )
                self._send_json(200, res)
                return True
            if path == "/bridge/museum/hot-topic":
                res = museum_bridge.generate_hot_topic_report(data.get("query", ""))
                self._send_json(200 if not res.get("error") else 502, res)
                return True
            if path.startswith("/bridge/museum/jobs/") and path.endswith("/cancel"):
                job_id = path[len("/bridge/museum/jobs/") : -len("/cancel")].strip("/")
                snap = museum_bridge.cancel_job(job_id, self._bridge_api_base())
                if snap is None:
                    self._send_json(404, {"error": f"Job not found: {job_id}"})
                else:
                    self._send_json(200, snap)
                return True
            self._send_json(404, {"error": "Unknown bridge endpoint"})
            return True
        except Exception as exc:  # noqa: BLE001
            self._send_json(500, {"error": str(exc)})
            return True

    def do_GET(self):
        if self._handle_bridge_get():
            return
        if self._api_upstream and self.path.startswith("/api/"):
            self._proxy_api()
            return
        super().do_GET()

    def do_POST(self):
        if self._handle_bridge_post():
            return
        if self._api_upstream and self.path.startswith("/api/"):
            self._proxy_api()
            return
        self.send_error(405, "Method Not Allowed")

    def do_PUT(self):
        if self._api_upstream and self.path.startswith("/api/"):
            self._proxy_api()
            return
        self.send_error(405, "Method Not Allowed")

    def do_PATCH(self):
        if self._api_upstream and self.path.startswith("/api/"):
            self._proxy_api()
            return
        self.send_error(405, "Method Not Allowed")

    def do_DELETE(self):
        if self._api_upstream and self.path.startswith("/api/"):
            self._proxy_api()
            return
        self.send_error(405, "Method Not Allowed")

    def do_OPTIONS(self):
        if self._api_upstream and self.path.startswith("/api/"):
            self._proxy_api()
            return
        self.send_error(405, "Method Not Allowed")

    def _proxy_api(self):
        upstream_url = f"{self._api_upstream}{self.path}"
        if self.path.startswith("/api/"):
            body = None
            if self.command in {"POST", "PUT", "PATCH", "DELETE"}:
                length = int(self.headers.get("Content-Length", "0") or "0")
                body = self.rfile.read(length) if length > 0 else None
            headers = {}
            for key, value in self.headers.items():
                lk = key.lower()
                if lk in {"host", "connection", "content-length"}:
                    continue
                headers[key] = value
            req = urllib.request.Request(  # noqa: S310
                upstream_url,
                data=body,
                headers=headers,
                method=self.command,
            )
            try:
                with urllib.request.urlopen(req, timeout=300) as resp:  # noqa: S310  # nosec B310
                    payload = resp.read()
                    self.send_response(resp.status)
                    for key, value in resp.headers.items():
                        lk = key.lower()
                        if lk in {"transfer-encoding", "connection"}:
                            continue
                        self.send_header(key, value)
                    self.end_headers()
                    if payload:
                        self.wfile.write(payload)
            except urllib.error.HTTPError as exc:
                payload = exc.read()
                self.send_response(exc.code)
                for key, value in exc.headers.items():
                    lk = key.lower()
                    if lk in {"transfer-encoding", "connection"}:
                        continue
                    self.send_header(key, value)
                self.end_headers()
                if payload:
                    self.wfile.write(payload)
            except Exception as exc:  # noqa: BLE001 — surface proxy failures to browser
                self.send_error(502, f"Bad Gateway: {exc}")
            return
        self.send_error(404, "Not Found")


class ReusableTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def find_free_port(host: str, port: int) -> int:
    if port != 0:
        return port
    with contextlib.closing(socket.socket(socket.AF_INET, socket.SOCK_STREAM)) as s:
        s.bind((host, 0))
        return s.getsockname()[1]


def main():
    parser = argparse.ArgumentParser(description="Simple static file server (web_app) with optional /api proxy")
    parser.add_argument("--host", default=DEFAULT_HOST, help="Bind host (default 127.0.0.1)")
    parser.add_argument(
        "--port",
        type=int,
        default=DEFAULT_PORT,
        help="Bind port (default 9030; 0 = auto)",
    )
    parser.add_argument(
        "--root",
        default="",
        help="Static file root directory (default runtime web_app/)",
    )
    parser.add_argument(
        "--api-upstream",
        default=os.environ.get("LEADER_API_UPSTREAM", ""),
        help="Leader API base URL for /api/* reverse proxy (e.g. http://127.0.0.1:9031)",
    )
    args = parser.parse_args()

    base_dir = Path(args.root).expanduser().resolve() if args.root else resolve_web_app_root()
    if not base_dir.is_dir():
        parser.error(f"静态资源目录不存在: {base_dir}")

    os.chdir(base_dir)
    port = find_free_port(args.host, args.port)
    api_upstream = (args.api_upstream or "").strip()

    def handler(*handler_args, **handler_kwargs):
        return QuietHandler(*handler_args, api_upstream=api_upstream, **handler_kwargs)

    with ReusableTCPServer((args.host, port), handler) as httpd:
        print(f"[static-server] Serving {base_dir} at http://{args.host}:{port}/ (Ctrl+C to quit)")
        if api_upstream:
            print(f"[static-server] /api/* -> {api_upstream}")
        if (base_dir / "index.html").exists():
            print("[static-server] Found index.html -> will serve as root page")
        else:
            print("[static-server] WARNING: index.html not found in web_app directory")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n[static-server] Stopped.")


if __name__ == "__main__":
    main()
