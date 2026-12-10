import { toast } from "sonner";

const API_URL = () => new URL("api/paste", window.location.href).toString();
const DOWNLOAD_API_URL = () => new URL("api/paste/download", window.location.href).toString();
const META_API_URL = () => new URL("api/paste/meta", window.location.href).toString();
const MODULES_API_URL = () => new URL("api/paste/modules", window.location.href).toString();
const STATS_API_URL = () => new URL("api/paste/stats", window.location.href).toString();
const EVENTS_API_URL = () => new URL("api/paste/events", window.location.href).toString();
const DEVICE_ID_API_URL = () => new URL("api/paste/device-id", window.location.href).toString();
const DEVICE_ID_INSPECT_URL = () => new URL("api/paste/device-id/inspect", window.location.href).toString();
const DEVICE_ID_CLONE_URL = () => new URL("api/paste/device-id/clone", window.location.href).toString();

export interface ExportFileItem {
  uri: string;
  name: string;
  size: number;
  mtime: number;
  ext: string;
  category: string;
}

export interface ModulesState {
  appex_enabled: boolean;
  ocr_enabled: boolean;
  appex_running?: boolean;
  ocr_running?: boolean;
  wechat_running?: boolean;
  wechat_stopped?: boolean;
  restarted?: boolean;
}

export interface DeviceIdInfo {
  exists: boolean;
  device_id: string | null;
  parse_error?: string;
  config_path: string;
  wechat_running: boolean;
  backup_count: number;
}

export interface DeviceIdInspectResult {
  device_id: string;
  current_device_id: string | null;
  same_as_current: boolean;
  crc_valid: boolean;
  format_valid: boolean;
  record_count: number;
  target_exists: boolean;
}

export interface DeviceIdCloneResult {
  previous_device_id: string | null;
  device_id: string;
  backup_dir: string;
  backup_count: number;
  wechat_running: boolean;
}

