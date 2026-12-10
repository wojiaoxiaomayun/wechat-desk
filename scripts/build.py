#!/usr/bin/env python3
"""Build-time helper for WeChatDesk:
  - build.py resolve-wechat [arch] [page_url]  -> prints latest Linux WeChat .deb URL
  - build.py patch                              -> patches Selkies web/clipboard/fps, Openbox, and WeChat wrappers
"""

import glob
import json
import os
import re
import stat
import subprocess
import sys
import time
import urllib.request


def cmd_resolve_wechat(args: list[str]) -> int:
    arch = args[0] if len(args) > 0 and args[0] else ""
    page_url = args[1] if len(args) > 1 and args[1] else "https://linux.weixin.qq.com/"

    if not arch:
        arch = subprocess.check_output(["dpkg", "--print-architecture"], text=True).strip()

    arch_map = {"amd64": "x86_64", "x86_64": "x86_64", "arm64": "arm64", "aarch64": "arm64"}
    pkg_arch = arch_map.get(arch)
    if not pkg_arch:
        sys.stderr.write(f"Unsupported architecture: {arch}\n")
        return 1

    html = ""
    last_err = None
    for attempt in range(5):
        try:
            req = urllib.request.Request(page_url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                html = resp.read().decode("utf-8", errors="replace")
            break
        except Exception as exc:
            last_err = exc
            time.sleep(5)
    if not html:
        sys.stderr.write(f"Failed to fetch {page_url}: {last_err}\n")
        return 1

    pattern = re.compile(rf"https://[^\"'\s<>]+WeChatLinux_{re.escape(pkg_arch)}\.deb")
    m = pattern.search(html)
    if not m:
        sys.stderr.write(f"Could not find WeChatLinux_{pkg_arch}.deb on {page_url}\n")
        return 1

    print(m.group(0))
    return 0


def _is_disabled_helper(var_name: str) -> str:
    return (
        'if [ -f /tmp/wechat-modules.env ]; then . /tmp/wechat-modules.env; fi\n'
        f'VAL="${{{var_name}:-}}"\n'
        'if [ -z "$VAL" ]; then VAL="${WECHAT_LITE_MODE:-false}"; fi\n'
        'case "$VAL" in\n'
        '  1|true|TRUE|True|yes|YES|on|ON) exit 0 ;;\n'
        'esac\n'
    )


def _patch_selkies_auth(source: str) -> str:
    """Return Selkies source with a session guard and loopback-only TCP listeners.

    Raise RuntimeError when the installed source no longer matches the audited layout.
    """
    if source.count("ws_async.serve(") != 1 or source.count("web.TCPSite(") != 1:
        raise RuntimeError("Unexpected Selkies WebSocket or control-plane listener layout")

    stream_listener = (
        "                async with ws_async.serve(\n"
        "                    self.ws_handler,\n"
        '                    "0.0.0.0",\n'
        "                    self.port,\n"
    )
    replacements = {
        "import websockets.asyncio.server as ws_async\n": (
            "import websockets.asyncio.server as ws_async\n"
            "from wechat_session import guard_websocket\n"
        ),
        "    async def ws_handler(self, websocket):\n": (
            "    @guard_websocket\n"
            "    async def ws_handler(self, websocket):\n"
        ),
        stream_listener: stream_listener.replace("0.0.0.0", "127.0.0.1"),
        "web.TCPSite(control_plane_runner, '0.0.0.0', settings.control_port)": (
            "web.TCPSite(control_plane_runner, '127.0.0.1', settings.control_port)"
        ),
    }
    for before, after in replacements.items():
        if source.count(before) != 1:
            raise RuntimeError(f"Cannot apply Selkies session protection at: {before.strip()!r}")
        source = source.replace(before, after, 1)
    return source


def patch_selkies_features() -> None:
    """Disable unused Selkies capabilities and boot its packaged browser UI in WebSocket mode."""
    with open("/etc/nginx/nginx.conf", encoding="utf-8") as nginx_file:
        if not re.search(r"^\s*location\s+=\s+/websockets\s*\{", nginx_file.read(), re.MULTILINE):
            raise RuntimeError("Nginx is missing the exact Selkies WebSocket route /websockets")

    settings_paths = glob.glob("/lsiopy/lib/python*/site-packages/selkies/settings.py")
    asset_paths = glob.glob("/usr/share/selkies/web/assets/index-*.js")
    if len(settings_paths) != 1 or len(asset_paths) != 1:
        raise RuntimeError("Unexpected Selkies settings or dashboard bundle layout")

    settings_path = settings_paths[0]
    with open(settings_path, encoding="utf-8") as settings_file:
        settings_source = settings_file.read()
    settings_init = "settings_ws = AppSettings(FINAL_SETTING_DEFINITIONS_WEBSOCKETS)\n"
    if settings_source.count(settings_init) != 1:
        raise RuntimeError("Cannot locate the Selkies WebSocket settings initializer")
    patches = {
        settings_path: settings_source.replace(
            settings_init,
            settings_init + "settings_ws.command_enabled = (False, True)\nsettings_ws.file_transfers = []\n",
            1,
        ),
    }

    identifier = r"[A-Za-z_$][\w$]*"
    saved_mode = (
        rf'let (?P<saved>{identifier})=localStorage\.getItem\({identifier}\("stream_mode"\)\);'
        rf'window\.streamingMode=(?P=saved)\|\|{identifier}\|\|{identifier};'
    )
    mode_listener = (
        rf'window\.addEventListener\("message",(?P<handler>{identifier})\);'
        rf'function (?P=handler)\({identifier}\)\{{let {identifier}={identifier}\.data;'
        r'[^;]*?console\.log\(`Switching streaming mode to: [^`]+`\),'
        rf'localStorage\.setItem\({identifier}\("stream_mode"\),{identifier}\.mode\),'
        r'setTimeout\(\(\)=>\{window\.location\.reload\(\)\},2e3\)\)\}'
    )
    for bundle_path in [*asset_paths, "/usr/share/selkies/web/src/selkies-core.js"]:
        with open(bundle_path, encoding="utf-8") as bundle_file:
            bundle_source = bundle_file.read()
        if '.pathname+="websockets"' not in bundle_source:
            raise RuntimeError(f"Unexpected browser WebSocket route in {bundle_path}")
        bundle_source, mode_count = re.subn(saved_mode, 'window.streamingMode="websockets";', bundle_source)
        bundle_source, listener_count = re.subn(mode_listener, "", bundle_source)
        if mode_count != 1 or listener_count != 1:
            raise RuntimeError(f"Cannot lock the streaming mode in {bundle_path}")
        patches[bundle_path] = bundle_source

    for path, source in patches.items():
        with open(path, "w", encoding="utf-8") as target:
            target.write(source)


def cmd_patch() -> int:
    patch_selkies_features()

    # 1. Patch Selkies dashboard HTML & generate PWA manifest
    web_dir = "/usr/share/selkies/web"
    html_path = os.path.join(web_dir, "index.html")
    html = open(html_path, encoding="utf-8").read()

    if "<title>" in html:
        html = re.sub(r"<title>.*?</title>", "<title>微信</title>", html, count=1)
    else:
        html = html.replace("<head>", "<head><title>微信</title>", 1)

    html = html.replace('href="icon.png"', 'href="favicon.ico"')
    html = re.sub(r'(src="\./assets/index-[^"?]+\.js)(?:\?v=\d+)?"', r'\1?v=2"', html)
    css_tag = '<link rel="stylesheet" href="wechat-ui.css?v=25">'
    if css_tag not in html:
        assert "</head>" in html, f"</head> not found in {html_path}"
        html = html.replace("</head>", f"{css_tag}</head>", 1)

    js_tag = '<script src="wechat-ui.js?v=25"></script>'
    if js_tag not in html:
        assert "</body>" in html, f"</body> not found in {html_path}"
        html = html.replace("</body>", f"{js_tag}</body>", 1)

    open(html_path, "w", encoding="utf-8").write(html)
    print("Patched", html_path)

    manifest_path = os.path.join(web_dir, "manifest.json")
    manifest = {
        "name": "微信",
        "short_name": "微信",
        "manifest_version": 2,
        "version": "1.0.0",
        "display": "fullscreen",
        "background_color": "#000000",
        "theme_color": "#000000",
        "icons": [{"src": "favicon.ico", "type": "image/x-icon", "sizes": "64x64"}],
        "start_url": "/",
    }
    open(manifest_path, "w", encoding="utf-8").write(json.dumps(manifest, ensure_ascii=False, indent=2))
    print("Wrote", manifest_path)

    # 2. Configure Openbox rc.xml: maximize ONLY WeChat main window without border
    rc_path = "/etc/xdg/openbox/rc.xml"
    rc = open(rc_path, encoding="utf-8").read()
    rc = rc.replace('  <application class="*"><maximized>yes</maximized></application>\n', "")
    if 'class="wechat"' not in rc:
        assert "</applications>" in rc, f"</applications> not found in {rc_path}"
        rule = (
            '  <application class="wechat" title="微信" type="normal">\n'
            "    <decor>no</decor>\n"
            "    <iconic>no</iconic>\n"
            "    <maximized>yes</maximized>\n"
            "  </application>\n"
            "</applications>"
        )
        rc = rc.replace("</applications>", rule, 1)
    open(rc_path, "w", encoding="utf-8").write(rc)
    print("Patched", rc_path)

    # 3. Improve Selkies X11 clipboard reader for Qt/WeChat targets + faster 0.25s poll
    for ih_path in glob.glob("/lsiopy/lib/python*/site-packages/selkies/input_handler.py"):
        ih = open(ih_path, encoding="utf-8").read()
        old_block = """            if 'UTF8_STRING' in targets:
                proc_text = await subprocess.create_subprocess_exec(
                    "xclip", "-selection", "clipboard", "-o", "-t", "UTF8_STRING",
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE
                )
                stdout_text, _ = await asyncio.wait_for(proc_text.communicate(), timeout=1)
                if proc_text.returncode == 0:
                    return stdout_text.decode(), 'text/plain'"""
        new_block = """            for text_target in ('UTF8_STRING', 'text/plain;charset=utf-8', 'text/plain', 'text/uri-list', 'STRING'):
                if text_target in targets:
                    proc_text = await subprocess.create_subprocess_exec(
                        "xclip", "-selection", "clipboard", "-o", "-t", text_target,
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE
                    )
                    stdout_text, _ = await asyncio.wait_for(proc_text.communicate(), timeout=1)
                    if proc_text.returncode == 0 and stdout_text:
                        return stdout_text.decode('utf-8', errors='replace'), 'text/plain'"""
        if old_block in ih:
            ih = ih.replace(old_block, new_block, 1)
            ih = ih.replace("await asyncio.sleep(0.5)", "await asyncio.sleep(0.25)", 1)
        old_cursor = """    def _cursor_image_to_pil(self, cursor):
        byte_data = b''.join(p.to_bytes(4, 'little') for p in cursor.cursor_image)
        return Image.frombytes("RGBA", (cursor.width, cursor.height), byte_data, "raw", "BGRA")"""
        new_cursor = """    _CSS_CURSOR_HASH_MAP = None

    @classmethod
    def _get_css_cursor_map(cls):
        if cls._CSS_CURSOR_HASH_MAP is not None:
            return cls._CSS_CURSOR_HASH_MAP
        mapping = {}
        cdir = "/usr/share/icons/Adwaita/cursors"
        if os.path.isdir(cdir):
            import hashlib as _hl, struct as _st
            for cname in os.listdir(cdir):
                full = os.path.join(cdir, cname)
                if os.path.islink(full) or not os.path.isfile(full):
                    continue
                try:
                    data = open(full, "rb").read()
                    if data[:4] != b"Xcur":
                        continue
                    hdr_len, _ver, ntoc = _st.unpack_from("<III", data, 4)
                    pos = hdr_len
                    for _ in range(ntoc):
                        ctype, _sub, cpos = _st.unpack_from("<III", data, pos)
                        pos += 12
                        if ctype == 0xfffd0002:
                            chdr, _, _, _, w, h, _xh, _yh, _dl = _st.unpack_from("<IIIIIIIII", data, cpos)
                            pix = data[cpos + chdr : cpos + chdr + w * h * 4]
                            mapping[_hl.md5(pix).hexdigest()] = cname
                except Exception:
                    pass
        cls._CSS_CURSOR_HASH_MAP = mapping
        return mapping

    def _cursor_image_to_pil(self, cursor):
        byte_data = b''.join(p.to_bytes(4, 'little') for p in cursor.cursor_image)
        return Image.frombytes("RGBA", (cursor.width, cursor.height), byte_data, "raw", "BGRA")"""
        if old_cursor in ih and "_CSS_CURSOR_HASH_MAP" not in ih:
            ih = ih.replace(old_cursor, new_cursor, 1)
        old_ret = """        return {
            "curdata": png_data_b64.decode(),
            "width": cropped_im.width,
            "height": cropped_im.height,
            "hotx": new_hotx,
            "hoty": new_hoty,
            "handle": cursor.cursor_serial,
        }"""
        new_ret = """        import hashlib as _hl
        _raw_bytes = b''.join(p.to_bytes(4, 'little') for p in cursor.cursor_image)
        _css_cursor = self._get_css_cursor_map().get(_hl.md5(_raw_bytes).hexdigest(), "")
        return {
            "curdata": png_data_b64.decode(),
            "css_cursor": _css_cursor,
            "width": cropped_im.width,
            "height": cropped_im.height,
            "hotx": new_hotx,
            "hoty": new_hoty,
            "handle": cursor.cursor_serial,
        }"""
        if old_ret in ih and '"css_cursor"' not in ih:
            ih = ih.replace(old_ret, new_ret, 1)
        open(ih_path, "w", encoding="utf-8").write(ih)
        print("Patched", ih_path)

    # 4. Set Selkies default framerate to 30 FPS & fix H.264 decoder keyframe stall
    for st_path in glob.glob("/lsiopy/lib/python*/site-packages/selkies/settings.py"):
        st_src = open(st_path, encoding="utf-8").read()
        old_fr = "{'name': 'framerate', 'type': 'range', 'default': '8-120', 'meta': {'default_value': 60},"
        new_fr = "{'name': 'framerate', 'type': 'range', 'default': '8-120', 'meta': {'default_value': 30},"
        if old_fr in st_src:
            st_src = st_src.replace(old_fr, new_fr, 1)
            open(st_path, "w", encoding="utf-8").write(st_src)
            print("Patched", st_path)

    sk_paths = glob.glob("/lsiopy/lib/python*/site-packages/selkies/selkies.py")
    if len(sk_paths) != 1:
        raise RuntimeError("Expected one Selkies source file to apply session protection")
    sk_path = sk_paths[0]
    with open(sk_path, encoding="utf-8") as sk_file:
        sk_src = _patch_selkies_auth(sk_file.read())

    # Request an IDR frame when a non-initial settings update leaves the encoder unchanged.
    old_reconf = """                await self.reconfigure_displays()
        if is_initial_settings and self.client_settings_received"""
    new_reconf = """                await self.reconfigure_displays()
        elif display_id in self.capture_instances and display_state.get('encoder') != 'jpeg':
            try:
                cap_mod = self.capture_instances[display_id].get('module')
                if cap_mod and hasattr(cap_mod, 'request_idr_frame'):
                    cap_mod.request_idr_frame()
            except Exception:
                pass
        if is_initial_settings and self.client_settings_received"""
    if old_reconf in sk_src and "request_idr_frame()" not in sk_src:
        sk_src = sk_src.replace(old_reconf, new_reconf, 1)
    with open(sk_path, "w", encoding="utf-8") as sk_file:
        sk_file.write(sk_src)
    print("Patched", sk_path, "(session protection and IDR safety net)")

    # 4c. Selkies frontend bundle fixes:
    #     - Only wipe H.264 VideoDecoders when h264_fullcolor actually changes
    #     - Use native OS CSS cursors (default/text/pointer/resize...) when matched via css_cursor
    for js_path in glob.glob(os.path.join(web_dir, "assets", "index-*.js")) + [os.path.join(web_dir, "src", "selkies-core.js")]:
        if not os.path.isfile(js_path):
            continue
        js_src = open(js_path, encoding="utf-8").read()
        js_patched = re.sub(
            r"([A-Za-z_$][\w$]*)\.h264_fullcolor!==void 0&&\(([A-Za-z_$][\w$]*)=!!\1\.h264_fullcolor,",
            r"\1.h264_fullcolor!==void 0&&!!\1.h264_fullcolor!==\2&&(\2=!!\1.h264_fullcolor,",
            js_src,
        )
        if "this._cssCursor" not in js_patched:
            js_patched = js_patched.replace(
                '_updateBrowserCursor(){if(!this._cursorBase64Data){',
                '_updateBrowserCursor(){if(this._cssCursor){this.element.style.setProperty("cursor",this._cssCursor,"important");return}if(!this._cursorBase64Data){',
                1,
            )
            js_patched = re.sub(
                r'async updateServerCursor\(([A-Za-z_$][\w$]*)\)\{if\(!\1\.curdata\|\|parseInt\(\1\.handle,10\)===0\|\|this\._trackpadMode\)\{this\._cursorImageBitmap=null,this\._cursorBase64Data=null,',
                r'async updateServerCursor(\1){if(!\1.curdata||parseInt(\1.handle,10)===0||this._trackpadMode){this._cursorImageBitmap=null,this._cursorBase64Data=null,this._cssCursor=null,',
                js_patched,
                count=1,
            )
            js_patched = re.sub(
                r'this\._cursorBase64Data=([A-Za-z_$][\w$]*)\.curdata,!this\.inputAttached',
                r'this._cursorBase64Data=\1.curdata,this._cssCursor=\1.css_cursor||null,!this.inputAttached',
                js_patched,
                count=1,
            )
        if js_patched != js_src:
            open(js_path, "w", encoding="utf-8").write(js_patched)
            print("Patched", js_path, "(h264_fullcolor + native OS CSS cursors)")

    # 5. Wrap WeChatAppEx & wxocr with runtime-toggleable config support
    wex = "/opt/wechat/RadiumWMPF/runtime/WeChatAppEx"
    wex_real = "/opt/wechat/RadiumWMPF/runtime/WeChatAppEx.real"
    if os.path.isfile(wex) and not os.path.isfile(wex_real):
        os.rename(wex, wex_real)
    if os.path.isfile(wex_real):
        wrapper = (
            "#!/bin/sh\n"
            + _is_disabled_helper("WECHAT_DISABLE_APPEX")
            + 'SANDBOX_FLAG=""\n'
            'if [ "$(id -u)" -eq 0 ]; then\n'
            '  SANDBOX_FLAG="--no-sandbox"\n'
            "fi\n"
            'case " $* " in\n'
            '  *" --type="*) ;;\n'
            "  *)\n"
            '    exec /opt/wechat/RadiumWMPF/runtime/WeChatAppEx.real \\\n'
            '      $SANDBOX_FLAG \\\n'
            '      --renderer-process-limit=2 \\\n'
            '      --process-per-site \\\n'
            '      --num-raster-threads=1 \\\n'
            '      --disable-gpu-shader-disk-cache \\\n'
            '      --js-flags=--max-old-space-size=256 \\\n'
            '      "$@"\n'
            "    ;;\n"
            "esac\n"
            'exec /opt/wechat/RadiumWMPF/runtime/WeChatAppEx.real $SANDBOX_FLAG "$@"\n'
        )
        open(wex, "w", encoding="utf-8").write(wrapper)
        os.chmod(wex, stat.S_IRWXU | stat.S_IRGRP | stat.S_IXGRP | stat.S_IROTH | stat.S_IXOTH)
        print("Wrapped", wex)

    wxocr = "/opt/wechat/wxocr"
    wxocr_real = "/opt/wechat/wxocr.real"
    if os.path.isfile(wxocr) and not os.path.isfile(wxocr_real):
        os.rename(wxocr, wxocr_real)
    if os.path.isfile(wxocr_real):
        ocr_wrapper = (
            "#!/bin/sh\n"
            + _is_disabled_helper("WECHAT_DISABLE_OCR")
            + 'exec /opt/wechat/wxocr.real "$@"\n'
        )
        open(wxocr, "w", encoding="utf-8").write(ocr_wrapper)
        os.chmod(wxocr, stat.S_IRWXU | stat.S_IRGRP | stat.S_IXGRP | stat.S_IROTH | stat.S_IXOTH)
        print("Wrapped", wxocr)

    # 6. Register OS-level default browser MIME handlers (pointing to /usr/local/bin/wechat-daemon)
    os.makedirs("/usr/share/applications", exist_ok=True)
    open("/usr/share/applications/host-browser.desktop", "w", encoding="utf-8").write(
        "[Desktop Entry]\n"
        "Name=Host Browser\n"
        "Exec=/usr/local/bin/wechat-daemon open-url %u\n"
        "Type=Application\n"
        "Terminal=false\n"
        "NoDisplay=true\n"
        "MimeType=x-scheme-handler/http;x-scheme-handler/https;text/html;\n"
    )
    open("/usr/share/applications/mimeapps.list", "w", encoding="utf-8").write(
        "[Default Applications]\n"
        "x-scheme-handler/http=host-browser.desktop\n"
        "x-scheme-handler/https=host-browser.desktop\n"
        "text/html=host-browser.desktop\n"
    )
    for link_path in ("/usr/bin/xdg-open", "/usr/bin/x-www-browser"):
        if os.path.lexists(link_path):
            os.unlink(link_path)
        os.symlink("/usr/local/bin/wechat-daemon", link_path)

    # 7. Write Openbox menu
    os.makedirs("/defaults", exist_ok=True)
    open("/defaults/menu.xml", "w", encoding="utf-8").write(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<openbox_menu xmlns="http://openbox.org/3.4/menu">\n'
        '<menu id="root-menu" label="菜单">\n'
        '  <item label="启动微信"><action name="Execute"><command>/usr/bin/wechat</command></action></item>\n'
        "</menu>\n"
        "</openbox_menu>\n"
    )
    print("Configured MIME handlers and Openbox menu")
    return 0


def main() -> int:
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: build.py <resolve-wechat|patch>\n")
        return 2
    cmd = sys.argv[1]
    if cmd == "resolve-wechat":
        return cmd_resolve_wechat(sys.argv[2:])
    if cmd == "patch":
        return cmd_patch()
    sys.stderr.write(f"Unknown command: {cmd}\n")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
