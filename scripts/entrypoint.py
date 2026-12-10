#!/lsiopy/bin/python3
"""Container PID-1 entrypoint and lightweight service supervisor (pure Python)."""

import os
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time

from wechat_session import AUTH_SOCKET

HOME = os.environ.setdefault("HOME", "/config")
DISPLAY = os.environ.setdefault("DISPLAY", ":1")
os.environ["XDG_RUNTIME_DIR"] = os.path.join(HOME, ".XDG")
os.environ["PULSE_RUNTIME_PATH"] = "/defaults"
os.environ.setdefault("LANG", "zh_CN.UTF-8")
os.environ.setdefault("LC_ALL", "zh_CN.UTF-8")
os.environ["PATH"] = "/lsiopy/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
os.environ["BROWSER"] = "/usr/bin/xdg-open"
os.environ.setdefault("XCURSOR_THEME", "default")

WECHAT_STOPPED_FILE = "/tmp/wechat-stopped"
STOP_EVENT = threading.Event()
PROCS: list[subprocess.Popen] = []


def spawn(cmd: list[str], log_path: str | None = None, cwd: str | None = None) -> subprocess.Popen:
    out = open(log_path, "ab") if log_path else subprocess.DEVNULL
    proc = subprocess.Popen(cmd, stdout=out, stderr=subprocess.STDOUT, cwd=cwd)
    PROCS.append(proc)
    return proc


def supervise_loop(name: str, cmd: list[str], log_path: str, pause_file: str | None = None, delay: float = 1.5):
    while not STOP_EVENT.is_set():
        if pause_file and os.path.isfile(pause_file):
            time.sleep(0.8)
            continue
        try:
            with open(log_path, "ab") as log_f:
                proc = subprocess.Popen(cmd, stdout=log_f, stderr=subprocess.STDOUT)
                PROCS.append(proc)
                while proc.poll() is None and not STOP_EVENT.is_set():
                    time.sleep(0.5)
                if STOP_EVENT.is_set() and proc.poll() is None:
                    proc.terminate()
        except Exception as exc:
            print(f"[entrypoint] {name} supervisor error: {exc}", flush=True)
        if not STOP_EVENT.is_set():
            time.sleep(delay)


