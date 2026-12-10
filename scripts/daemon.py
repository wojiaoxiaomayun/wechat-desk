#!/lsiopy/bin/python3
"""Unified WeChat container background daemon & OS default-browser CLI:
  - `wechat-daemon serve` (default):
      1. HTTP/SSE bridge on 127.0.0.1:8089 (paste/upload/export/modules/wechat start-stop)
      2. Event-driven X11 file-dialog interceptor ('选择文件' -> host Windows file picker)
      3. Surgical WeChat main-window fullscreen & anti-minimize guard
  - `wechat-daemon open-url <url>` (or invoked via xdg-open / x-www-browser symlink):
      Forwards standard http/https URLs to the host browser via SSE.
"""

import ctypes
import datetime
import io
import json
import math
import os
import re
import select
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import zlib
from collections import deque
from email.parser import BytesParser
from email.policy import default as email_policy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def _maybe_run_open_url_cli():
    prog = os.path.basename(sys.argv[0])
    args = sys.argv[1:]
    is_open_cmd = prog in ("xdg-open", "x-www-browser", "wechat-open-url") or (
        len(args) >= 1 and args[0] == "open-url"
    )
    if not is_open_cmd:
        return
    if args and args[0] == "open-url":
        args = args[1:]
    url = ""
    for a in args:
        if a.startswith(("http://", "https://")):
            url = a.strip()
            break
    if not url:
        raise SystemExit(0)

    bridge_url = os.environ.get("PASTE_BRIDGE_URL", "http://127.0.0.1:8089/api/paste")
    payload = json.dumps({"action": "open_url", "url": url}).encode("utf-8")
    req = urllib.request.Request(
        bridge_url,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=3) as resp:
            resp.read()
        raise SystemExit(0)
    except Exception as exc:
        sys.stderr.write(f"[wechat-daemon] failed to forward URL: {exc}\n")
        raise SystemExit(1)


_maybe_run_open_url_cli()

from PIL import Image, ImageOps
from wechat_session import SessionWatch

DISPLAY = os.environ.get("DISPLAY", ":1")
DOWNLOADS_DIR = os.environ.get("WECHAT_PASTE_DIR", "/config/Downloads")
SAVE_ROOT = "/tmp/wxsave"
SAVE_STAGING_ROOT = os.path.join(SAVE_ROOT, "writing")
SAVE_READY_ROOT = os.path.join(SAVE_ROOT, "ready")
os.makedirs(SAVE_STAGING_ROOT, mode=0o700, exist_ok=True)
os.makedirs(SAVE_READY_ROOT, mode=0o700, exist_ok=True)
ALLOWED_DOWNLOAD_ROOTS = (
    os.path.realpath("/config/xwechat_files"),
    os.path.realpath(DOWNLOADS_DIR),
    os.path.realpath(SAVE_READY_ROOT),
)
LISTEN_HOST = "127.0.0.1"
LISTEN_PORT = int(os.environ.get("PASTE_BRIDGE_PORT", "8089"))
MODULES_ENV_FILE = "/tmp/wechat-modules.env"
WECHAT_STOPPED_FILE = "/tmp/wechat-stopped"

MMKV_DEFAULT_KEY = b"xwechat_crypt_key"[:16]
GLOBAL_CONFIG_DIR = "/config/xwechat_files/all_users/config"
GLOBAL_CONFIG_PATH = os.path.join(GLOBAL_CONFIG_DIR, "global_config")
GLOBAL_CONFIG_CRC_PATH = GLOBAL_CONFIG_PATH + ".crc"
GLOBAL_CONFIG_BACKUP_ROOT = os.path.join(GLOBAL_CONFIG_DIR, "backups")
DEVICE_ID_KEY = "key_wechat_device_id"
DEVICE_CLONE_LOCK = threading.Lock()
WECHAT_PROC_NAMES = ("wechat", "WeChatAppEx.rea", "wxocr.real", "wxplayer", "wxutility")

SSE_COND = threading.Condition()
SSE_SEQ = 0
SSE_HISTORY = deque(maxlen=24)

FILE_DIALOG_TITLES = {
    "选择文件",
    "选择图片",
    "选择要发送的文件",
    "Open File",
    "Open Files",
    "Select File",
    "Select Files",
}

SAVE_DIALOG_TITLES = {
    "另存为",
    "另存为...",
    "另存为…",
    "保存...",
    "保存…",
    "保存文件",
    "保存图片",
    "保存视频",
    "Save As",
    "Save As...",
    "Save As…",
    "Save File",
}

SAVE_TTL_SEC = 900.0
SAVE_TIMEOUT_SEC = 180.0
IN_CLOSE_WRITE = 0x00000008
IN_MOVED_TO = 0x00000080
IN_ISDIR = 0x40000000
INOTIFY_EVENT = struct.Struct("iIII")


def _cleanup_old_exports():
    """Expire unclaimed exports and staging directories left by a restart."""
    cutoff = time.time() - SAVE_TTL_SEC
    for root in (SAVE_STAGING_ROOT, SAVE_READY_ROOT):
        with os.scandir(root) as entries:
            for entry in entries:
                try:
                    if entry.stat().st_mtime < cutoff:
                        shutil.rmtree(entry.path, ignore_errors=True)
                except FileNotFoundError:
                    continue


def cleanup_save_task(token: str) -> bool:
    """Remove the published export identified by token and return whether it existed."""
    if not re.fullmatch(r"[a-z0-9_]+", token):
        return False
    try:
        shutil.rmtree(os.path.join(SAVE_READY_ROOT, token))
    except FileNotFoundError:
        return False
    return True


def _x11_window_exists(wid: int, env: dict) -> bool:
    try:
        r = subprocess.run(
            ["xprop", "-id", str(wid), "WM_CLASS"],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=1,
        )
        return r.returncode == 0
    except Exception:
        return False


def _x11_is_window_focused(wid: int, env: dict) -> bool:
    for cmd in (["xdotool", "getwindowfocus"], ["xdotool", "getactivewindow"]):
        try:
            out = subprocess.run(
                cmd,
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=1,
            ).stdout.strip()
            if out.isdigit() and int(out) == wid:
                return True
        except Exception:
            pass
    return False


def _wait_for_saved_file(watch_fd: int, stage_dir: str) -> str | None:
    """Read inotify events from watch_fd for stage_dir and return the completed filename or None."""
    deadline = time.monotonic() + SAVE_TIMEOUT_SEC
    poller = select.poll()
    poller.register(watch_fd, select.POLLIN)
    while (remaining := deadline - time.monotonic()) > 0:
        if not poller.poll(math.ceil(remaining * 1000)):
            return None
        events = os.read(watch_fd, 65536)
        offset = 0
        names = []
        while offset < len(events):
            _, mask, _, size = INOTIFY_EVENT.unpack_from(events, offset)
            offset += INOTIFY_EVENT.size
            name = os.fsdecode(events[offset:offset + size].rstrip(b"\0"))
            offset += size
            if name and not mask & IN_ISDIR and mask & (IN_CLOSE_WRITE | IN_MOVED_TO):
                names.append(name)

        for name in reversed(names):
            if os.path.isfile(os.path.join(stage_dir, name)):
                return name

            # Linux reports the inode as #<inode> when Qt links an O_TMPFILE before closing it.
            if re.fullmatch(r"#[0-9]+", name):
                inode = int(name[1:])
                with os.scandir(stage_dir) as entries:
                    for entry in entries:
                        if entry.inode() == inode and entry.is_file():
                            return entry.name
    return None


