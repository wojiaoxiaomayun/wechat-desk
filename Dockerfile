# ==============================================================================
# WeChatDesk - 轻量现代浏览器微信桌面工作台（多阶段构建，零 Hook 安全架构）
# Stage 1: 构建基于 React + Tailwind + 官方 shadcn/ui 的统一控制界面（运行时零 Node 依赖）
# ==============================================================================
FROM node:22-bookworm-slim AS ui-builder

ARG NPM_REGISTRY="https://registry.npmmirror.com"

WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.12.2 --activate
COPY ui/package.json ui/pnpm-lock.yaml ./
RUN if [ -n "$NPM_REGISTRY" ]; then pnpm config set registry "$NPM_REGISTRY"; fi && pnpm install --frozen-lockfile
COPY ui/ ./
RUN pnpm build

# ==============================================================================
# Stage 2: 从官方 Selkies 底包仅提取极简 WebSockets 推流运行时、libva 2.22 与前端底壳
# ==============================================================================
FROM lscr.io/linuxserver/baseimage-selkies:ubuntunoble AS selkies-src

RUN set -eux; \
    mkdir -p /opt/export/lsiopy /opt/export/web /opt/export/libva; \
    cp -a /lsiopy/. /opt/export/lsiopy/; \
    SP="/opt/export/lsiopy/lib/python3.12/site-packages"; \
    rm -rf \
      "$SP"/nvidia* \
      "$SP"/av "$SP"/av.libs "$SP"/av-*.dist-info \
      "$SP"/pip "$SP"/pip-*.dist-info \
      "$SP"/setuptools "$SP"/setuptools-*.dist-info "$SP"/pkg_resources "$SP"/_distutils_hack "$SP"/distutils-precedence.pth \
      "$SP"/cryptography "$SP"/cryptography-*.dist-info \
      "$SP"/OpenSSL "$SP"/pyOpenSSL-*.dist-info \
      "$SP"/pylibsrtp "$SP"/pylibsrtp-*.dist-info \
      "$SP"/aioice "$SP"/aioice-*.dist-info \
      "$SP"/dns "$SP"/dnspython-*.dist-info \
      "$SP"/ifaddr "$SP"/ifaddr-*.dist-info \
      "$SP"/pyee "$SP"/pyee-*.dist-info \
      "$SP"/google_crc32c "$SP"/google_crc32c-*.dist-info \
      "$SP"/prometheus_client "$SP"/prometheus_client-*.dist-info \
      "$SP"/launchpadlib* "$SP"/lazr* "$SP"/wadllib* "$SP"/httplib2* \
      "$SP"/oauthlib* "$SP"/blinker* "$SP"/jwt* "$SP"/PyJWT* \
      "$SP"/pyparsing* "$SP"/apt* "$SP"/python_apt* \
      "$SP"/selkies/webrtc \
      "$SP"/selkies/webrtc_mode.py \
      "$SP"/selkies/webrtc_signaling.py \
      "$SP"/selkies/webrtc_utils.py \
      "$SP"/selkies/rtc.py \
      "$SP"/selkies/signaling_server.py; \
    cp -a /usr/lib/python3/dist-packages/distro "$SP"/; \
    cp -a /usr/lib/python3/dist-packages/six.py "$SP"/; \
    sed -i 's/from distutils import spawn/import shutil as spawn/g; s/spawn\.find_executable/spawn.which/g' "$SP"/GPUtil/GPUtil.py; \
    find /opt/export/lsiopy -type d -name '__pycache__' -exec rm -rf {} +; \
    MULTIARCH="$(dpkg-architecture -qDEB_HOST_MULTIARCH 2>/dev/null || echo x86_64-linux-gnu)"; \
    mkdir -p "/opt/export/libva/${MULTIARCH}"; \
    cp -a "/usr/lib/${MULTIARCH}"/libva*.so* "/opt/export/libva/${MULTIARCH}/"; \
    cp -a /usr/share/selkies/selkies-dashboard/. /opt/export/web/; \
    cp -f /usr/share/selkies/www/icon.png /opt/export/web/icon.png || true

# CI 可以使用同名构建上下文传入已探测版本的安装包，普通构建使用空上下文。
FROM scratch AS wechat-package

