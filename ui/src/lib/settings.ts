// Unified persistent settings store for WeChat shadcn/ui Control Center.
// Consolidates all client-side preferences under a single localStorage key
// and migrates/cleans legacy keys automatically.

export type EncoderMode = "x264enc" | "jpeg";
export type FramerateOption = 30 | 60;
export type QualityPreset = "standard" | "high" | "ultra";

export interface OrbPosition {
  x: number;
  y: number;
}

export interface WeChatUISettings {
  audioActive: boolean;
  hudEnabled: boolean;
  encoder: EncoderMode;
  framerate: FramerateOption;
  quality: QualityPreset;
  h264Fullcolor: boolean;
  useBrowserCursors: boolean;
  orbPos: OrbPosition | null;
}

const STORAGE_KEY = "wechat_ui_settings_v1";
const LEGACY_KEYS = [
  "wechat_dock_orb_pos_v1",
  "wechat_dock_perf_hud_v1",
  "wechat_dock_browser_cursor_v1",
  "wechat_dock_video_prefs_v2",
];

export const QUALITY_PRESET_MAP: Record<QualityPreset, { crf: number; jpeg: number }> = {
  standard: { crf: 28, jpeg: 65 },
  high: { crf: 22, jpeg: 82 },
  ultra: { crf: 15, jpeg: 94 },
};

export const DEFAULT_SETTINGS: WeChatUISettings = {
  audioActive: true,
  hudEnabled: true,
  encoder: "x264enc",
  framerate: 30,
  quality: "high",
  h264Fullcolor: false,
  useBrowserCursors: true,
  orbPos: null,
};

function sanitizeSettings(raw: Partial<Record<keyof WeChatUISettings, unknown>>): WeChatUISettings {
  const pos = raw.orbPos as Partial<OrbPosition> | null | undefined;
  const validPos =
    pos && typeof pos.x === "number" && typeof pos.y === "number" && Number.isFinite(pos.x) && Number.isFinite(pos.y)
      ? { x: Math.round(pos.x), y: Math.round(pos.y) }
      : null;

  return {
    audioActive: typeof raw.audioActive === "boolean" ? raw.audioActive : DEFAULT_SETTINGS.audioActive,
    hudEnabled: typeof raw.hudEnabled === "boolean" ? raw.hudEnabled : DEFAULT_SETTINGS.hudEnabled,
    encoder: raw.encoder === "jpeg" ? "jpeg" : "x264enc",
    framerate: raw.framerate === 60 ? 60 : 30,
    quality:
      raw.quality === "standard" || raw.quality === "ultra" || raw.quality === "high"
        ? raw.quality
        : DEFAULT_SETTINGS.quality,
    h264Fullcolor:
      typeof raw.h264Fullcolor === "boolean" ? raw.h264Fullcolor : DEFAULT_SETTINGS.h264Fullcolor,
    useBrowserCursors:
      typeof raw.useBrowserCursors === "boolean"
        ? raw.useBrowserCursors
        : DEFAULT_SETTINGS.useBrowserCursors,
    orbPos: validPos,
  };
}

function migrateLegacySettings(): WeChatUISettings {
  const merged: Partial<Record<keyof WeChatUISettings, unknown>> = {};
  try {
    const hud = localStorage.getItem("wechat_dock_perf_hud_v1");
    if (hud !== null) merged.hudEnabled = hud !== "false";

    const cursor = localStorage.getItem("wechat_dock_browser_cursor_v1");
    if (cursor !== null) merged.useBrowserCursors = cursor !== "false";

    const pos = JSON.parse(localStorage.getItem("wechat_dock_orb_pos_v1") || "null");
    if (pos && typeof pos.x === "number" && typeof pos.y === "number") merged.orbPos = pos;

    const video = JSON.parse(localStorage.getItem("wechat_dock_video_prefs_v2") || "null");
    if (video && typeof video === "object") {
      if (video.encoder) merged.encoder = video.encoder;
      if (video.framerate) merged.framerate = video.framerate;
      if (video.quality) merged.quality = video.quality;
    }
  } catch {
    // ignore malformed legacy data
  }
  const clean = sanitizeSettings(merged);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    for (const k of LEGACY_KEYS) localStorage.removeItem(k);
  } catch {
    // ignore storage quota errors
  }
  return clean;
}