def _handle_save_as_dialog(wid: int, title: str):
    """Redirect the X11 save dialog and announce the file only after it is ready for download.

    wid is the X11 window ID and title is the dialog title used to identify the export in logs.
    """
    env = x11_env()
    stage_dir = None
    watch_fd = -1

    def _safe_close_dialog():
        if _x11_window_exists(wid, env):
            subprocess.run(
                ["xdotool", "windowclose", str(wid)],
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=1.5,
            )

    try:
        _cleanup_old_exports()
        stage_dir = tempfile.mkdtemp(dir=SAVE_STAGING_ROOT)
        token = os.path.basename(stage_dir)
        libc = ctypes.CDLL(None, use_errno=True)
        watch_fd = libc.inotify_init1(os.O_CLOEXEC)
        if watch_fd < 0 or libc.inotify_add_watch(
            watch_fd, os.fsencode(stage_dir), IN_CLOSE_WRITE | IN_MOVED_TO,
        ) < 0:
            error = ctypes.get_errno()
            raise OSError(error, os.strerror(error), stage_dir)

        # Wait briefly for Qt QFileDialog to finish initializing its filename QLineEdit
        # (Window is rendered at 0% opacity by picom from Frame 0, so zero visual flash)
        time.sleep(0.045)
        if not _x11_window_exists(wid, env):
            return

        # Ensure the Save As dialog itself has X11 focus before sending XTEST keystrokes
        focused = False
        for _ in range(5):
            subprocess.run(
                ["xdotool", "windowactivate", "--sync", str(wid)],
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=1.5,
            )
            if _x11_is_window_focused(wid, env):
                focused = True
                break
            time.sleep(0.035)

        if not focused:
            print(f"[paste-bridge] Save dialog 0x{wid:x} could not be focused; closing cleanly", flush=True)
            _safe_close_dialog()
            return

        # Home moves caret to index 0 (deselecting default filename without erasing it),
        # typing absolute '/tmp/wxsave/<token>/' prepends our isolated folder, Return accepts.
        subprocess.run(["xdotool", "key", "--clearmodifiers", "Home"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2)
        time.sleep(0.02)
        subprocess.run(["xdotool", "type", "--clearmodifiers", "--delay", "0", f"{stage_dir}/"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3)
        time.sleep(0.025)
        subprocess.run(["xdotool", "key", "--clearmodifiers", "Return"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2)

        # If Qt's QCompleter popup swallowed the first Return, send one more Return if dialog is still active
        for _ in range(5):
            time.sleep(0.04)
            if not _x11_window_exists(wid, env):
                break
        if _x11_window_exists(wid, env) and _x11_is_window_focused(wid, env):
            subprocess.run(["xdotool", "key", "--clearmodifiers", "Return"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2)
            for _ in range(6):
                time.sleep(0.05)
                if not _x11_window_exists(wid, env):
                    break

        # Safety net: never leave an invisible 0%-opacity modal dialog blocking WeChat
        if _x11_window_exists(wid, env):
            print(f"[paste-bridge] Save dialog 0x{wid:x} stayed open after Return; closing cleanly", flush=True)
            _safe_close_dialog()
            return

        filename = _wait_for_saved_file(watch_fd, stage_dir)
        if filename is None:
            publish_sse_event("save_error", {"msg": "等待微信写入文件超时，请重新另存为"})
            return

        ready_dir = os.path.join(SAVE_READY_ROOT, token)
        os.rename(stage_dir, ready_dir)
        path = os.path.join(ready_dir, filename)
        seq = publish_sse_event("save_file", {
            "token": token,
            "uri": "file://" + urllib.parse.quote(path),
            "name": filename,
        })
        print(f"[paste-bridge] Exported '{title}' (0x{wid:x}) -> SSE save_file #{seq} ({filename})", flush=True)
    except (OSError, subprocess.SubprocessError) as exc:
        print(f"[paste-bridge] Save As interception error (0x{wid:x}): {exc}", flush=True)
        publish_sse_event("save_error", {"msg": "微信文件导出失败，请重新另存为"})
    finally:
        if watch_fd >= 0:
            os.close(watch_fd)
        if stage_dir is not None:
            shutil.rmtree(stage_dir, ignore_errors=True)


def publish_sse_event(event_name: str, payload: dict) -> int:
    global SSE_SEQ
    with SSE_COND:
        SSE_SEQ += 1
        seq = SSE_SEQ
        data = dict(payload)
        data["seq"] = seq
        data["ts"] = time.time()
        SSE_HISTORY.append((seq, event_name, data))
        SSE_COND.notify_all()
        return seq


def publish_open_url(url: str) -> int:
    return publish_sse_event("open_url", {"url": url})


def watch_x11_file_dialogs():
    """Event-driven X11 watcher: intercepts WeChat's Linux QFileDialog ('选择文件')
    within milliseconds, gracefully closes it via WM_DELETE_WINDOW, and triggers
    the host browser's native file picker via SSE. Zero WeChat modification/hooking.
    """
    try:
        from Xlib import X, display, protocol
    except Exception as exc:
        print(f"[paste-bridge] python-xlib unavailable, file dialog interception disabled: {exc}", flush=True)
        return

    while True:
        try:
            d = display.Display(DISPLAY)
            root = d.screen().root
            net_client_list = d.intern_atom("_NET_CLIENT_LIST")
            net_wm_name = d.intern_atom("_NET_WM_NAME")
            utf8_string = d.intern_atom("UTF8_STRING")
            wm_protocols = d.intern_atom("WM_PROTOCOLS")
            wm_delete = d.intern_atom("WM_DELETE_WINDOW")

            root.change_attributes(event_mask=X.PropertyChangeMask)
            seen_wids = set()
            handled_wids = {}
            last_trigger_ts = 0.0

            def get_client_ids():
                prop = root.get_full_property(net_client_list, X.AnyPropertyType)
                return list(prop.value) if prop and prop.value else []

            def read_win_title(win):
                try:
                    p = win.get_full_property(net_wm_name, utf8_string)
                    if p and p.value:
                        val = p.value
                        return val.decode("utf-8", errors="replace") if isinstance(val, bytes) else str(val)
                except Exception:
                    pass
                try:
                    n = win.get_wm_name()
                    if n:
                        return n.decode("utf-8", errors="replace") if isinstance(n, bytes) else str(n)
                except Exception:
                    pass
                return ""

            def inspect_new_window(wid):
                nonlocal last_trigger_ts
                now = time.time()
                if wid in handled_wids and now - handled_wids[wid] < 3.0:
                    return
                try:
                    win = d.create_resource_object("window", wid)
                    cls = win.get_wm_class() or ()
                    if not any(tag in str(c).lower() for c in cls for tag in ("wechat", "wxplayer", "xwechat")):
                        return
                    title = ""
                    for _ in range(4):
                        title = read_win_title(win).strip()
                        if title:
                            break
                        time.sleep(0.015)

                    if title in SAVE_DIALOG_TITLES:
                        handled_wids[wid] = now
                        if now - last_trigger_ts >= 0.6:
                            last_trigger_ts = now
                            threading.Thread(
                                target=_handle_save_as_dialog,
                                args=(wid, title),
                                daemon=True,
                            ).start()
                        return

                    if title not in FILE_DIALOG_TITLES:
                        return

                    handled_wids[wid] = now
                    # Gracefully close QFileDialog via WM_DELETE_WINDOW (same as pressing Cancel/×)
                    ev = protocol.event.ClientMessage(
                        window=win,
                        client_type=wm_protocols,
                        data=(32, [wm_delete, X.CurrentTime, 0, 0, 0]),
                    )
                    win.send_event(ev, event_mask=X.NoEventMask)
                    d.flush()

                    if now - last_trigger_ts >= 0.7:
                        last_trigger_ts = now
                        accept = "image/*" if "图片" in title else ""
                        seq = publish_sse_event("pick_file", {"title": title, "accept": accept})
                        print(f"[paste-bridge] Intercepted '{title}' (0x{wid:x}) -> SSE pick_file #{seq}", flush=True)
                except Exception:
                    pass

            seen_wids = set(get_client_ids())
            print("[paste-bridge] X11 file-dialog watcher active", flush=True)

            while True:
                ev = d.next_event()
                if ev.type == X.PropertyNotify and ev.atom == net_client_list:
                    current = get_client_ids()
                    current_set = set(current)
                    new_wids = [w for w in current if w not in seen_wids]
                    seen_wids = current_set
                    for wid in new_wids:
                        inspect_new_window(wid)
                    # Prune old handled_wids entries
                    if len(handled_wids) > 64:
                        cutoff = time.time() - 10.0
                        handled_wids = {k: v for k, v in handled_wids.items() if v >= cutoff}
        except Exception as exc:
            print(f"[paste-bridge] X11 watcher reconnecting after error: {exc}", flush=True)
            time.sleep(1.5)


def _parse_bool(val: str) -> bool:
    return str(val or "").strip().lower() in ("1", "true", "yes", "on")


def get_container_mem_bytes() -> int:
    """Return accurate container working-set memory matching `docker stats` (cgroup v2/v1)."""
    try:
        with open("/sys/fs/cgroup/memory.current", "r", encoding="utf-8") as f:
            current = int(f.read().strip())
        inactive_file = 0
        try:
            with open("/sys/fs/cgroup/memory.stat", "r", encoding="utf-8") as f:
                for line in f:
                    if line.startswith("inactive_file "):
                        inactive_file = int(line.split()[1])
                        break
        except Exception:
            pass
        return max(0, current - inactive_file)
    except Exception:
        pass
    try:
        with open("/sys/fs/cgroup/memory/memory.usage_in_bytes", "r", encoding="utf-8") as f:
            return int(f.read().strip())
    except Exception:
        return 0


def get_modules_state() -> dict:
    overrides = {}
    if os.path.isfile(MODULES_ENV_FILE):
        try:
            for line in open(MODULES_ENV_FILE, encoding="utf-8"):
                line = line.strip()
                if "=" in line and not line.startswith("#"):
                    k, v = line.split("=", 1)
                    overrides[k.strip()] = v.strip().strip('"').strip("'")
        except Exception:
            pass

    lite = _parse_bool(overrides.get("WECHAT_LITE_MODE", os.environ.get("WECHAT_LITE_MODE", "false")))
    raw_appex = overrides.get("WECHAT_DISABLE_APPEX", os.environ.get("WECHAT_DISABLE_APPEX", ""))
    raw_ocr = overrides.get("WECHAT_DISABLE_OCR", os.environ.get("WECHAT_DISABLE_OCR", ""))
    appex_disabled = _parse_bool(raw_appex) if raw_appex != "" else lite
    ocr_disabled = _parse_bool(raw_ocr) if raw_ocr != "" else lite

    def _is_proc_running(name: str) -> bool:
        try:
            r = subprocess.run(["pgrep", "-x", name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return r.returncode == 0
        except Exception:
            return False

    return {
        "appex_enabled": not appex_disabled,
        "ocr_enabled": not ocr_disabled,
        "appex_running": _is_proc_running("WeChatAppEx.rea"),
        "ocr_running": _is_proc_running("wxocr.real"),
        "wechat_running": _is_proc_running("wechat"),
        "wechat_stopped": os.path.isfile(WECHAT_STOPPED_FILE),
    }


def stop_wechat_app() -> dict:
    with open(WECHAT_STOPPED_FILE, "w", encoding="utf-8") as f:
        f.write("1\n")
    for proc_name in WECHAT_PROC_NAMES:
        subprocess.run(["pkill", "-x", proc_name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.35)
    return get_modules_state()


def _any_wechat_proc_running() -> bool:
    for proc_name in WECHAT_PROC_NAMES:
        if subprocess.run(["pgrep", "-x", proc_name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
            return True
    return False


def stop_wechat_and_wait(timeout: float = 8.0) -> bool:
    """Stop WeChat and wait until all WeChat processes exit cleanly before editing MMKV files."""
    with open(WECHAT_STOPPED_FILE, "w", encoding="utf-8") as f:
        f.write("1\n")
    for proc_name in WECHAT_PROC_NAMES:
        subprocess.run(["pkill", "-x", proc_name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    deadline = time.time() + timeout
    kill_sent = False
    kill_at = time.time() + min(5.0, timeout * 0.65)
    while time.time() < deadline:
        if not _any_wechat_proc_running():
            time.sleep(0.25)
            return True
        if not kill_sent and time.time() >= kill_at:
            kill_sent = True
            for proc_name in WECHAT_PROC_NAMES:
                subprocess.run(["pkill", "-9", "-x", proc_name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(0.2)
    return not _any_wechat_proc_running()


# ---- WeChat 4.x MMKV global_config parser/writer (uses system openssl, zero extra deps) ----

def _varint_decode(buf: bytes, pos: int):
    value = 0
    shift = 0
    while pos < len(buf):
        c = buf[pos]
        value |= (c & 0x7F) << shift
        pos += 1
        shift += 7
        if not (c & 0x80):
            return value, pos
    return None, pos


def _varint_encode(value: int) -> bytes:
    out = bytearray()
    while True:
        b = value & 0x7F
        value >>= 7
        if value:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def _parse_mmkv_records(pt: bytes):
    def try_parse(start: int):
        recs = []
        pos = start
        while pos < len(pt):
            klen, p2 = _varint_decode(pt, pos)
            if klen is None or klen == 0 or klen > 512 or p2 + klen > len(pt):
                return None
            key = pt[p2:p2 + klen]
            if not all(32 <= c < 127 for c in key):
                return None
            vlen, p3 = _varint_decode(pt, p2 + klen)
            if vlen is None or p3 + vlen > len(pt):
                return None
            value = pt[p3:p3 + vlen]
            recs.append((key, value))
            pos = p3 + vlen
        return recs if pos == len(pt) and recs else None

    recs = try_parse(0)
    if recs is not None:
        return b"", recs
    if len(pt) >= 4:
        recs = try_parse(4)
        if recs is not None:
            return pt[:4], recs
    raise ValueError("配置文件解密失败或格式不正确，请确认上传的是配对的 global_config 与 global_config.crc")


def _build_mmkv_records(holder: bytes, recs: list[tuple[bytes, bytes]]) -> bytes:
    out = bytearray(holder)
    for key, value in recs:
        out += _varint_encode(len(key)) + key
        out += _varint_encode(len(value)) + value
    return bytes(out)


def _encode_mmkv_string(text: str) -> bytes:
    raw = text.encode("utf-8")
    return _varint_encode(len(raw)) + raw


def _decode_mmkv_string(value: bytes | None) -> str | None:
    if not value:
        return None
    n, p = _varint_decode(value, 0)
    if n is None or p + n > len(value):
        return None
    try:
        return value[p:p + n].decode("utf-8")
    except UnicodeDecodeError:
        return None


def _aes128_cfb(buf: bytes, key: bytes, iv: bytes, decrypt: bool) -> bytes:
    mode_flag = "-d" if decrypt else "-e"
    proc = subprocess.run(
        ["openssl", "enc", mode_flag, "-aes-128-cfb", "-K", key.hex(), "-iv", iv.hex(), "-nopad"],
        input=buf,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=5,
    )
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise ValueError(f"OpenSSL AES-128-CFB 加解密失败: {err or proc.returncode}")
    return proc.stdout


class MMKVConfig:
    """In-memory WeChat 4.x MMKV config reader/writer compatible with wx_config_tool.py."""

    def __init__(self, data: bytes, meta: bytes, key: bytes = MMKV_DEFAULT_KEY):
        if len(data) < 8:
            raise ValueError("global_config 文件内容过短或已损坏")
        if len(meta) < 0x28:
            raise ValueError("global_config.crc 文件内容过短或已损坏")
        self.data = bytes(data)
        self.meta = bytearray(meta)
        self.key = key
        self.stored_crc = int.from_bytes(self.meta[0:4], "little")
        self.version = int.from_bytes(self.meta[4:8], "little")
        self.actual = int.from_bytes(self.meta[0x1C:0x20], "little")
        self.iv = bytes(self.meta[0x0C:0x1C])
        self.size = self.actual if self.version >= 3 else int.from_bytes(self.data[:4], "little")
        if self.size <= 0 or self.size > len(self.data) - 4:
            raise ValueError(f"global_config 与 .crc 文件不匹配（长度异常: {self.size}/{len(self.data)}）")
        ciphertext = self.data[4:4 + self.size]
        self.crc_valid = (zlib.crc32(ciphertext) & 0xFFFFFFFF) == self.stored_crc
        self.plain = _aes128_cfb(ciphertext, self.key, self.iv, decrypt=True)
        self.holder, self.records = _parse_mmkv_records(self.plain)

    @classmethod
    def from_path(cls, path: str, key: bytes = MMKV_DEFAULT_KEY) -> "MMKVConfig":
        crc_path = path + ".crc"
        if not os.path.isfile(path) or not os.path.isfile(crc_path):
            raise FileNotFoundError("未找到容器内的 global_config 或 global_config.crc")
        with open(path, "rb") as f:
            data = f.read()
        with open(crc_path, "rb") as f:
            meta = f.read()
        return cls(data, meta, key)

    def get(self, key: str) -> bytes | None:
        kb = key.encode("utf-8")
        for k, v in reversed(self.records):
            if k == kb:
                return v
        return None

    def get_string(self, key: str) -> str | None:
        return _decode_mmkv_string(self.get(key))

    def set_string(self, key: str, text: str) -> bool:
        kb = key.encode("utf-8")
        vb = _encode_mmkv_string(text)
        replaced = False
        new_records: list[tuple[bytes, bytes]] = []
        for k, v in self.records:
            if k == kb:
                if not replaced:
                    new_records.append((kb, vb))
                    replaced = True
            else:
                new_records.append((k, v))
        if not replaced:
            new_records.append((kb, vb))
        self.records = new_records
        return replaced

    def serialize(self) -> tuple[bytes, bytes]:
        plain = _build_mmkv_records(self.holder, self.records)
        ciphertext = _aes128_cfb(plain, self.key, self.iv, decrypt=False)
        crc = zlib.crc32(ciphertext) & 0xFFFFFFFF
        total = 4 + len(ciphertext)
        file_size = len(self.data)
        while file_size < total:
            file_size = 4096 if file_size < 4096 else file_size * 2
        out = struct.pack("<I", len(ciphertext)) + ciphertext
        if len(out) < file_size:
            out += b"\x00" * (file_size - len(out))
        meta_out = bytearray(self.meta)
        meta_out[0:4] = struct.pack("<I", crc)
        meta_out[0x1C:0x20] = struct.pack("<I", len(ciphertext))
        meta_bytes = bytes(meta_out)
        # In-memory round-trip verification before touching disk
        chk = MMKVConfig(out, meta_bytes, self.key)
        if not chk.crc_valid or chk.records != self.records:
            raise RuntimeError("新配置写入前自检失败")
        return out, meta_bytes


def _is_valid_device_id_format(dev: str) -> bool:
    return (
        len(dev) == 33
        and dev[0].isalpha()
        and all(c in "0123456789abcdefABCDEF" for c in dev[1:])
    )


def _count_config_backups() -> int:
    if not os.path.isdir(GLOBAL_CONFIG_BACKUP_ROOT):
        return 0
    try:
        return sum(
            1
            for name in os.listdir(GLOBAL_CONFIG_BACKUP_ROOT)
            if os.path.isdir(os.path.join(GLOBAL_CONFIG_BACKUP_ROOT, name))
        )
    except OSError:
        return 0


def _extract_uploaded_config_pair(files: list[dict]) -> tuple[bytes, bytes]:
    cfg_bytes = None
    crc_bytes = None
    for item in files:
        fname = os.path.basename((item.get("filename") or "").replace("\\", "/")).strip().lower()
        field = (item.get("field") or "").strip().lower()
        data = item.get("data") or b""
        if len(data) > 16 * 1024 * 1024:
            raise ValueError("上传的文件过大，请确认选择的是 global_config 与 global_config.crc")
        if fname == "global_config" or field == "config":
            cfg_bytes = data
        elif fname == "global_config.crc" or field == "crc":
            crc_bytes = data
    if cfg_bytes is None and crc_bytes is None:
        raise ValueError("请同时上传 global_config 和 global_config.crc 两个文件")
    if cfg_bytes is None:
        raise ValueError("缺少 global_config 文件")
    if crc_bytes is None:
        raise ValueError("缺少 global_config.crc 文件（解密必需）")
    return cfg_bytes, crc_bytes


def get_device_id_info() -> dict:
    exists = os.path.isfile(GLOBAL_CONFIG_PATH) and os.path.isfile(GLOBAL_CONFIG_CRC_PATH)
    device_id = None
    parse_error = ""
    if exists:
        try:
            mm = MMKVConfig.from_path(GLOBAL_CONFIG_PATH)
            device_id = mm.get_string(DEVICE_ID_KEY)
        except Exception as exc:
            parse_error = str(exc)
    mod = get_modules_state()
    return {
        "exists": exists,
        "device_id": device_id,
        "parse_error": parse_error,
        "config_path": GLOBAL_CONFIG_PATH,
        "wechat_running": mod["wechat_running"],
        "backup_count": _count_config_backups(),
    }


def inspect_uploaded_device_id(files: list[dict]) -> dict:
    cfg_bytes, crc_bytes = _extract_uploaded_config_pair(files)
    uploaded = MMKVConfig(cfg_bytes, crc_bytes)
    dev = uploaded.get_string(DEVICE_ID_KEY)
    if not dev:
        raise ValueError("上传的 global_config 中未找到设备 ID (key_wechat_device_id)")
    cur_info = get_device_id_info()
    cur_dev = cur_info.get("device_id")
    return {
        "device_id": dev,
        "current_device_id": cur_dev,
        "same_as_current": bool(cur_dev and cur_dev == dev),
        "crc_valid": uploaded.crc_valid,
        "format_valid": _is_valid_device_id_format(dev),
        "record_count": len(uploaded.records),
        "target_exists": cur_info["exists"],
    }


def clone_device_id_from_upload(files: list[dict]) -> dict:
    with DEVICE_CLONE_LOCK:
        # 1. Validate & extract device ID from uploaded files BEFORE stopping WeChat
        cfg_bytes, crc_bytes = _extract_uploaded_config_pair(files)
        uploaded = MMKVConfig(cfg_bytes, crc_bytes)
        target_dev = uploaded.get_string(DEVICE_ID_KEY)
        if not target_dev:
            raise ValueError("上传的 global_config 中未找到设备 ID (key_wechat_device_id)")

        if not (os.path.isfile(GLOBAL_CONFIG_PATH) and os.path.isfile(GLOBAL_CONFIG_CRC_PATH)):
            raise ValueError("容器尚未生成微信配置文件，请先启动一次微信后再试")

        # 2. Stop WeChat completely so it will not overwrite mmap'd MMKV files
        if not stop_wechat_and_wait(timeout=8.0):
            raise RuntimeError("等待微信进程退出超时，请先手动关闭微信后再重试")

        # 3. Backup existing container global_config + global_config.crc
        os.makedirs(GLOBAL_CONFIG_BACKUP_ROOT, exist_ok=True)
        stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        backup_name = stamp
        backup_dir = os.path.join(GLOBAL_CONFIG_BACKUP_ROOT, backup_name)
        idx = 1
        while os.path.exists(backup_dir):
            backup_name = f"{stamp}_{idx}"
            backup_dir = os.path.join(GLOBAL_CONFIG_BACKUP_ROOT, backup_name)
            idx += 1
        os.makedirs(backup_dir, exist_ok=True)
        bak_cfg = os.path.join(backup_dir, "global_config")
        bak_crc = os.path.join(backup_dir, "global_config.crc")
        shutil.copy2(GLOBAL_CONFIG_PATH, bak_cfg)
        shutil.copy2(GLOBAL_CONFIG_CRC_PATH, bak_crc)
        if not (os.path.isfile(bak_cfg) and os.path.getsize(bak_cfg) > 0 and os.path.isfile(bak_crc) and os.path.getsize(bak_crc) > 0):
            raise RuntimeError("备份原配置文件失败，已中止写入")

        # 4. Read freshly flushed container config, patch ONLY key_wechat_device_id, write & verify
        try:
            current = MMKVConfig.from_path(GLOBAL_CONFIG_PATH)
            prev_dev = current.get_string(DEVICE_ID_KEY)
            current.set_string(DEVICE_ID_KEY, target_dev)
            out_data, out_meta = current.serialize()

            with open(GLOBAL_CONFIG_PATH, "wb") as f:
                f.write(out_data)
            with open(GLOBAL_CONFIG_CRC_PATH, "wb") as f:
                f.write(out_meta)

            verified = MMKVConfig.from_path(GLOBAL_CONFIG_PATH)
            if not verified.crc_valid or verified.get_string(DEVICE_ID_KEY) != target_dev:
                raise RuntimeError("写入后回读校验不一致")
        except Exception as exc:
            # Roll back immediately from backup on any error
            try:
                shutil.copy2(bak_cfg, GLOBAL_CONFIG_PATH)
                shutil.copy2(bak_crc, GLOBAL_CONFIG_CRC_PATH)
            except Exception:
                pass
            raise RuntimeError(f"写入新设备 ID 失败，已自动恢复原配置: {exc}") from exc

        # 5. Restart WeChat automatically
        mod_state = start_wechat_app()
        print(
            f"[wechat-daemon] Cloned device ID {prev_dev} -> {target_dev} (backup: backups/{backup_name})",
            flush=True,
        )
        return {
            "previous_device_id": prev_dev,
            "device_id": target_dev,
            "backup_dir": f"backups/{backup_name}",
            "backup_count": _count_config_backups(),
            "wechat_running": mod_state["wechat_running"],
        }


def start_wechat_app() -> dict:
    try:
        if os.path.exists(WECHAT_STOPPED_FILE):
            os.remove(WECHAT_STOPPED_FILE)
    except OSError:
        pass
    # Launch/activate immediately if not already starting via autostart loop
    if subprocess.run(["pgrep", "-x", "wechat"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode != 0:
        subprocess.Popen(
            ["/usr/bin/wechat"],
            env=x11_env(),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    else:
        # Bring existing WeChat window to front
        subprocess.Popen(
            ["/usr/bin/wechat"],
            env=x11_env(),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    time.sleep(0.35)
    return get_modules_state()


def set_modules_state(appex_enabled: bool, ocr_enabled: bool, restart_wechat: bool = False) -> dict:
    prev = get_modules_state()
    with open(MODULES_ENV_FILE, "w", encoding="utf-8") as f:
        f.write(f"WECHAT_DISABLE_APPEX={'false' if appex_enabled else 'true'}\n")
        f.write(f"WECHAT_DISABLE_OCR={'false' if ocr_enabled else 'true'}\n")

    if not appex_enabled:
        subprocess.run(["pkill", "-x", "WeChatAppEx.rea"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not ocr_enabled:
        subprocess.run(["pkill", "-x", "wxocr.real"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    restarted = False
    if restart_wechat or (appex_enabled and not prev["appex_enabled"]):
        subprocess.run(["pkill", "-x", "wechat"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        restarted = True

    state = get_modules_state()
    state["restarted"] = restarted
    return state


def x11_env():
    env = os.environ.copy()
    env["DISPLAY"] = DISPLAY
    return env


def set_xclip(target: str, data: bytes):
    """Write bytes to X11 CLIPBOARD with the given MIME target without blocking on xclip's background child."""
    proc = subprocess.Popen(
        ["xclip", "-selection", "clipboard", "-t", target, "-i"],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=x11_env(),
    )
    assert proc.stdin is not None
    proc.stdin.write(data)
    proc.stdin.close()
    # Wait briefly for parent xclip process to fork and exit cleanly
    try:
        proc.wait(timeout=2)
    except subprocess.TimeoutExpired:
        pass


def clear_x11_clipboard():
    """Clear X11 CLIPBOARD selection cleanly so refreshing the page will not re-trigger file export."""
    try:
        subprocess.run(
            ["xsel", "-bc"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env=x11_env(),
            timeout=2,
        )
    except Exception:
        set_xclip("UTF8_STRING", b"")


def resolve_allowed_file(uri: str):
    uri = (uri or "").strip()
    if not uri:
        return None, 400, "missing uri"
    if uri.startswith("file://"):
        file_path = urllib.parse.unquote(urllib.parse.urlparse(uri).path)
    else:
        file_path = uri
    real_path = os.path.realpath(file_path)
    allowed = any(
        real_path == root or real_path.startswith(root + os.sep)
        for root in ALLOWED_DOWNLOAD_ROOTS
    )
    if not allowed:
        return None, 403, "path not allowed"
    if not os.path.isfile(real_path):
        return None, 404, "file not found"
    return real_path, 200, ""


def classify_ext(ext: str) -> str:
    ext = ext.lower().lstrip(".")
    if ext in ("mp4", "mov", "mkv", "avi", "webm", "flv", "m4v", "wmv"):
        return "video"
    if ext in ("png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "heic"):
        return "image"
    if ext in ("mp3", "wav", "ogg", "flac", "aac", "m4a", "silk", "amr"):
        return "audio"
    if ext in ("zip", "rar", "7z", "tar", "gz", "bz2", "xz"):
        return "archive"
    if ext in ("pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "csv"):
        return "doc"
    return "file"


def trigger_ctrl_v(delay: float = 0.08):
    if delay > 0:
        time.sleep(delay)
    subprocess.run(
        ["xdotool", "key", "--clearmodifiers", "ctrl+v"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=x11_env(),
        timeout=3,
    )


def sanitize_filename(name: str) -> str:
    name = os.path.basename(name.replace("\\", "/")).strip()
    name = re.sub(r"[\x00-\x1f/\\]", "_", name)
    if not name or name in (".", ".."):
        name = f"paste_{int(time.time())}.bin"
    return name


def save_unique_file(filename: str, data: bytes) -> str:
    """Save data under the requested filename or an available numbered variant."""
    os.makedirs(DOWNLOADS_DIR, exist_ok=True)
    safe = sanitize_filename(filename)
    base, ext = os.path.splitext(safe)
    candidate = os.path.join(DOWNLOADS_DIR, safe)
    index = 1
    while True:
        try:
            with open(candidate, "xb") as output:
                output.write(data)
            return candidate
        except FileExistsError:
            candidate = os.path.join(DOWNLOADS_DIR, f"{base}_{index}{ext}")
            index += 1


def to_png_bytes(data: bytes) -> bytes:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return data
    img = Image.open(io.BytesIO(data))
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


def parse_multipart(content_type: str, body: bytes):
    raw_msg = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("utf-8") + body
    msg = BytesParser(policy=email_policy).parsebytes(raw_msg)
    fields = {}
    files = []
    if msg.is_multipart():
        for part in msg.iter_parts():
            cd = part.get("Content-Disposition", "")
            if not cd:
                continue
            name = part.get_param("name", header="content-disposition")
            filename = part.get_param("filename", header="content-disposition")
            payload = part.get_payload(decode=True) or b""
            if filename is not None:
                files.append({
                    "field": name,
                    "filename": filename,
                    "content_type": part.get_content_type(),
                    "data": payload,
                })
            elif name:
                fields[name] = payload.decode("utf-8", errors="replace")
    return fields, files


class PasteHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        print(f"[paste-bridge] {format % args}", flush=True)

    def _send_json(self, code: int, obj: dict):
        payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path_clean = parsed.path.rstrip("/")
        if path_clean.endswith("/health"):
            self._send_json(200, {"ok": True})
            return

        if path_clean.endswith("/meta"):
            qs = urllib.parse.parse_qs(parsed.query)
            uris = [u.strip() for u in qs.get("uri", []) if u.strip()]
            items = []
            for u in uris:
                real_path, code, err = resolve_allowed_file(u)
                if code != 200 or not real_path:
                    continue
                st = os.stat(real_path)
                fname = os.path.basename(real_path)
                ext = os.path.splitext(fname)[1].lstrip(".").upper()
                items.append({
                    "uri": u,
                    "name": fname,
                    "size": st.st_size,
                    "mtime": int(st.st_mtime),
                    "ext": ext or "FILE",
                    "category": classify_ext(ext),
                })
            self._send_json(200, {"ok": True, "files": items})
            return

        if path_clean.endswith("/download"):
            qs = urllib.parse.parse_qs(parsed.query)
            uri = (qs.get("uri") or [""])[0].strip()
            real_path, code, err = resolve_allowed_file(uri)
            if code != 200 or not real_path:
                self._send_json(code, {"ok": False, "error": err})
                return
            try:
                file = open(real_path, "rb")
            except FileNotFoundError:
                self._send_json(404, {"ok": False, "error": "file not found"})
                return
            except OSError as exc:
                self.log_message("Download error: %s", exc)
                self._send_json(500, {"ok": False, "error": "could not open file"})
                return
            with file:
                size = os.fstat(file.fileno()).st_size
                fname = os.path.basename(real_path)
                encoded_name = urllib.parse.quote(fname, safe="")
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(size))
                self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{encoded_name}")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                try:
                    shutil.copyfileobj(file, self.wfile, length=65536)
                except BrokenPipeError:
                    pass
                except OSError as exc:
                    self.log_message("Download error: %s", exc)
            return

        if parsed.path.rstrip("/") == "/api/paste/modules":
            data = get_modules_state()
            self._send_json(200, {"ok": True, **data})
            return

        if parsed.path.rstrip("/") == "/api/paste/stats":
            mem_bytes = get_container_mem_bytes()
            self._send_json(200, {
                "ok": True,
                "mem_bytes": mem_bytes,
                "mem_mb": round(mem_bytes / (1024 * 1024)),
            })
            return

        if parsed.path.rstrip("/") == "/api/paste/device-id":
            data = get_device_id_info()
            self._send_json(200, {"ok": True, **data})
            return

        if path_clean == "/api/paste/events":
            self._send_events()
            return

        self._send_json(404, {"ok": False, "error": "not found"})

    def _send_events(self):
        """Stream clipboard and file events until the recorded session is revoked."""
        watch = SessionWatch.connect(self.headers.get("Cookie", ""))
        if watch is None:
            self._send_json(401, {"code": 401, "msg": "请先登录", "data": None})
            return

        with watch.connection:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-store, no-transform")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            try:
                self.wfile.write(b": connected\n\n")
                self.wfile.flush()
                with SSE_COND:
                    last_seq = SSE_SEQ
                while True:
                    with SSE_COND:
                        if SSE_SEQ == last_seq:
                            SSE_COND.wait(timeout=2.0)
                        pending = [event for event in SSE_HISTORY if event[0] > last_seq]
                    if not watch.is_active():
                        return
                    if pending:
                        last_seq = pending[-1][0]
                        for _, event_name, data in pending:
                            payload = json.dumps(data, ensure_ascii=False)
                            message = f"event: {event_name}\ndata: {payload}\n\n"
                            self.wfile.write(message.encode("utf-8"))
                    else:
                        self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
            except OSError:
                return

    def do_POST(self):
        try:
            parsed = urllib.parse.urlparse(self.path)
            path_clean = parsed.path.rstrip("/")
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length) if length > 0 else b""
            ctype = self.headers.get("Content-Type", "")

            if path_clean in ("/api/paste/device-id/inspect", "/api/paste/device-id/clone"):
                if not ctype.startswith("multipart/form-data"):
                    self._send_json(415, {"ok": False, "error": "请使用 multipart/form-data 上传文件"})
                    return
                _, files = parse_multipart(ctype, body)
                try:
                    if path_clean.endswith("/inspect"):
                        res = inspect_uploaded_device_id(files)
                    else:
                        res = clone_device_id_from_upload(files)
                    self._send_json(200, {"ok": True, **res})
                except ValueError as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                except RuntimeError as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            if ctype.startswith("application/json"):
                req = json.loads(body.decode("utf-8") or "{}")
                action = req.get("action", "trigger_paste")
                if action == "text":
                    text = req.get("text", "")
                    set_xclip("UTF8_STRING", text.encode("utf-8"))
                    trigger_ctrl_v(0.06)
                    self._send_json(200, {"ok": True, "mode": "text"})
                    return
                elif action == "trigger_paste":
                    trigger_ctrl_v(0.02)
                    self._send_json(200, {"ok": True, "mode": "trigger_paste"})
                    return
                elif action == "clear_clipboard":
                    clear_x11_clipboard()
                    self._send_json(200, {"ok": True, "mode": "clear_clipboard"})
                    return
                elif action == "cleanup_save":
                    token = str(req.get("token", "")).strip()
                    removed = cleanup_save_task(token)
                    self._send_json(200, {"ok": True, "removed": removed})
                    return
                elif action == "open_url":
                    url = str(req.get("url", "")).strip()
                    if not url.startswith(("http://", "https://")) or len(url) > 8192:
                        self._send_json(400, {"ok": False, "error": "invalid url"})
                        return
                    seq = publish_open_url(url)
                    self._send_json(200, {"ok": True, "seq": seq})
                    return
                elif action == "stop_wechat":
                    res = stop_wechat_app()
                    self._send_json(200, {"ok": True, **res})
                    return
                elif action == "start_wechat":
                    res = start_wechat_app()
                    self._send_json(200, {"ok": True, **res})
                    return
                elif action == "set_modules":
                    cur = get_modules_state()
                    appex_en = bool(req.get("appex_enabled", cur["appex_enabled"]))
                    ocr_en = bool(req.get("ocr_enabled", cur["ocr_enabled"]))
                    restart = bool(req.get("restart_wechat", False))
                    res = set_modules_state(appex_en, ocr_en, restart_wechat=restart)
                    self._send_json(200, {"ok": True, **res})
                    return
                else:
                    self._send_json(400, {"ok": False, "error": f"unknown action: {action}"})
                    return

            if ctype.startswith("multipart/form-data"):
                fields, files = parse_multipart(ctype, body)
                if not files:
                    self._send_json(400, {"ok": False, "error": "no files provided"})
                    return

                kind = fields.get("kind", "file")
                if kind == "image" and len(files) == 1:
                    png_bytes = to_png_bytes(files[0]["data"])
                    set_xclip("image/png", png_bytes)
                    trigger_ctrl_v(0.09)
                    self._send_json(200, {"ok": True, "mode": "image", "bytes": len(png_bytes)})
                    return

                saved_paths = []
                for f in files:
                    saved = save_unique_file(f["filename"], f["data"])
                    saved_paths.append(saved)

                uri_lines = [
                    "file://" + urllib.parse.quote(p, safe="/:@!$&'()*+,;=-._~")
                    for p in saved_paths
                ]
                uri_list = ("\r\n".join(uri_lines) + "\r\n").encode("utf-8")
                set_xclip("text/uri-list", uri_list)
                trigger_ctrl_v(0.10)
                self._send_json(200, {
                    "ok": True,
                    "mode": "file",
                    "files": [os.path.basename(p) for p in saved_paths],
                })
                return

            self._send_json(415, {"ok": False, "error": f"unsupported content-type: {ctype}"})
        except Exception as exc:
            self.log_message("Error handling POST: %s", exc)
            self._send_json(500, {"ok": False, "error": str(exc)})


class DesktopWallpaper:
    """Zero-CPU static X11 root-window ambient mesh wallpaper (picom _XROOTPMAP_ID compatible).
    Renders once per screen resolution change (~50ms) and frees previous Pixmap to prevent leaks.
    """

    IMAGE_CANDIDATES = (
        "/config/wallpaper.png",
        "/config/wallpaper.jpg",
        "/config/wallpaper.jpeg",
        "/config/wallpaper.webp",
        "/etc/xdg/wechat-wallpaper.jpg",
    )

    def __init__(self):
        self._disp = None
        self._pixmap = None
        self._last_sig = None

    def _render_ambient_mesh(self, w: int, h: int) -> Image.Image:
        gw, gh = 160, 100
        buf = bytearray(gw * gh * 3)
        idx = 0
        for y in range(gh):
            ny = y / (gh - 1)
            br = 13.0 + 7.0 * ny
            bg = 17.0 + 9.0 * ny
            bb = 23.0 + 13.0 * ny
            dy1 = ((ny - 0.22) / 0.55) ** 2
            dy2 = ((ny - 0.80) / 0.58) ** 2
            dy3 = ((ny - 0.48) / 0.40) ** 2
            for x in range(gw):
                nx = x / (gw - 1)
                w1 = math.exp(-(((nx - 0.18) / 0.55) ** 2 + dy1) * 1.8)
                w2 = math.exp(-(((nx - 0.84) / 0.58) ** 2 + dy2) * 1.7)
                w3 = math.exp(-(((nx - 0.50) / 0.36) ** 2 + dy3) * 2.2)
                buf[idx] = int(min(255, br + 10.0 * w1 + 18.0 * w2 + 14.0 * w3))
                buf[idx + 1] = int(min(255, bg + 54.0 * w1 + 30.0 * w2 + 20.0 * w3))
                buf[idx + 2] = int(min(255, bb + 46.0 * w1 + 66.0 * w2 + 26.0 * w3))
                idx += 3
        return Image.frombytes("RGB", (gw, gh), bytes(buf)).resize((w, h), Image.Resampling.BICUBIC)

    def _find_image(self):
        for p in self.IMAGE_CANDIDATES:
            if os.path.isfile(p):
                try:
                    return p, os.path.getmtime(p)
                except OSError:
                    pass
        return None, 0.0

    def ensure(self, w: int, h: int):
        if w <= 0 or h <= 0:
            return
        img_path, img_mtime = self._find_image()
        sig = (w, h, img_path, img_mtime)
        if sig == self._last_sig:
            return
        try:
            from Xlib import X, Xatom, display

            if self._disp is None:
                self._disp = display.Display(DISPLAY)
            d = self._disp
            s = d.screen()
            root = s.root

            if img_path:
                img = ImageOps.fit(Image.open(img_path).convert("RGB"), (w, h), method=Image.Resampling.LANCZOS)
            else:
                img = self._render_ambient_mesh(w, h)
            raw = img.tobytes("raw", "BGRX")

            pm = root.create_pixmap(w, h, s.root_depth)
            gc = pm.create_gc()
            strip_h = max(1, min(64, 200000 // (w * 4)))
            for y0 in range(0, h, strip_h):
                sh = min(strip_h, h - y0)
                chunk = raw[y0 * w * 4 : (y0 + sh) * w * 4]
                pm.put_image(gc, 0, y0, w, sh, X.ZPixmap, s.root_depth, 0, chunk)
            gc.free()

            root.change_attributes(background_pixmap=pm)
            for atom_name in ("_XROOTPMAP_ID", "ESETROOT_PMAP_ID"):
                atom = d.intern_atom(atom_name)
                root.change_property(atom, Xatom.PIXMAP, 32, [pm.id])
            root.clear_area(0, 0, w, h, False)
            d.flush()
            d.sync()

            if self._pixmap is not None:
                try:
                    self._pixmap.free()
                except Exception:
                    pass
            self._pixmap = pm
            self._last_sig = sig
        except Exception as exc:
            print(f"[wechat-daemon] wallpaper update skipped: {exc}", flush=True)
            self._disp = None
            self._pixmap = None
            self._last_sig = None


def watch_wechat_window_guard():
    """Surgical WeChat window guard (replaces wechat-window-guard.sh):
    1. Renders a zero-CPU ambient mesh X11 desktop wallpaper adapted to current screen size.
    2. Auto-maximizes newly appeared WeChat main window (class='wechat.wechat', title='微信', >=500x450) once.
    3. Auto-centers WeChat login / small window (<500x450) on first appearance, screen resize, or off-screen drift.
    4. Restores/wakes WeChat ONLY when total visible windows on desktop == 0 (never interrupts Mini-Programs/Channels).
    5. Respects /tmp/wechat-stopped so manually stopped WeChat stays closed.
    """
    maximized_once: set[str] = set()
    centered_screen: dict[str, tuple[int, int]] = {}
    wallpaper = DesktopWallpaper()
    last_wake_ts = 0.0
    env = x11_env()

    def get_screen_size() -> tuple[int, int]:
        try:
            g = subprocess.run(
                ["xdotool", "getdisplaygeometry"],
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=1,
            ).stdout.strip().split()
            if len(g) == 2 and g[0].isdigit() and g[1].isdigit():
                return int(g[0]), int(g[1])
        except Exception:
            pass
        try:
            d = subprocess.run(
                ["wmctrl", "-d"],
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=1,
            ).stdout
            m = re.search(r"DG:\s*(\d+)x(\d+)", d)
            if m:
                return int(m.group(1)), int(m.group(2))
        except Exception:
            pass
        return 0, 0

    def restore_window(wid: str):
        subprocess.run(["wmctrl", "-i", "-r", wid, "-b", "remove,hidden"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["xdotool", "windowmap", wid], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["wmctrl", "-i", "-a", wid], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    while True:
        try:
            if os.path.isfile(WECHAT_STOPPED_FILE):
                time.sleep(1.0)
                continue

            scr_w, scr_h = get_screen_size()
            if scr_w > 0 and scr_h > 0:
                wallpaper.ensure(scr_w, scr_h)
            out = subprocess.run(
                ["wmctrl", "-lxG"],
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=2,
            ).stdout
            visible_total = 0
            main_wid = ""
            main_hidden = False
            active_wids: set[str] = set()

            for line in out.splitlines():
                parts = line.split(None, 8)
                if len(parts) < 9:
                    continue
                wid, _, x_str, y_str, w_str, h_str, cls, _, title = parts
                active_wids.add(wid)
                props = subprocess.run(
                    ["xprop", "-id", wid, "_NET_WM_STATE", "WM_STATE"],
                    env=env,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    text=True,
                    timeout=1,
                ).stdout
                is_hidden = ("_NET_WM_STATE_HIDDEN" in props) or ("window state: Iconic" in props)
                if not is_hidden:
                    visible_total += 1

                if cls == "wechat.wechat" and title.strip() == "微信":
                    main_wid = wid
                    main_hidden = is_hidden
                    if not is_hidden and w_str.isdigit() and h_str.isdigit():
                        w_val, h_val = int(w_str), int(h_str)
                        if w_val >= 500 and h_val >= 450:
                            if wid not in maximized_once:
                                if ("_NET_WM_STATE_MAXIMIZED_VERT" not in props) or ("_NET_WM_STATE_MAXIMIZED_HORZ" not in props):
                                    subprocess.run(
                                        ["wmctrl", "-i", "-r", wid, "-b", "add,maximized_vert,maximized_horz"],
                                        env=env,
                                        stdout=subprocess.DEVNULL,
                                        stderr=subprocess.DEVNULL,
                                    )
                                maximized_once.add(wid)
                        elif scr_w > 0 and scr_h > 0:
                            try:
                                x_val, y_val = int(x_str), int(y_str)
                            except ValueError:
                                x_val, y_val = 0, 0
                            out_of_bounds = (
                                x_val < 0
                                or y_val < 0
                                or x_val + w_val > scr_w
                                or y_val + h_val > scr_h
                            )
                            if centered_screen.get(wid) != (scr_w, scr_h) or out_of_bounds:
                                target_x = max(0, (scr_w - w_val) // 2)
                                target_y = max(0, (scr_h - h_val) // 2)
                                subprocess.run(
                                    ["xdotool", "windowmove", wid, str(target_x), str(target_y)],
                                    env=env,
                                    stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL,
                                    timeout=2,
                                )
                                centered_screen[wid] = (scr_w, scr_h)

            if active_wids:
                maximized_once.intersection_update(active_wids)
                for stale_wid in list(centered_screen):
                    if stale_wid not in active_wids:
                        centered_screen.pop(stale_wid, None)

            if visible_total == 0:
                if main_wid and main_hidden:
                    restore_window(main_wid)
                elif subprocess.run(["pgrep", "-x", "wechat"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
                    now = time.time()
                    if now - last_wake_ts >= 2.0:
                        last_wake_ts = now
                        subprocess.Popen(
                            ["/usr/bin/wechat"],
                            env=env,
                            stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,
                            start_new_session=True,
                        )
        except Exception:
            pass
        time.sleep(0.5)


def main():
    threading.Thread(target=watch_x11_file_dialogs, daemon=True).start()
    threading.Thread(target=watch_wechat_window_guard, daemon=True).start()
    server = ThreadingHTTPServer((LISTEN_HOST, LISTEN_PORT), PasteHandler)
    print(f"[wechat-daemon] Listening on {LISTEN_HOST}:{LISTEN_PORT} (DISPLAY={DISPLAY})", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