def init_environment():
    for d in (
        os.path.join(HOME, ".config", "openbox"),
        os.path.join(HOME, ".XDG"),
        os.path.join(HOME, "Downloads"),
        "/defaults",
        "/run/dbus",
        "/var/log/nginx",
        "/etc/nginx/ssl",
    ):
        os.makedirs(d, exist_ok=True)
    try:
        os.chmod(os.path.join(HOME, ".XDG"), 0o700)
    except OSError:
        pass

    # 1. Refresh fontconfig cache only if optional external custom fonts are mounted
    if os.path.isdir("/usr/local/share/fonts/custom"):
        print("[entrypoint] Refreshing fontconfig cache for custom fonts...", flush=True)
        subprocess.run(["fc-cache", "-f", "/usr/local/share/fonts/custom"], check=False)

    # 2. Ensure self-signed TLS certificate exists for :3001
    cert, key = "/etc/nginx/ssl/cert.pem", "/etc/nginx/ssl/cert.key"
    if not (os.path.isfile(cert) and os.path.isfile(key)):
        subprocess.run(
            [
                "openssl", "req", "-x509", "-nodes", "-newkey", "rsa:2048", "-days", "3650",
                "-keyout", key, "-out", cert, "-subj", "/CN=wechat-local",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )

    # 3. Sync Openbox menu & MIME defaults (autostart stays minimal; daemon & wechat are supervised here)
    if os.path.isfile("/defaults/menu.xml"):
        shutil.copyfile("/defaults/menu.xml", os.path.join(HOME, ".config", "openbox", "menu.xml"))
    if os.path.isfile("/usr/share/applications/mimeapps.list"):
        shutil.copyfile("/usr/share/applications/mimeapps.list", os.path.join(HOME, ".config", "mimeapps.list"))
    autostart_path = os.path.join(HOME, ".config", "openbox", "autostart")
    with open(autostart_path, "w", encoding="utf-8") as f:
        f.write("#!/bin/sh\n# Services are supervised directly by /usr/local/bin/entrypoint\n")
    os.chmod(autostart_path, 0o755)

    # 4. Clean stale runtime locks
    disp_num = DISPLAY.lstrip(":")
    for stale in ("/run/dbus/pid", f"/tmp/.X{disp_num}-lock", f"/tmp/.X11-unix/X{disp_num}", "/defaults/pid"):
        try:
            if os.path.exists(stale):
                os.unlink(stale)
        except OSError:
            pass


def _start_auth() -> subprocess.Popen | None:
    """Start the required auth service with its private environment and wait for its socket."""
    auth_env = os.environ.copy()
    for key in ("WECHAT_USERNAME", "WECHAT_PASSWORD", "WECHAT_PASSWORD_FILE"):
        os.environ.pop(key, None)
    auth = subprocess.Popen(["/usr/local/bin/wechat-auth"], env=auth_env)
    PROCS.append(auth)
    for _ in range(50):
        if auth.poll() is not None:
            return None
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
            connection.settimeout(0.1)
            try:
                connection.connect(AUTH_SOCKET)
            except (FileNotFoundError, ConnectionRefusedError, TimeoutError):
                time.sleep(0.1)
            else:
                return auth
    return None


def _stop_processes():
    """Stop the supervised services when the entrypoint exits."""
    STOP_EVENT.set()
    for p in list(PROCS):
        try:
            if p.poll() is None:
                p.terminate()
        except Exception:
            pass


def handle_shutdown(signum, _frame):
    print(f"[entrypoint] Received signal {signum}, shutting down...", flush=True)
    _stop_processes()
    sys.exit(0)


def main() -> int:
    """Start the authenticated desktop and exit if either required HTTP service stops."""
    signal.signal(signal.SIGTERM, handle_shutdown)
    signal.signal(signal.SIGINT, handle_shutdown)

    auth = _start_auth()
    if auth is None:
        print("[entrypoint] Authentication service unavailable", file=sys.stderr, flush=True)
        _stop_processes()
        return 1

    init_environment()

    # 1. System DBus
    spawn(["dbus-daemon", "--system", "--nofork", "--nosyslog"])

    # 2. Xvfb
    res = os.environ.get("MAX_RES", "2560x1440")
    print(f"[entrypoint] Starting Xvfb {DISPLAY} ({res}x24)...", flush=True)
    spawn(
        [
            "/usr/bin/Xvfb", DISPLAY,
            "-screen", "0", f"{res}x24",
            "-dpi", "96",
            "+extension", "COMPOSITE",
            "+extension", "DAMAGE",
            "+extension", "GLX",
            "+extension", "RANDR",
            "+extension", "RENDER",
            "+extension", "MIT-SHM",
            "+extension", "XFIXES",
            "+extension", "XTEST",
            "+iglx", "+render",
            "-nolisten", "tcp", "-ac", "-noreset", "-shmem",
        ],
        log_path="/tmp/xvfb.log",
    )
    x_sock = f"/tmp/.X11-unix/X{DISPLAY.lstrip(':')}"
    for _ in range(50):
        if os.path.exists(x_sock):
            break
        time.sleep(0.1)

    # 3. PulseAudio + virtual output/input sinks
    print("[entrypoint] Starting PulseAudio...", flush=True)
    spawn(
        ["/usr/bin/pulseaudio", "--log-level=0", "--log-target=stderr", "--exit-idle-time=-1"],
        log_path="/tmp/pulseaudio.log",
    )
    for _ in range(40):
        if os.path.exists("/defaults/native"):
            break
        time.sleep(0.1)
    subprocess.run(
        ["pactl", "load-module", "module-null-sink", "sink_name=output", "sink_properties=device.description=output"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    subprocess.run(["pactl", "set-default-sink", "output"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)

    # 4. Openbox + Picom compositor
    print("[entrypoint] Starting Openbox + Picom...", flush=True)
    spawn(["dbus-launch", "--exit-with-session", "/usr/bin/openbox-session"], log_path="/tmp/openbox.log", cwd=HOME)
    time.sleep(0.3)
    spawn(["picom", "--config", "/etc/xdg/picom.conf", "--log-file=/tmp/picom.log"])

    # 5. Unified WeChat daemon (paste-bridge + SSE + X11 file-dialog interceptor + main-window guard)
    print("[entrypoint] Starting unified wechat-daemon...", flush=True)
    threading.Thread(
        target=supervise_loop,
        args=("wechat-daemon", ["/usr/local/bin/wechat-daemon", "serve"], "/tmp/wechat-daemon.log"),
        kwargs={"delay": 1.0},
        daemon=True,
    ).start()

    # 6. WeChat client (pauses cleanly when /tmp/wechat-stopped exists)
    print("[entrypoint] Starting WeChat...", flush=True)
    threading.Thread(
        target=supervise_loop,
        args=("wechat", ["/usr/bin/wechat"], "/tmp/wechat.log"),
        kwargs={"pause_file": WECHAT_STOPPED_FILE, "delay": 2.0},
        daemon=True,
    ).start()

    # 7. Selkies WebSockets streaming engine
    print("[entrypoint] Starting Selkies (websockets)...", flush=True)
    threading.Thread(
        target=supervise_loop,
        args=("selkies", ["/lsiopy/bin/selkies", "--addr=localhost", "--mode=websockets"], "/tmp/selkies.log"),
        kwargs={"delay": 1.0},
        daemon=True,
    ).start()

    # 8. Foreground Nginx (HTTP :3000 + HTTPS :3001)
    print("[entrypoint] Starting Nginx on :3000 (HTTP) & :3001 (HTTPS)...", flush=True)
    nginx = spawn(["/usr/sbin/nginx", "-g", "daemon off;"])
    while nginx.poll() is None and auth.poll() is None:
        STOP_EVENT.wait(0.5)
    _stop_processes()
    return nginx.returncode if nginx.returncode is not None else 1


if __name__ == "__main__":
    raise SystemExit(main())
