import asyncio
import functools
import socket
import time

AUTH_SOCKET = "/run/wechat-auth.sock"
HEARTBEAT_TIMEOUT = 12.0


class SessionWatch:
    """Keep a long-lived stream authorized until the local auth service ends its watch."""

    def __init__(self, connection: socket.socket):
        self.connection = connection
        self.deadline = time.monotonic() + HEARTBEAT_TIMEOUT

    @classmethod
    def connect(cls, cookie: str):
        """Open an authenticated watch using the request cookie, or return None if unavailable."""
        if "\r" in cookie or "\n" in cookie:
            return None
        connection = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            connection.settimeout(2.0)
            request = f"GET /watch HTTP/1.0\r\nHost: wechat-auth\r\nCookie: {cookie}\r\n\r\n"
            connection.connect(AUTH_SOCKET)
            connection.sendall(request.encode("latin-1"))
            with connection.makefile("rb") as stream:
                status = stream.readline(1024)
            if status.startswith((b"HTTP/1.0 200 ", b"HTTP/1.1 200 ")):
                connection.setblocking(False)
                return cls(connection)
        except (OSError, UnicodeEncodeError):
            pass
        connection.close()
        return None

    def is_active(self) -> bool:
        """Consume available heartbeat data and report whether the session may still stream."""
        try:
            while self.connection.recv(4096):
                self.deadline = time.monotonic() + HEARTBEAT_TIMEOUT
        except BlockingIOError:
            return time.monotonic() < self.deadline
        except OSError:
            pass
        return False

    async def wait_until_closed(self):
        """Wait for revocation, expiry, or loss of the local auth service."""
        loop = asyncio.get_running_loop()
        try:
            while await asyncio.wait_for(loop.sock_recv(self.connection, 4096), HEARTBEAT_TIMEOUT):
                pass
        except (OSError, TimeoutError):
            pass


def guard_websocket(handler):
    """Wrap a Selkies handler so the auth service can revoke its upgraded connection."""
    @functools.wraps(handler)
    async def guarded(server, websocket):
        watch = await asyncio.to_thread(SessionWatch.connect, websocket.request.headers.get("Cookie", ""))
        if watch is None:
            await websocket.close(code=1008)
            return

        async def close_on_revocation():
            await watch.wait_until_closed()
            await websocket.close(code=1008)

        with watch.connection:
            monitor = asyncio.create_task(close_on_revocation())
            try:
                return await handler(server, websocket)
            finally:
                monitor.cancel()
                await asyncio.gather(monitor, return_exceptions=True)

    return guarded