# ==============================================================================
# Stage 3: 基于极简 ubuntu:24.04 (30 MB) 组装最终运行镜像
# ==============================================================================
FROM ubuntu:24.04

ARG TARGETARCH
ARG WECHAT_DOWNLOAD_PAGE="https://linux.weixin.qq.com/"
ARG APT_MIRROR="mirrors.tuna.tsinghua.edu.cn"

LABEL org.opencontainers.image.title="WeChatDesk" \
      org.opencontainers.image.description="Lightweight containerized Linux WeChat with modern Selkies streaming, native desktop UX, and shadcn/ui control center."

ENV HOME="/config" \
    DISPLAY=":1" \
    TITLE="微信" \
    LANG="zh_CN.UTF-8" \
    LC_ALL="zh_CN.UTF-8" \
    TZ="Asia/Shanghai" \
    MAX_RES="2560x1440" \
    PULSE_RUNTIME_PATH="/defaults" \
    BROWSER="/usr/bin/xdg-open" \
    SELKIES_UI_SHOW_SIDEBAR="false" \
    SELKIES_SECOND_SCREEN="false" \
    SELKIES_ENABLE_SHARING="false" \
    SELKIES_GAMEPAD_ENABLED="false" \
    SELKIES_MICROPHONE_ENABLED="false|locked" \
    SELKIES_USE_BROWSER_CURSORS="true" \
    SELKIES_ENABLE_BINARY_CLIPBOARD="true" \
    SELKIES_H264_STREAMING_MODE="false|locked" \
    SELKIES_ENCODER="x264enc,jpeg" \
    SELKIES_FRAMERATE="15-60"

