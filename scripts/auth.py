#!/lsiopy/bin/python3

import hashlib
import hmac
import json
import os
import secrets
import socketserver
import sys
import threading
import time
from dataclasses import dataclass, field
from http import HTTPStatus
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler
from pathlib import Path


SOCKET_PATH = Path("/run/wechat-auth.sock")
COOKIE_NAME = "__Host-wechat_session"
SESSION_SECONDS = 12 * 60 * 60
MAX_SESSIONS = 64
MAX_BODY_BYTES = 4096
MAX_PASSWORD_BYTES = 512
MIN_PASSWORD_CHARS = 12
WATCH_INTERVAL = 5


def load_credentials() -> tuple[bytes, bytes]:
    """Read and validate deployment credentials before exposing the HTTP service."""
    username = os.environ.get("WECHAT_USERNAME", "")
    password = os.environ.get("WECHAT_PASSWORD", "")
    password_file = os.environ.get("WECHAT_PASSWORD_FILE", "")
    if not username or len(username) > 64 or username != username.strip():
        raise ValueError("WECHAT_USERNAME 必须为 1–64 个字符，首尾不能有空白")
    if bool(password) == bool(password_file):
        raise ValueError("请设置 WECHAT_PASSWORD 或 WECHAT_PASSWORD_FILE，二者只能选一")

    if password_file:
        try:
            with open(password_file, "rb") as secret_file:
                content = secret_file.read(MAX_PASSWORD_BYTES + 3)
            password = content.removesuffix(b"\n").removesuffix(b"\r").decode("utf-8")
        except (OSError, UnicodeError):
            raise ValueError("无法读取 WECHAT_PASSWORD_FILE 中的 UTF-8 密码") from None

    try:
        username_bytes = username.encode("utf-8")
        password_bytes = password.encode("utf-8")
    except UnicodeError:
        raise ValueError("账号和密码必须使用 UTF-8") from None
    if len(password) < MIN_PASSWORD_CHARS or len(password_bytes) > MAX_PASSWORD_BYTES or password.isspace():
        raise ValueError(f"密码至少 {MIN_PASSWORD_CHARS} 个字符，最多 {MAX_PASSWORD_BYTES} 字节，且不能全为空白")
    return username_bytes, password_bytes


@dataclass(frozen=True)
class Session:
    expires_at: float
    revoked: threading.Event = field(default_factory=threading.Event)


class AuthState:
    """Own the credential digest, password verification lock and in-memory sessions."""

    def __init__(self, username: bytes, password: bytes):
        self.username_hash = hashlib.sha256(username).digest()
        self.salt = secrets.token_bytes(32)
        self.password_hash = self._hash_password(password)
        self.sessions: dict[str, Session] = {}
        self.session_lock = threading.Lock()
        self.login_lock = threading.Lock()

    def _hash_password(self, password: bytes) -> bytes:
        return hashlib.scrypt(password, salt=self.salt, n=2**15, r=8, p=3, maxmem=64 * 1024 * 1024)

    def get_session(self, token: str | None) -> Session | None:
        """Return the session for token while it is valid."""
        with self.session_lock:
            session = self.sessions.get(token)
            if session and session.expires_at > time.monotonic():
                return session
            return None

    def _revoke(self, token: str | None) -> None:
        session = self.sessions.pop(token, None)
        if session:
            session.revoked.set()

    def logout(self, token: str | None) -> None:
        """Revoke the session for token, if it is present."""
        with self.session_lock:
            self._revoke(token)

    def close(self) -> None:
        """Revoke every active session when the service shuts down."""
        with self.session_lock:
            for session in self.sessions.values():
                session.revoked.set()
            self.sessions.clear()

    def login(self, username: bytes, password: bytes, old_token: str | None) -> tuple[HTTPStatus, str | None]:
        """Verify the credentials and rotate old_token, returning the status and new session token."""
        if not self.login_lock.acquire(blocking=False):
            return HTTPStatus.TOO_MANY_REQUESTS, None
        try:
            username_matches = hmac.compare_digest(hashlib.sha256(username).digest(), self.username_hash)
            password_matches = hmac.compare_digest(self._hash_password(password), self.password_hash)
            if not (username_matches and password_matches):
                return HTTPStatus.UNAUTHORIZED, None

            token = secrets.token_urlsafe(32)
            with self.session_lock:
                issued_at = time.monotonic()
                self._revoke(old_token)
                while self.sessions:
                    oldest_token = next(iter(self.sessions))
                    if len(self.sessions) < MAX_SESSIONS and self.sessions[oldest_token].expires_at > issued_at:
                        break
                    self._revoke(oldest_token)
                self.sessions[token] = Session(expires_at=issued_at + SESSION_SECONDS)
            return HTTPStatus.OK, token
        finally:
            self.login_lock.release()


