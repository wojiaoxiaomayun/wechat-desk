// Selkies WebSockets frontend integration, real canvas FPS probe, and top-bar luminance detector

declare global {
  interface Window {
    fps?: number;
    video_bitrate?: number;
    network_stats?: { latency_ms?: number; bandwidth_mbps?: number };
    system_stats?: { cpu_percent?: number; mem_used?: number };
  }
  interface CanvasRenderingContext2D {
    _wxFpsHooked?: boolean;
  }
}

const frameTimestamps: number[] = [];
let lastFramePaintTs = 0;

export function installCanvasFpsHook(): void {
  const proto =
    typeof window !== "undefined" &&
    window.CanvasRenderingContext2D &&
    window.CanvasRenderingContext2D.prototype;
  if (!proto || proto._wxFpsHooked) return;
  const origDrawImage = proto.drawImage;
  proto.drawImage = function (...args: unknown[]) {
    if (this && this.canvas && this.canvas.id === "videoCanvas") {
      const now = performance.now();
      if (now - lastFramePaintTs >= 4) {
        lastFramePaintTs = now;
        frameTimestamps.push(now);
      }
    }
    return (origDrawImage as (...a: unknown[]) => void).apply(this, args);
  };
  proto._wxFpsHooked = true;
}

export function getRealFps(fallbackFps = 0): number {
  const cutoff = performance.now() - 1000;
  while (frameTimestamps.length > 0 && frameTimestamps[0] < cutoff) {
    frameTimestamps.shift();
  }
  const nativeFps = Math.round(Number(window.fps || fallbackFps || 0));
  return Math.max(frameTimestamps.length, nativeFps);
}

export function postToSelkies(msg: Record<string, unknown>): void {
  window.postMessage(msg, window.location.origin);
}

export function postSelkiesSetting(partial: Record<string, unknown>): void {
  postToSelkies({ type: "settings", settings: partial });
}

let probeCanvas: HTMLCanvasElement | null = null;
let probeCtx: CanvasRenderingContext2D | null = null;

/**
 * Sample 5 pixels behind the top-bar HUD using a tiny 5x1 offscreen canvas
 * (preserves GPU backing on #videoCanvas) and return whether the background is dark.
 */
export function probeTopBarDarkness(prevDark: boolean): boolean {
  const canvas = document.getElementById("videoCanvas") as HTMLCanvasElement | null;
  if (!canvas || canvas.width < 100 || canvas.height < 40) return true;
  try {
    if (!probeCanvas) {
      probeCanvas = document.createElement("canvas");
      probeCanvas.width = 5;
      probeCanvas.height = 1;
      probeCtx = probeCanvas.getContext("2d", { willReadFrequently: true });
    }
    if (!probeCtx) return prevDark;
    const sx = Math.round(canvas.width * 0.38);
    const sw = Math.max(5, Math.round(canvas.width * 0.24));
    const sy = Math.min(16, canvas.height - 1);
    probeCtx.drawImage(canvas, sx, sy, sw, 1, 0, 0, 5, 1);
    const data = probeCtx.getImageData(0, 0, 5, 1).data;
    let lumSum = 0;
    for (let i = 0; i < data.length; i += 4) {
      lumSum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    const avgLum = lumSum / 5;
    if (avgLum < 120) return true;
    if (avgLum > 140) return false;
    return prevDark;
  } catch {
    return prevDark;
  }
}

export function focusWeChatOverlay(): void {
  const overlay = document.getElementById("overlayInput") as HTMLElement | null;
  if (overlay) overlay.focus();
}
