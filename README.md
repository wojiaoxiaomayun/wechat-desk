# WeChatDesk

> 浏览器里的类原生桌面微信工作台 —— 基于极简 Ubuntu 24.04 + Selkies 现代串流 + shadcn/ui 控制中心，全程**零 Hook / 零修改微信二进制**。

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
[![Base](https://img.shields.io/badge/Base-Ubuntu_24.04-E95420.svg)](./Dockerfile)
[![Streaming](https://img.shields.io/badge/Stream-Selkies_H.264%2FJPEG-10B981.svg)](./Dockerfile)
[![UI](https://img.shields.io/badge/UI-React_%2B_shadcn%2Fui-18181B.svg)](./ui)

---

## 为什么做 WeChatDesk？

传统的 Docker 微信方案多基于老旧 VNC / noVNC，普遍存在画面卡顿、音频缺失、中文输入法候选框跑偏、中文字体发虚、Emoji 变方块、文件收发割裂、内存占用高、侧边栏简陋等问题。

**WeChatDesk** 在不破坏、不注入、不 Hook 微信任何二进制文件的前提下，从底层串流、X11 桌面桥接、字体与光标到前端控制界面做了全栈重构，让你在浏览器里获得接近本机客户端的微信体验。

| 对比项 | 传统 VNC 方案 | WeChatDesk |
|---|---|---|
| 画面与音频 | VNC 帧缓冲，常无声音或延迟高 | 精简 Selkies（WebSockets + H.264 / JPEG 双模式 + WASM Opus 音频） |
| 鼠标手感 | Linux 黑白光标或双光标卡顿 | 100% 映射为**本机原生系统光标**（0ms 硬件延迟） |
| 中文输入法 | 候选框固定在左上角 | 动态锚定点击位置，**本机中文输入法光标跟随** |
| 字体与 Emoji | 取决于镜像内置字体 | Noto Sans CJK SC + Noto Color Emoji，支持自定义字体 |
| 文件收发 | 只能手动去容器目录找文件 | 拦截「选择文件 / 另存为」**直接弹出本机窗口**，支持拖拽、`Ctrl+V`、导出弹窗 |
| 内存占用 | 完整桌面 + 全模块常驻 > 1.3 GiB | 三阶段极简底包 + 纯聊天模式热开关，可省约 **680 MiB** |
| 安全性 | 部分方案依赖 Hook / 补丁 | **严格零 Hook、零注入、零修改微信本体** |

---

## 核心特性

### 1. 现代低延迟串流引擎
- **精简 Selkies 推流**：基于 `ubuntu:24.04` 多阶段裁剪构建，移除无用的 WebRTC/NVIDIA/编译工具链，仅保留高性能 WebSockets 推流、硬件兼容 `libva` 与 WASM Opus 音频。
- **双编码 & 画质预设**：支持 **H.264 流畅模式**与 **JPEG 文字锐利模式**自由切换；提供 `30 / 60 FPS` 刷新率、`标准 / 高清 / 超清` 画质档位、以及 `4:4:4` 文字增强开关。
- **H.264 防卡死保护**：修复 Selkies 重连/配置同步导致的视频解码器关键帧死锁问题，播放微信内视频画面与声音稳定同步。

### 2. 类原生桌面级交互体验
- **100% 本机原生鼠标光标**：后台自动索引 Linux `Adwaita` 全部 34 种标准桌面光标（760 条像素哈希，覆盖多尺寸与加载动画帧），实时映射为 W3C 标准 CSS 光标（箭头、输入竖线、按钮小手、分栏拖拽等），在浏览器中直接呈现你本机 Windows/macOS 原生高清光标；微信自定义特殊光标自动回退位图不丢失。
- **本机中文输入法精准跟随**：自动追踪点击坐标并动态调整 `#overlayInput` 锚点，彻底解决本机中文输入法候选框跑去页面顶部的问题。
- **中文字体与 Emoji**：构建时从 Ubuntu 软件源安装 Noto Sans CJK SC 和 Noto Color Emoji，并通过 Fontconfig 设置默认字体。可挂载自备字体。
- **智能窗口守护 & 暗夜流光壁纸**：
  - 登录小窗自动居中，浏览器分辨率变化或重启容器也不会漂出屏幕；
  - 微信主窗口启动自动全屏并防止误最小化，同时完全不干扰小程序、视频号、朋友圈等独立窗口正常弹出；
  - Picom 轻量合成器仅对非最大化浮窗施加柔和阴影，保留微信原生圆角；
  - 内置暗夜祖母绿流光玻璃静态 X11 壁纸（零 CPU 占用，支持自定义替换）。

### 3. 跨端文件、剪贴板与链接无感透传
- **发送文件接管**：在微信点击「发送文件 / 选择图片」时，X11 守护进程毫秒级无感拦截容器 Qt 文件框（Picom 首帧隐身无闪烁），直接唤起你本机系统的文件选择框，选定后自动上传并粘贴到微信输入框。
- **另存为接管**：在微信对图片、视频或聊天文件点击「另存为...」时，后台等待微信写完暂存文件后才开放下载（兼容微信自动解密的 `.dat` 图片）。支持 File System Access API 的浏览器会尝试打开本机保存对话框，若浏览器要求再次点击，可从提示中选择保存位置并流式写入磁盘。通过保存对话框写入成功或取消后会清理暂存。
- **拖拽 & `Ctrl+V` 直传**：支持直接将本机文件拖进浏览器窗口发送，以及 `Ctrl+V` 直接粘贴本机截图、文件或纯文本。
- **复制文件导出弹窗**：在微信内复制视频或大文件时，自动弹出 shadcn/ui 导出窗口展示文件名、类型、大小与修改时间，支持一键下载，关闭后自动清空容器与本机剪贴板避免刷新重复触发；页面刚加载/重连时自带冷静期，杜绝剪贴板误弹窗。
- **外部链接透传本机浏览器**：通过注册系统级 `xdg-open` / `x-www-browser` 处理器，点击公众号文章或聊天网址时自动透传到你本机浏览器新标签页打开（被拦截时提供一键打开/复制提示）。

### 4. 现代 shadcn/ui 控制中心 & 实时遥测
- **自适应极简悬浮球**：自动探测微信顶栏明暗主题切换深浅外观，支持拖拽并持久化停靠位置。
- **双 Tab 控制面板**（「常用」/「画面」）：统一持久化本地设置（声音、状态条、编码、帧率、画质、文字增强、本机鼠标）。
- **实时性能遥测**：
  - 顶部状态条：贴合微信空白标题栏的无背景自适应 HUD，支持明暗反色；
  - 面板底部 3×2 卡片：实时展示延迟、真实渲染帧率、码率、CPU 占用、容器精确 cgroup 工作集内存（与 `docker stats` 一致）及当前编码/分辨率。

### 5. 一键内存优化 & 设备 ID 克隆
- **纯聊天省内存模式（热开关）**：支持通过环境变量或控制面板实时切换：
  - **关闭小程序模块**（`WeChatAppEx`）：约省 **560 MiB** 内存；
  - **关闭文字识别**（`wxocr`）：约省 **120 MiB** 内存；
  - 同时提供**启动微信 / 关闭微信 / 重连画面**快捷按钮，随时彻底释放微信内存。
- **克隆本机设备 ID**：基于纯 Python + OpenSSL `AES-128-CFB` 读写微信 4.x MMKV 加密配置，在控制面板上传本机 `***\xwechat_files\all_users\config` 目录下的 `global_config` 与 `global_config.crc` 即可实时预览设备 ID，一键克隆时自动安全退出微信 → 时间戳备份原配置 → 仅替换 `key_wechat_device_id` → 写入前回读校验与异常自动回滚 → 自动重启微信。

---

## 快速开始

### 方式一：Docker Compose（推荐）

```bash
git clone https://github.com/meesii/wechat-desk.git
cd wechat-desk
```

在项目根目录创建 `.env`，设置登录账号，并填写至少 12 个字符的独立密码。用单引号包住含 `$` 等特殊字符的密码。

```dotenv
WECHAT_USERNAME=desk
WECHAT_PASSWORD=
```

填写后运行 `docker compose up -d --build`，在宿主机浏览器打开 `https://127.0.0.1:3001` 并登录。默认使用实例自签名证书，HTTP `3000` 只跳转至 HTTPS。Compose 默认将两个端口都映射到宿主机的回环地址。

如果 HTTPS 宿主机端口冲突，可把 [docker-compose.yml](./docker-compose.yml) 的 `127.0.0.1:3001:3001` 改为 `127.0.0.1:13001:3001`，然后直接访问新的 HTTPS 地址。

### 方式二：手动构建镜像

```bash
# 默认使用国内加速源（npmmirror + 清华 APT）
docker build -t wechat-desk:latest .

# 海外服务器 / GitHub Actions 构建（使用官方源）
docker build --build-arg APT_MIRROR="" --build-arg NPM_REGISTRY="" -t wechat-desk:latest .
```

用 `docker run` 部署时也需通过 `--env-file` 或 `-e` 传入账号和密码，并将容器的 HTTPS 端口 `3001` 映射到所需的宿主机地址。

---

## 配置说明

### 环境变量

| 环境变量 | 说明 | 默认值 |
|---|---|---|
| `WECHAT_USERNAME` | 网页登录账号，1–64 个字符 | 必填 |
| `WECHAT_PASSWORD` | 网页登录密码，至少 12 个字符 | 与 `WECHAT_PASSWORD_FILE` 二选一 |
| `WECHAT_PASSWORD_FILE` | 容器内只读挂载的 UTF-8 密码文件路径，例如 `/run/secrets/wechat_password` | 与 `WECHAT_PASSWORD` 二选一 |
| `TZ` | 容器时区 | `Asia/Shanghai` |
| `LC_ALL` / `LANG` | 容器中文区域设置 | `zh_CN.UTF-8` |
| `TITLE` | 浏览器标签页标题 | `微信` |
| `MAX_RES` | 虚拟桌面最大分辨率 | `2560x1440` |
| `WECHAT_LITE_MODE` | 纯聊天省内存总开关（`true` 同时禁用小程序与 OCR，约省 680 MiB） | `true`（Compose） |
| `WECHAT_DISABLE_APPEX` | 单独控制是否禁用小程序/视频号模块（优先级高于 `WECHAT_LITE_MODE`） | 未设置 |
| `WECHAT_DISABLE_OCR` | 单独控制是否禁用图片文字识别模块（优先级高于 `WECHAT_LITE_MODE`） | 未设置 |
| `SELKIES_FRAMERATE` | 允许的帧率范围 | `15-60` |
| `SELKIES_ENCODER` | 可用视频编码器列表 | `x264enc,jpeg` |
| `SELKIES_USE_BROWSER_CURSORS` | 默认启用本机原生系统鼠标光标 | `true` |
| `SELKIES_ENABLE_BINARY_CLIPBOARD` | 启用图片等二进制剪贴板同步 | `true` |

### 数据卷挂载

| 容器路径 | 说明 |
|---|---|
| `/config/.xwechat` | 微信登录状态与基础配置（持久化必备） |
| `/config/xwechat_files` | 聊天记录、缓存与 `all_users/config`（持久化必备） |
| `/config/Downloads` | 上传到微信的临时文件与下载目录 |
| `/config/wallpaper.{png,jpg,jpeg,webp}` | （可选）挂载自定义登录桌面背景图，自动覆盖内置壁纸 |
| `/usr/local/share/fonts/custom` | （可选）挂载额外自定义字体，容器启动时自动刷新 `fc-cache` |

---

## 目录结构

```text
wechat-desk/
├── Dockerfile                 # 三阶段构建：shadcn/ui 前端 + 裁剪 Selkies + Ubuntu 24.04 运行时
├── docker-compose.yml         # 一键部署编排（默认仅挂载 data/ 下 3 个持久化目录）
├── config/
│   ├── fonts-local.conf       # Fontconfig 默认中文字体与 Emoji 回退规则
│   ├── nginx.conf             # HTTP :3000 / HTTPS :3001 反代（WebSocket / SSE / 流式下载）
│   ├── picom.conf             # 轻量 xrender 合成器（浮窗柔和阴影 + Qt 文件框首帧隐身）
│   └── wallpaper.jpg          # 内置暗夜流光玻璃静态壁纸
├── scripts/
│   ├── build.py               # 构建期脚本（解析微信最新 deb、补丁 Selkies、配置光标/MIME）
│   ├── entrypoint.py          # 容器 PID-1 纯 Python 轻量服务守护进程
│   └── daemon.py              # 后台桥接守护（SSE/文件收发/另存为接管/窗口守护/设备 ID 克隆）
├── ui/                        # React 19 + Vite + Tailwind v4 + 官方 shadcn/ui 控制中心源码
└── .github/workflows/
    └── docker-image.yml       # GitHub Actions 自动检测微信新版本并构建推送镜像
```

---

## 安全与注意事项

1. **访问控制**。容器配置有效账号和密码后才启动桌面。网页、串流、文件和接口共用登录会话，会话最长 12 小时。修改账号或密码后重新创建容器，原有会话会失效。远程访问经可信 HTTPS 反向代理转发到 `https://127.0.0.1:3001`，保留浏览器访问的 `Host` 并支持 WebSocket 和 SSE。登录请求按直接连接来源限流，反向代理共用一个来源地址时应在可信代理侧按客户端限流。Docker Engine 低于 28.0.0 时，同一二层网络的设备仍可能访问映射到回环地址的端口。需要回环隔离时请升级 Docker Engine 或使用宿主机防火墙。[Docker 端口发布文档](https://docs.docker.com/engine/network/port-publishing/#publishing-ports)
2. **零 Hook 原则**：本项目所有能力均通过标准 X11、Fontconfig、Openbox、Picom、环境变量与包装脚本实现，**绝不修改或注入任何微信二进制文件**，最大限度降低账号风险；但使用第三方容器化部署仍请自行遵守微信软件许可协议。
3. **自定义字体**。需要其他字体时，可按相应许可将字体挂载到 `/usr/local/share/fonts/custom`，并按需调整 `config/fonts-local.conf`。
4. **本地数据隔离**：`.gitignore` 已默认忽略 `data/`，请勿手动强制提交个人登录态和聊天记录。

---

## 致谢与许可

- 串流底包基于 [LinuxServer Selkies](https://github.com/linuxserver/docker-baseimage-selkies) 裁剪构建
- 控制界面基于 [React](https://react.dev/)、[Tailwind CSS](https://tailwindcss.com/) 与 [shadcn/ui](https://ui.shadcn.com/)
- WeChatDesk 基于 `RICwang/docker-wechat` 重写，沿用的上游内容保留原有许可和署名。[上游仓库](https://github.com/RICwang/docker-wechat)
- 本项目采用 [Apache License 2.0](./LICENSE) 开源许可协议。