class AuthHandler(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, format, *args):
        pass

    def _send_result(self, status: HTTPStatus, message: str = "", cookie: str | None = None) -> None:
        body = json.dumps({"code": 0 if status == HTTPStatus.OK else status, "msg": message, "data": None}).encode()
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if cookie is not None:
            max_age = SESSION_SECONDS if cookie else 0
            self.send_header(
                "Set-Cookie",
                f"{COOKIE_NAME}={cookie}; Path=/; Max-Age={max_age}; HttpOnly; Secure; SameSite=Strict",
            )
        self.end_headers()
        self.wfile.write(body)

    def _session_token(self) -> str | None:
        cookies = SimpleCookie()
        try:
            cookies.load(self.headers.get("Cookie", ""))
        except CookieError:
            return None
        session = cookies.get(COOKIE_NAME)
        return session.value if session else None

    def do_GET(self):
        """Authorize the request or hold an internal watch until the session is revoked."""
        if self.path not in ("/check", "/watch"):
            self._send_result(HTTPStatus.NOT_FOUND, "接口不存在")
            return
        session = self.server.auth.get_session(self._session_token())
        if session is None:
            self.send_response(HTTPStatus.UNAUTHORIZED)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if self.path == "/check":
            self.send_response(HTTPStatus.NO_CONTENT)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return

        self.send_response(HTTPStatus.OK)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            while (remaining := session.expires_at - time.monotonic()) > 0:
                if session.revoked.wait(min(WATCH_INTERVAL, remaining)) or remaining <= WATCH_INTERVAL:
                    return
                self.wfile.write(b"\n")
                self.wfile.flush()
        except OSError:
            return

    def do_POST(self):
        """Accept the login and logout JSON operations from the deployment's HTTPS origin."""
        if self.path not in ("/auth/login", "/auth/logout"):
            self._send_result(HTTPStatus.NOT_FOUND, "接口不存在")
            return
        origin = self.headers.get("Origin", "")
        if not origin.startswith("https://") or origin != self.headers.get("X-Wechat-Origin"):
            self._send_result(HTTPStatus.FORBIDDEN, "请求来源与当前站点不一致")
            return
        if self.headers.get_content_type() != "application/json":
            self._send_result(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "请使用 JSON 提交")
            return
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            self._send_result(HTTPStatus.BAD_REQUEST, "请求内容无效")
            return
        if length > MAX_BODY_BYTES:
            self._send_result(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "请求内容过大")
            return
        if length <= 0:
            self._send_result(HTTPStatus.BAD_REQUEST, "请求内容无效")
            return
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, RecursionError):
            self._send_result(HTTPStatus.BAD_REQUEST, "请求内容无效")
            return
        if not isinstance(payload, dict):
            self._send_result(HTTPStatus.BAD_REQUEST, "请求内容无效")
            return

        old_token = self._session_token()
        if self.path == "/auth/logout":
            self.server.auth.logout(old_token)
            self._send_result(HTTPStatus.OK, cookie="")
            return

        username = payload.get("username")
        password = payload.get("password")
        if not isinstance(username, str) or not isinstance(password, str):
            self._send_result(HTTPStatus.BAD_REQUEST, "请填写账号和密码")
            return
        try:
            username_bytes = username.encode("utf-8")
            password_bytes = password.encode("utf-8")
        except UnicodeError:
            self._send_result(HTTPStatus.BAD_REQUEST, "账号或密码格式无效")
            return
        if not (0 < len(username) <= 64 and 0 < len(password_bytes) <= MAX_PASSWORD_BYTES):
            self._send_result(HTTPStatus.BAD_REQUEST, "账号或密码格式无效")
            return

        status, token = self.server.auth.login(username_bytes, password_bytes, old_token)
        if status == HTTPStatus.TOO_MANY_REQUESTS:
            self._send_result(status, "登录尝试过于频繁，请稍后重试")
        elif status == HTTPStatus.UNAUTHORIZED:
            self._send_result(status, "账号或密码错误")
        else:
            self._send_result(status, cookie=token)


class AuthServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True

    def __init__(self, auth: AuthState):
        self.auth = auth
        super().__init__(str(SOCKET_PATH), AuthHandler)


def main() -> int:
    """Validate the deployment configuration and serve the private Unix socket."""
    try:
        credentials = load_credentials()
    except ValueError as exc:
        print(f"[wechat-auth] {exc}", file=sys.stderr)
        return 1
    if sys.argv[1:] == ["--check-config"]:
        return 0

    auth = AuthState(*credentials)
    del credentials
    SOCKET_PATH.unlink(missing_ok=True)
    previous_umask = os.umask(0o177)
    try:
        server = AuthServer(auth)
    finally:
        os.umask(previous_umask)
    with server:
        try:
            server.serve_forever()
        finally:
            auth.close()
            SOCKET_PATH.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