export async function postBridgeJson(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(API_URL(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchContainerMemMb(): Promise<number | null> {
  try {
    const res = await fetch(STATS_API_URL());
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.ok && typeof data.mem_mb === "number") {
      return data.mem_mb;
    }
  } catch {
    // ignore transient network errors
  }
  return null;
}

export function formatMemMb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "--";
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)}G`;
  return `${Math.round(mb)}M`;
}

export async function fetchModulesState(): Promise<ModulesState | null> {
  try {
    const res = await fetch(MODULES_API_URL());
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.ok) {
      return {
        appex_enabled: Boolean(data.appex_enabled),
        ocr_enabled: Boolean(data.ocr_enabled),
        appex_running: Boolean(data.appex_running),
        ocr_running: Boolean(data.ocr_running),
        wechat_running: Boolean(data.wechat_running),
        wechat_stopped: Boolean(data.wechat_stopped),
      };
    }
  } catch {
    // ignore transient network errors
  }
  return null;
}

export async function setModulesState(
  appexEnabled: boolean,
  ocrEnabled: boolean
): Promise<ModulesState | null> {
  const data = await postBridgeJson({
    action: "set_modules",
    appex_enabled: appexEnabled,
    ocr_enabled: ocrEnabled,
  });
  if (data && data.ok) {
    return {
      appex_enabled: Boolean(data.appex_enabled),
      ocr_enabled: Boolean(data.ocr_enabled),
      wechat_running: Boolean(data.wechat_running),
      wechat_stopped: Boolean(data.wechat_stopped),
      restarted: Boolean(data.restarted),
    };
  }
  return null;
}

export async function startWeChatApp(): Promise<ModulesState | null> {
  const data = await postBridgeJson({ action: "start_wechat" });
  if (data && data.ok) {
    return {
      appex_enabled: Boolean(data.appex_enabled),
      ocr_enabled: Boolean(data.ocr_enabled),
      wechat_running: Boolean(data.wechat_running),
      wechat_stopped: Boolean(data.wechat_stopped),
    };
  }
  return null;
}

export async function stopWeChatApp(): Promise<ModulesState | null> {
  const data = await postBridgeJson({ action: "stop_wechat" });
  if (data && data.ok) {
    return {
      appex_enabled: Boolean(data.appex_enabled),
      ocr_enabled: Boolean(data.ocr_enabled),
      wechat_running: Boolean(data.wechat_running),
      wechat_stopped: Boolean(data.wechat_stopped),
    };
  }
  return null;
}

export async function fetchDeviceIdInfo(): Promise<DeviceIdInfo | null> {
  try {
    const res = await fetch(DEVICE_ID_API_URL());
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.ok) {
      return {
        exists: Boolean(data.exists),
        device_id: typeof data.device_id === "string" ? data.device_id : null,
        parse_error: typeof data.parse_error === "string" ? data.parse_error : "",
        config_path: typeof data.config_path === "string" ? data.config_path : "",
        wechat_running: Boolean(data.wechat_running),
        backup_count: Number(data.backup_count || 0),
      };
    }
  } catch {
    // ignore transient errors
  }
  return null;
}

export async function inspectDeviceIdFiles(
  configFile: File,
  crcFile: File
): Promise<DeviceIdInspectResult> {
  const form = new FormData();
  form.append("config", configFile, configFile.name || "global_config");
  form.append("crc", crcFile, crcFile.name || "global_config.crc");
  const res = await fetch(DEVICE_ID_INSPECT_URL(), { method: "POST", body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(typeof data.error === "string" ? data.error : `解析失败 (${res.status})`);
  }
  return data as DeviceIdInspectResult;
}

export async function cloneDeviceIdFiles(
  configFile: File,
  crcFile: File
): Promise<DeviceIdCloneResult> {
  const form = new FormData();
  form.append("config", configFile, configFile.name || "global_config");
  form.append("crc", crcFile, crcFile.name || "global_config.crc");
  const res = await fetch(DEVICE_ID_CLONE_URL(), { method: "POST", body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(typeof data.error === "string" ? data.error : `克隆失败 (${res.status})`);
  }
  return data as DeviceIdCloneResult;
}

export async function fetchExportFilesMeta(uris: string[]): Promise<ExportFileItem[]> {
  try {
    const params = uris.map((u) => `uri=${encodeURIComponent(u)}`).join("&");
    const res = await fetch(`${META_API_URL()}?${params}`);
    if (res.ok) {
      const data = await res.json();
      if (data && Array.isArray(data.files) && data.files.length > 0) {
        return data.files as ExportFileItem[];
      }
    }
  } catch {
    // fallback below
  }
  return uris.map((u) => {
    let fname = "file";
    try {
      fname = decodeURIComponent(u.replace(/^file:\/\//, "")).split("/").pop() || "file";
    } catch {
      // ignore
    }
    const ext = (fname.includes(".") ? fname.split(".").pop() || "FILE" : "FILE").toUpperCase();
    return { uri: u, name: fname, size: -1, mtime: 0, ext, category: "file" };
  });
}

export function buildDownloadUrl(uri: string): string {
  return `${DOWNLOAD_API_URL()}?uri=${encodeURIComponent(uri)}`;
}

interface FileSystemWritableStreamLike extends WritableStream {
  write(data: Blob | BufferSource | string): Promise<void>;
  close(): Promise<void>;
}

interface FileSystemFileHandleLike {
  name: string;
  createWritable(): Promise<FileSystemWritableStreamLike>;
}

interface SaveFilePickerOptionsLike {
  suggestedName?: string;
  excludeAcceptAllOption?: boolean;
  types?: Array<{
    description?: string;
    accept: Record<string, string[]>;
  }>;
}

type ShowSaveFilePickerFn = (
  options?: SaveFilePickerOptionsLike
) => Promise<FileSystemFileHandleLike>;

const SAVE_MIME_MAP: Record<string, { description: string; mime: string }> = {
  ".mp4": { description: "视频文件", mime: "video/mp4" },
  ".mov": { description: "视频文件", mime: "video/quicktime" },
  ".mkv": { description: "视频文件", mime: "video/x-matroska" },
  ".webm": { description: "视频文件", mime: "video/webm" },
  ".avi": { description: "视频文件", mime: "video/x-msvideo" },
  ".jpg": { description: "图片文件", mime: "image/jpeg" },
  ".jpeg": { description: "图片文件", mime: "image/jpeg" },
  ".png": { description: "图片文件", mime: "image/png" },
  ".gif": { description: "图片文件", mime: "image/gif" },
  ".webp": { description: "图片文件", mime: "image/webp" },
  ".bmp": { description: "图片文件", mime: "image/bmp" },
  ".mp3": { description: "音频文件", mime: "audio/mpeg" },
  ".wav": { description: "音频文件", mime: "audio/wav" },
  ".m4a": { description: "音频文件", mime: "audio/mp4" },
  ".pdf": { description: "PDF 文档", mime: "application/pdf" },
  ".doc": { description: "Word 文档", mime: "application/msword" },
  ".docx": {
    description: "Word 文档",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  ".xls": { description: "Excel 表格", mime: "application/vnd.ms-excel" },
  ".xlsx": {
    description: "Excel 表格",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
  ".ppt": { description: "PPT 演示文稿", mime: "application/vnd.ms-powerpoint" },
  ".pptx": {
    description: "PPT 演示文稿",
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  },
  ".zip": { description: "压缩包", mime: "application/zip" },
  ".rar": { description: "压缩包", mime: "application/vnd.rar" },
  ".7z": { description: "压缩包", mime: "application/x-7z-compressed" },
  ".txt": { description: "文本文件", mime: "text/plain" },
  ".csv": { description: "CSV 表格", mime: "text/csv" },
  ".md": { description: "Markdown 文档", mime: "text/markdown" },
  ".json": { description: "JSON 文件", mime: "application/json" },
};

function buildSavePickerOptions(filename: string): SaveFilePickerOptionsLike {
  const opts: SaveFilePickerOptionsLike = {
    suggestedName: filename || "wechat_file",
    excludeAcceptAllOption: false,
  };
  const dot = filename.lastIndexOf(".");
  if (dot > 0 && dot < filename.length - 1) {
    const ext = filename.slice(dot).toLowerCase();
    const mapped = SAVE_MIME_MAP[ext];
    if (mapped) {
      opts.types = [{ description: mapped.description, accept: { [mapped.mime]: [ext] } }];
    }
  }
  return opts;
}

function triggerDirectDownload(uri: string, filename: string) {
  const a = document.createElement("a");
  a.href = buildDownloadUrl(uri);
  a.download = filename || "";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function cleanupSaveToken(token: string) {
  if (!token) return;
  postBridgeJson({ action: "cleanup_save", token }).catch(() => {});
}

let lastServerClipText = "";

export async function clearRemoteAndLocalClipboard(): Promise<void> {
  lastServerClipText = "";
  try {
    await postBridgeJson({ action: "clear_clipboard" });
  } catch {
    // ignore
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText("");
    } catch {
      // ignore
    }
  }
}

export async function uploadAndPasteFiles(
  files: File[],
  forceKind?: "image" | "file"
): Promise<void> {
  if (!files || !files.length) return;
  const isScreenshotImage =
    forceKind === "image" ||
    (forceKind !== "file" &&
      files.length === 1 &&
      Boolean(files[0].type && files[0].type.startsWith("image/")) &&
      (!files[0].name || files[0].name === "image.png" || files[0].name === "blob"));

  const kind = isScreenshotImage ? "image" : "file";
  const toastId = toast.loading(
    kind === "image"
      ? "正在粘贴图片到微信..."
      : `正在上传并粘贴 ${files.length === 1 ? files[0].name : `${files.length} 个文件`}...`
  );

  try {
    const form = new FormData();
    form.append("kind", kind);
    for (const f of files) {
      form.append("file", f, f.name || (kind === "image" ? "image.png" : "file.bin"));
    }

    const res = await fetch(API_URL(), { method: "POST", body: form });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`上传失败 (${res.status}) ${errText}`);
    }
    const data = await res.json();
    toast.success(
      kind === "image"
        ? "图片已粘贴到微信"
        : `已粘贴到微信：${((data.files as string[]) || []).join(", ")}`,
      { id: toastId, duration: 2400 }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    toast.error(`粘贴失败：${msg}`, { id: toastId, duration: 3500 });
    throw err;
  }
}

function fallbackCopyText(text: string): boolean {
  const prev = document.activeElement as HTMLElement | null;
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0;";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  if (prev && typeof prev.focus === "function") prev.focus();
  return ok;
}

function isOverlayTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof Element)) return target === document || target === window;
  if (target.closest("#wx-shadcn-root, #wx-shadcn-portal, [data-sonner-toaster]")) return false;
  if (target.id === "overlayInput" || target.id === "videoCanvas" || target.id === "stream") {
    return true;
  }
  return target === document.body || target === document.documentElement;
}

export interface BridgeCallbacks {
  onExportFiles: (uris: string[]) => void;
}

/**
 * Installs all non-visual WeChat desktop bridges:
 * 1. Windows/macOS native IME candidate box caret anchoring on #overlayInput
 * 2. Ctrl+V image/file/text paste + Drag-and-drop onto canvas
 * 3. Linux -> Windows clipboard sync + WeChat file export modal trigger
 * 4. SSE /api/paste/events: host browser URL opener + native Windows file picker
 */
export function installWeChatBridges(callbacks: BridgeCallbacks): () => void {
  // ---- 1. Native IME Caret Anchoring ----
  let lastClickX: number | null = null;
  let lastClickY: number | null = null;

  const applyCaretPosition = (el: HTMLElement | null, clientX: number | null, clientY: number | null) => {
    if (!el || clientX == null || clientY == null) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const relX = Math.max(0, Math.min(Math.round(rect.width - 28), Math.round(clientX - rect.left)));
    const relY = Math.max(0, Math.min(Math.round(rect.height - 28), Math.round(clientY - rect.top)));
    const padBottom = Math.max(0, Math.round(rect.height - relY - 24));

    el.style.setProperty("box-sizing", "border-box", "important");
    el.style.setProperty("font-size", "16px", "important");
    el.style.setProperty("line-height", "22px", "important");
    el.style.setProperty("padding-left", `${relX}px`, "important");
    el.style.setProperty("padding-top", `${relY}px`, "important");
    el.style.setProperty("padding-bottom", `${padBottom}px`, "important");
    el.style.setProperty("padding-right", "0px", "important");
  };

  const bindOverlay = (el: HTMLInputElement | HTMLTextAreaElement) => {
    if ((el as unknown as { _wxImeBound?: boolean })._wxImeBound) return;
    (el as unknown as { _wxImeBound?: boolean })._wxImeBound = true;
    const updateFromEvent = (e: Event) => {
      const me = e as MouseEvent;
      lastClickX = me.clientX;
      lastClickY = me.clientY;
      applyCaretPosition(el, lastClickX, lastClickY);
    };
    el.addEventListener("pointerdown", updateFromEvent, true);
    el.addEventListener("mousedown", updateFromEvent, true);
    el.addEventListener("compositionend", () => {
      setTimeout(() => {
        if (el.value) el.value = "";
        if (lastClickX != null && lastClickY != null) {
          applyCaretPosition(el, lastClickX, lastClickY);
        }
      }, 30);
    });
  };

  const scanOverlay = () => {
    const el = document.getElementById("overlayInput") as HTMLInputElement | HTMLTextAreaElement | null;
    if (el) bindOverlay(el);
  };

  scanOverlay();
  const observer = new MutationObserver(scanOverlay);
  observer.observe(document.documentElement, { childList: true, subtree: true });

  const onResize = () => {
    const el = document.getElementById("overlayInput") as HTMLElement | null;
    if (el && lastClickX != null && lastClickY != null) {
      applyCaretPosition(el, lastClickX, lastClickY);
    }
  };
  window.addEventListener("resize", onResize);

  // ---- 2. Ctrl+V Paste & Drag-Drop ----
  let lastWindowFocusAt = Date.now();
  let lastInternalCopyAt = 0;
  let lastPastedFileSig = "";
  let suppressNextKeyupV = false;
  let pasteFallbackTimer: number | undefined;

  const onFocus = () => {
    lastWindowFocusAt = Date.now();
  };
  window.addEventListener("focus", onFocus);

  const onKeyDown = (e: KeyboardEvent) => {
    if (!isOverlayTarget(e.target)) return;
    const key = (e.key || "").toLowerCase();
    const isMod = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
    if (!isMod) return;
    if (key === "c" || key === "x") {
      lastInternalCopyAt = Date.now();
      return;
    }
    if (key === "v") {
      e.stopImmediatePropagation();
      suppressNextKeyupV = true;
      window.clearTimeout(pasteFallbackTimer);
      pasteFallbackTimer = window.setTimeout(() => {
        postBridgeJson({ action: "trigger_paste" }).catch(() => {});
      }, 140);
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (suppressNextKeyupV && (e.key || "").toLowerCase() === "v") {
      suppressNextKeyupV = false;
      e.stopImmediatePropagation();
    }
  };

  const onPaste = async (e: ClipboardEvent) => {
    if (!isOverlayTarget(e.target)) return;
    window.clearTimeout(pasteFallbackTimer);

    const cd = e.clipboardData;
    if (!cd) {
      postBridgeJson({ action: "trigger_paste" }).catch(() => {});
      return;
    }

    const files: File[] = [];
    if (cd.files && cd.files.length > 0) {
      for (const f of Array.from(cd.files)) files.push(f);
    } else if (cd.items && cd.items.length > 0) {
      for (const item of Array.from(cd.items)) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
    }

    const text = cd.getData("text/plain") || "";
    e.preventDefault();
    e.stopImmediatePropagation();

    try {
      const copiedInsideWeChat = lastInternalCopyAt > lastWindowFocusAt;
      const fileSig = files.map((f) => `${f.name}:${f.size}:${f.lastModified}`).join("|");
      const hasNewFile = files.length > 0 && (!copiedInsideWeChat || fileSig !== lastPastedFileSig);

      if (hasNewFile) {
        lastPastedFileSig = fileSig;
        await uploadAndPasteFiles(files);
      } else if (copiedInsideWeChat) {
        await postBridgeJson({ action: "trigger_paste" });
      } else if (text) {
        await postBridgeJson({ action: "text", text });
      } else {
        await postBridgeJson({ action: "trigger_paste" });
      }
    } catch {
      // error toast already displayed by uploadAndPasteFiles
    }
  };

  const onDragOver = (e: DragEvent) => {
    if (e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).includes("Files")) {
      e.preventDefault();
    }
  };

  const onDrop = async (e: DragEvent) => {
    if (!isOverlayTarget(e.target)) return;
    const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
    if (!files.length) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    try {
      await uploadAndPasteFiles(files, "file");
    } catch {
      // handled
    }
  };

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("paste", onPaste, true);
  window.addEventListener("dragover", onDragOver, true);
  window.addEventListener("drop", onDrop, true);

  // ---- 3. Linux -> Windows Clipboard Sync & File Export Modal ----
  // Startup & reconnect cooldown: ignore stale X11 clipboard echoes right after page load / WS handshake
  let clipboardReadyAt = Date.now() + 4000;
  const onMessage = async (e: MessageEvent) => {
    if (e.origin !== window.location.origin || !e.data || typeof e.data !== "object") {
      return;
    }
    if (e.data.type === "serverSettings") {
      clipboardReadyAt = Math.max(clipboardReadyAt, Date.now() + 2500);
      return;
    }
    if (e.data.type !== "clipboardContentUpdate") {
      return;
    }
    const txt = e.data.text;
    if (typeof txt !== "string" || !txt) return;
    if (Date.now() < clipboardReadyAt) {
      lastServerClipText = txt;
      return;
    }
    if ((txt.startsWith("Image (") && txt.includes("received from session")) || txt === "received an image from server") {
      toast.success("微信图片已同步到本机剪贴板", { duration: 2200 });
      return;
    }
    if (txt === lastServerClipText) return;
    lastServerClipText = txt;

    const lines = txt.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    // Ignore temporary uploaded files in /config/Downloads/ (never re-export or pollute Windows clipboard)
    if (lines.length > 0 && lines.every((l) => /^file:\/\/\/config\/Downloads\//.test(l))) {
      return;
    }
    const fileUris = lines.filter((l) => /^file:\/\/\/config\/xwechat_files\//.test(l));
    if (fileUris.length > 0 && fileUris.length === lines.length) {
      callbacks.onExportFiles(fileUris);
      return;
    }

    let copied = false;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(txt);
        copied = true;
      } catch {
        copied = fallbackCopyText(txt);
      }
    } else {
      copied = fallbackCopyText(txt);
    }
    if (copied) {
      toast.success("已同步到本机剪贴板", { duration: 2000 });
    }
  };
  window.addEventListener("message", onMessage);

  // ---- 4. SSE /api/paste/events: Host URL Opener + Native File Picker ----
  let hostFileInput: HTMLInputElement | null = null;
  const ensureHostFileInput = () => {
    if (hostFileInput) return hostFileInput;
    hostFileInput = document.createElement("input");
    hostFileInput.id = "wx-host-file-picker";
    hostFileInput.type = "file";
    hostFileInput.multiple = true;
    hostFileInput.style.display = "none";
    hostFileInput.addEventListener("change", async () => {
      const files = Array.from(hostFileInput?.files || []);
      if (hostFileInput) hostFileInput.value = "";
      if (!files.length) return;
      try {
        await uploadAndPasteFiles(files, "file");
      } catch {
        // handled
      }
    });
    document.body.appendChild(hostFileInput);
    return hostFileInput;
  };

  let lastOpenedUrl = "";
  let lastOpenedUrlAt = 0;
  const handleOpenUrl = (rawUrl: string) => {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
    if (document.visibilityState !== "visible") return;

    const now = Date.now();
    if (rawUrl === lastOpenedUrl && now - lastOpenedUrlAt < 1200) return;
    lastOpenedUrl = rawUrl;
    lastOpenedUrlAt = now;

    // Omit "noopener" in features so browsers return a non-null WindowProxy on success
    const win = window.open(rawUrl, "_blank");
    if (win && !win.closed) {
      try {
        win.opener = null;
      } catch {
        // ignore cross-origin restrictions
      }
      return;
    }

    const host = parsed.hostname || rawUrl.slice(0, 40);
    toast.warning(`浏览器拦截了新标签页：${host}`, {
      duration: 6000,
      action: {
        label: "打开链接",
        onClick: () => {
          const w = window.open(rawUrl, "_blank");
          if (w) {
            try {
              w.opener = null;
            } catch {
              // ignore
            }
          }
        },
      },
      cancel: {
        label: "复制",
        onClick: () => {
          navigator.clipboard?.writeText(rawUrl).catch(() => fallbackCopyText(rawUrl));
          toast.success("链接已复制", { duration: 1800 });
        },
      },
    });
  };

  let lastPickFileAt = 0;
  const handlePickFile = (accept: string) => {
    if (document.visibilityState !== "visible") return;
    const now = Date.now();
    if (now - lastPickFileAt < 700) return;
    lastPickFileAt = now;

    const inp = ensureHostFileInput();
    inp.accept = accept || "";
    inp.value = "";

    const showFallback = () => {
      toast.info("已拦截容器文件框，点击选择本机文件", {
        duration: 8000,
        action: {
          label: "选择文件",
          onClick: () => {
            const el = ensureHostFileInput();
            el.accept = accept || "";
            el.value = "";
            el.click();
          },
        },
      });
    };

    if (typeof inp.showPicker === "function") {
      try {
        inp.showPicker();
        return;
      } catch {
        showFallback();
        return;
      }
    }
    if (navigator.userActivation && !navigator.userActivation.isActive) {
      showFallback();
      return;
    }
    inp.click();
  };

  let lastSaveToken = "";
  let lastSaveAt = 0;
  const runNativeSavePicker = async (
    uri: string,
    filename: string,
    token: string,
    allowPromptFallback: boolean
  ) => {
    const picker = (window as unknown as { showSaveFilePicker?: ShowSaveFilePickerFn }).showSaveFilePicker;
    if (typeof picker !== "function") {
      triggerDirectDownload(uri, filename);
      toast.success(`已开始下载：${filename}`, { duration: 2400 });
      return;
    }

    let handle: FileSystemFileHandleLike;
    try {
      handle = await picker(buildSavePickerOptions(filename));
    } catch (err) {
      const errName = err instanceof Error ? err.name : "";
      if (errName === "AbortError") {
        cleanupSaveToken(token);
        return;
      }
      if (allowPromptFallback) {
        toast.info(`微信文件已就绪：${filename}`, {
          duration: 15000,
          action: {
            label: "选择保存位置",
            onClick: () => {
              void runNativeSavePicker(uri, filename, token, false);
            },
          },
          cancel: {
            label: "直接下载",
            onClick: () => {
              triggerDirectDownload(uri, filename);
              toast.success(`已开始下载：${filename}`, { duration: 2200 });
            },
          },
        });
        return;
      }
      triggerDirectDownload(uri, filename);
      toast.success(`已开始下载：${filename}`, { duration: 2400 });
      return;
    }

    const toastId = toast.loading(`正在保存到本机：${handle.name || filename}...`);
    try {
      const res = await fetch(buildDownloadUrl(uri));
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const writable = await handle.createWritable();
      if (res.body && typeof res.body.pipeTo === "function") {
        await res.body.pipeTo(writable);
      } else {
        await writable.write(await res.blob());
        await writable.close();
      }
      cleanupSaveToken(token);
      toast.success(`已保存到本机：${handle.name || filename}`, {
        id: toastId,
        duration: 2600,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`保存失败：${msg}`, { id: toastId, duration: 4000 });
    }
  };

  const handleSaveFile = (payload: { uri?: string; name?: string; token?: string }) => {
    if (document.visibilityState !== "visible") return;
    const uri = typeof payload.uri === "string" ? payload.uri : "";
    const name = typeof payload.name === "string" ? payload.name : "wechat_file";
    const token = typeof payload.token === "string" ? payload.token : "";
    if (!uri) return;
    const now = Date.now();
    if (token && token === lastSaveToken && now - lastSaveAt < 3000) return;
    lastSaveToken = token;
    lastSaveAt = now;
    void runNativeSavePicker(uri, name, token, true);
  };

  let es: EventSource | null = null;
  let reconnectTimer: number | undefined;
  let closed = false;
  const connectSSE = () => {
    if (closed || typeof window.EventSource !== "function") return;
    try {
      es = new EventSource(EVENTS_API_URL());
      es.addEventListener("open_url", (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data || "{}");
          if (payload && typeof payload.url === "string") handleOpenUrl(payload.url);
        } catch {
          // ignore
        }
      });
      es.addEventListener("pick_file", (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data || "{}");
          handlePickFile(typeof payload.accept === "string" ? payload.accept : "");
        } catch {
          // ignore
        }
      });
      es.addEventListener("save_file", (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data || "{}");
          if (payload && typeof payload === "object") {
            handleSaveFile(payload as { uri?: string; name?: string; token?: string });
          }
        } catch {
          // ignore
        }
      });
      es.addEventListener("save_error", (event) => {
        if (document.visibilityState === "visible") {
          const { msg } = JSON.parse(event.data) as { msg: string };
          toast.error(msg);
        }
      });
      es.onerror = () => {
        if (es && es.readyState === EventSource.CLOSED && !closed) {
          reconnectTimer = window.setTimeout(connectSSE, 3000);
        }
      };
    } catch {
      // ignore
    }
  };
  connectSSE();

  return () => {
    closed = true;
    observer.disconnect();
    window.clearTimeout(reconnectTimer);
    window.clearTimeout(pasteFallbackTimer);
    if (es) es.close();
    window.removeEventListener("resize", onResize);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("paste", onPaste, true);
    window.removeEventListener("dragover", onDragOver, true);
    window.removeEventListener("drop", onDrop, true);
    window.removeEventListener("message", onMessage);
  };
}