# 1. 可选国内 APT 镜像（CI 传 APT_MIRROR="" 使用官方源）与中文 Locale
RUN set -eux; \
    if [ -n "$APT_MIRROR" ] && [ -f /etc/apt/sources.list.d/ubuntu.sources ]; then \
      sed -i "s@http://archive.ubuntu.com/ubuntu@http://${APT_MIRROR}/ubuntu@g; s@http://security.ubuntu.com/ubuntu@http://${APT_MIRROR}/ubuntu@g; s@http://ports.ubuntu.com/ubuntu-ports@http://${APT_MIRROR}/ubuntu-ports@g" /etc/apt/sources.list.d/ubuntu.sources; \
    fi; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl tzdata locales; \
    sed -i 's/# zh_CN.UTF-8 UTF-8/zh_CN.UTF-8 UTF-8/' /etc/locale.gen; \
    locale-gen; \
    ln -snf /usr/share/zoneinfo/Asia/Shanghai /etc/localtime; \
    echo "Asia/Shanghai" > /etc/timezone; \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/*

# 2. 安装运行时依赖和 Ubuntu 提供的 Noto 字体
RUN set -eux; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      python3 procps openssl fontconfig fonts-noto-cjk fonts-noto-color-emoji \
      xvfb openbox picom dbus-daemon dbus-x11 \
      x11-xserver-utils x11-utils xcvt xclip xsel xdotool wmctrl \
      pulseaudio pulseaudio-utils \
      nginx-core libnginx-mod-http-fancyindex \
      libdrm2 libgbm1 libpixman-1-0 libva2 libva-drm2 libva-x11-2 libwayland-server0 \
      libgtk-3-0t64 libnss3 libnspr4 libcups2t64 \
      libxkbcommon0 libxkbcommon-x11-0 libx11-xcb1 libxcursor1 \
      libxcb-dri3-0 libxcb-icccm4 libxcb-image0 libxcb-keysyms1 \
      libxcb-randr0 libxcb-render-util0 libxcb-shape0 \
      libxcb-shm0 libxcb-sync1 libxcb-util1 libxcb-xfixes0 \
      libxcb-xkb1 libxcb-xinerama0 libxcb-glx0 \
      libxcomposite1 libxdamage1 libxrandr2 libxi6 libxtst6 libxss1 \
      libasound2t64 libpulse0 libatomic1 libegl1; \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/* /usr/share/man/*

# 3. 下载安装微信 Linux 最新版
COPY scripts/build.py /usr/local/bin/wechat-build
RUN --mount=type=bind,from=wechat-package,target=/wechat-package \
    set -eux; \
    chmod +x /usr/local/bin/wechat-build; \
    wechat_deb=/wechat-package/WeChatLinux.deb; \
    if [ ! -f "$wechat_deb" ]; then \
      wechat_deb=/tmp/WeChatLinux.deb; \
      WECHAT_DEB_URL="$(python3 /usr/local/bin/wechat-build resolve-wechat "${TARGETARCH:-}" "$WECHAT_DOWNLOAD_PAGE")"; \
      curl --fail --location --retry 5 --retry-delay 10 --retry-all-errors --connect-timeout 30 \
        --output "$wechat_deb" "$WECHAT_DEB_URL"; \
    fi; \
    dpkg -i "$wechat_deb"; \
    rm -f /tmp/WeChatLinux.deb

# 4. 拷贝精简 Selkies 运行时、libva 2.22、前端底壳及编译好的 shadcn/ui 产物
COPY --from=selkies-src /opt/export/lsiopy /lsiopy
COPY --from=selkies-src /opt/export/libva/ /usr/lib/
COPY --from=selkies-src /opt/export/web /usr/share/selkies/web
COPY --from=ui-builder /app/dist/wechat-ui.js /usr/share/selkies/web/wechat-ui.js
COPY --from=ui-builder /app/dist/wechat-ui.css /usr/share/selkies/web/wechat-ui.css
COPY --from=ui-builder /app/dist/login/ /usr/share/wechat-login/

# 5. 安装统一 Python 后台守护与启动器，及独立静态配置（含字体配置与预热缓存）
COPY scripts/daemon.py /usr/local/bin/wechat-daemon
COPY scripts/auth.py /usr/local/bin/wechat-auth
COPY scripts/session.py /lsiopy/lib/python3.12/site-packages/wechat_session.py
COPY scripts/entrypoint.py /usr/local/bin/entrypoint
COPY config/picom.conf /etc/xdg/picom.conf
COPY config/nginx.conf /etc/nginx/nginx.conf
COPY config/wallpaper.jpg /etc/xdg/wechat-wallpaper.jpg
COPY config/fonts-local.conf /etc/fonts/conf.d/99-wechat-fonts.conf

RUN set -eux; \
    chmod 0644 /etc/fonts/conf.d/99-wechat-fonts.conf; \
    fc-cache -fv; \
    test "$(fc-match -f '%{family}' 'sans-serif:lang=zh-cn')" = 'Noto Sans CJK SC'; \
    test "$(fc-match -f '%{family}' emoji)" = 'Noto Color Emoji'; \
    curl --fail --location --connect-timeout 15 \
      --output /usr/share/selkies/web/favicon.ico "https://res.wx.qq.com/a/wx_fed/assets/res/NTI4MWU5.ico" || true; \
    chmod +x /usr/local/bin/wechat-daemon /usr/local/bin/wechat-auth /usr/local/bin/entrypoint; \
    /lsiopy/bin/python3 /usr/local/bin/wechat-build patch; \
    rm -f /usr/local/bin/wechat-build; \
    ldconfig; \
    /lsiopy/bin/python3 -c "import selkies.selkies, selkies.input_handler, selkies.settings, pixelflux, pcmflux, PIL; assert pixelflux._legacy_lib is not None, 'pixelflux native lib failed'; print('Selkies & pixelflux native OK')"; \
    MISSING="$(ldd /opt/wechat/wechat /opt/wechat/RadiumWMPF/runtime/WeChatAppEx.real /opt/wechat/wxocr.real /opt/wechat/wxplayer 2>/dev/null | grep 'not found' || true)"; \
    if [ -n "$MISSING" ]; then echo "MISSING LIBS: $MISSING"; exit 1; fi

RUN --mount=type=tmpfs,target=/etc/nginx/ssl \
    openssl req -x509 -nodes -newkey rsa:2048 -days 1 \
      -keyout /etc/nginx/ssl/cert.key \
      -out /etc/nginx/ssl/cert.pem \
      -subj "/CN=nginx-config-test" >/dev/null 2>&1 \
    && nginx -t

EXPOSE 3000 3001
ENTRYPOINT ["/usr/local/bin/entrypoint"]