export function loadUISettings(): WeChatUISettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = sanitizeSettings(JSON.parse(raw));
      syncSelkiesLocalStorage(parsed);
      return parsed;
    }
  } catch {
    // fall through to migration/defaults
  }
  const migrated = migrateLegacySettings();
  syncSelkiesLocalStorage(migrated);
  return migrated;
}

export function saveUISettings(partial: Partial<WeChatUISettings>): WeChatUISettings {
  const next = sanitizeSettings({ ...loadUISettings(), ...partial });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  syncSelkiesLocalStorage(next);
  return next;
}

function getSelkiesStoragePrefix(): string {
  return window.location.href.split("#")[0].replace(/[^a-zA-Z0-9.-_]/g, "_");
}

/** Keep Selkies's own localStorage keys in sync so initial WS handshake starts cleanly without redundant replays. */
export function syncSelkiesLocalStorage(s: WeChatUISettings): void {
  try {
    const p = getSelkiesStoragePrefix();
    const q = QUALITY_PRESET_MAP[s.quality];
    localStorage.setItem(`${p}_encoder`, s.encoder);
    localStorage.setItem(`${p}_framerate`, String(s.framerate));
    localStorage.setItem(`${p}_h264_crf`, String(q.crf));
    localStorage.setItem(`${p}_jpeg_quality`, String(q.jpeg));
    localStorage.setItem(`${p}_h264_fullcolor`, String(s.h264Fullcolor));
    localStorage.setItem(`${p}_use_browser_cursors`, String(s.useBrowserCursors));
    localStorage.setItem(`${p}_h264_streaming_mode`, "false");
  } catch {
    // ignore storage errors
  }
}

/**
 * Build a minimal Selkies settings diff against current serverSettings payload.
 * Returns null if all active settings already match (avoids triggering redundant H.264 decoder resets).
 */
export function buildSelkiesSettingsDiff(
  s: WeChatUISettings,
  serverPayload?: Record<string, { value?: unknown }>
): Record<string, unknown> | null {
  const q = QUALITY_PRESET_MAP[s.quality];
  const desired: Record<string, unknown> = {
    encoder: s.encoder,
    framerate: s.framerate,
    h264_crf: q.crf,
    jpeg_quality: q.jpeg,
    h264_fullcolor: s.h264Fullcolor,
    use_browser_cursors: s.useBrowserCursors,
    h264_streaming_mode: false,
  };

  if (!serverPayload) return desired;

  const p = getSelkiesStoragePrefix();
  const diff: Record<string, unknown> = {};
  for (const [k, target] of Object.entries(desired)) {
    // Selkies uses localStorage value (sanitized against serverPayload) during initial handshake
    const lsRaw = localStorage.getItem(`${p}_${k}`);
    let active: unknown = serverPayload[k]?.value;
    if (lsRaw !== null) {
      if (typeof target === "boolean") active = lsRaw.toLowerCase() === "true";
      else if (typeof target === "number") {
        const parsed = parseInt(lsRaw, 10);
        if (!Number.isNaN(parsed)) active = parsed;
      } else {
        active = lsRaw;
      }
    }
    if (active !== target) {
      diff[k] = target;
    }
  }
  return Object.keys(diff).length > 0 ? diff : null;
}

/** Build the atomic Selkies settings payload corresponding to our saved UI settings. */
export function buildSelkiesSettingsPayload(s: WeChatUISettings): Record<string, unknown> {
  const q = QUALITY_PRESET_MAP[s.quality];
  return {
    encoder: s.encoder,
    framerate: s.framerate,
    h264_crf: q.crf,
    jpeg_quality: q.jpeg,
    h264_fullcolor: s.h264Fullcolor,
    use_browser_cursors: s.useBrowserCursors,
    h264_streaming_mode: false,
  };
}
