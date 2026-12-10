import * as React from "react";
import { toast } from "sonner";
import { CloneDeviceIdDialog } from "@/components/CloneDeviceIdDialog";
import { ExportFileDialog } from "@/components/ExportFileDialog";
import {
  FloatingControlDock,
  type DockControlState,
} from "@/components/FloatingControlDock";
import { TopPerfHud } from "@/components/TopPerfHud";
import { Toaster } from "@/components/ui/sonner";
import { Auth } from "@/lib/auth";
import {
  fetchContainerMemMb,
  fetchExportFilesMeta,
  fetchModulesState,
  installWeChatBridges,
  setModulesState,
  startWeChatApp,
  stopWeChatApp,
  type ExportFileItem,
} from "@/lib/bridge";
import {
  getRealFps,
  postSelkiesSetting,
  postToSelkies,
  probeTopBarDarkness,
} from "@/lib/selkies";
import {
  buildSelkiesSettingsDiff,
  loadUISettings,
  QUALITY_PRESET_MAP,
  saveUISettings,
  type WeChatUISettings,
} from "@/lib/settings";

export function App() {
  const [panelOpen, setPanelOpen] = React.useState(false);
  const [cloneDialogOpen, setCloneDialogOpen] = React.useState(false);
  const [hudDarkBg, setHudDarkBg] = React.useState(true);
  const [exportOpen, setExportOpen] = React.useState(false);
  const [exportItems, setExportItems] = React.useState<ExportFileItem[]>([]);
  const [logging_out, set_logging_out] = React.useState(false);

  const [state, setState] = React.useState<DockControlState>(() => {
    const saved = loadUISettings();
    return {
      audioActive: saved.audioActive,
      fullscreen: Boolean(document.fullscreenElement),
      hudEnabled: saved.hudEnabled,
      connected: false,
      encoder: saved.encoder,
      framerate: saved.framerate,
      quality: saved.quality,
      h264Fullcolor: saved.h264Fullcolor,
      useBrowserCursors: saved.useBrowserCursors,
      appexEnabled: false,
      ocrEnabled: false,
      wechatRunning: true,
      modulesBusy: false,
      wechatActionBusy: false,
      fps: 0,
      latencyMs: 0,
      bandwidthMbps: 0,
      cpuPercent: 0,
      memMb: 0,
      width: 0,
      height: 0,
    };
  });

  const statsRef = React.useRef({
    fps: 0,
    latency: 0,
    bandwidth: 0,
    cpu: 0,
  });

  const initialReplayDoneRef = React.useRef(false);

  const persistAndUpdate = React.useCallback(
    (partial: Partial<WeChatUISettings>) => {
      saveUISettings(partial);
      setState((prev) => ({ ...prev, ...partial }));
    },
    []
  );

  // Server-authoritative module & WeChat process state
  const refreshModules = React.useCallback(async () => {
    const m = await fetchModulesState();
    if (m) {
      setState((prev) => ({
        ...prev,
        appexEnabled: m.appex_enabled,
        ocrEnabled: m.ocr_enabled,
        wechatRunning: m.wechat_running ?? prev.wechatRunning,
      }));
    }
  }, []);

  React.useEffect(() => {
    void refreshModules();
  }, [refreshModules]);

  React.useEffect(() => {
    return installWeChatBridges({
      onExportFiles: (uris) => {
        void fetchExportFilesMeta(uris).then((items) => {
          setExportItems(items);
          setExportOpen(true);
        });
      },
    });
  }, []);

  // Listen to Selkies postMessage & replay unified saved settings cleanly on first handshake
  React.useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || !e.data || typeof e.data !== "object") return;
      const msg = e.data;

      if (msg.type === "serverSettings" && msg.payload) {
        setState((prev) => ({ ...prev, connected: true }));
        if (!initialReplayDoneRef.current) {
          initialReplayDoneRef.current = true;
          const saved = loadUISettings();
          const payload = msg.payload as Record<string, { value?: unknown }>;
          window.setTimeout(() => {
            const diff = buildSelkiesSettingsDiff(saved, payload);
            if (diff) {
              postSelkiesSetting(diff);
            }
            postToSelkies({ type: "pipelineControl", pipeline: "audio", enabled: saved.audioActive });
          }, 180);
        }
      } else if (msg.type === "pipelineStatusUpdate") {
        setState((prev) => ({ ...prev, connected: true }));
      } else if (msg.type === "stats" && msg.data) {
        const d = msg.data;
        if (typeof d.clientFps === "number") statsRef.current.fps = d.clientFps;
        if (d.network) {
          if (typeof d.network.latency_ms === "number") statsRef.current.latency = d.network.latency_ms;
          if (typeof d.network.bandwidth_mbps === "number") statsRef.current.bandwidth = d.network.bandwidth_mbps;
        }
        if (d.cpu && typeof d.cpu.cpu_percent === "number") {
          statsRef.current.cpu = d.cpu.cpu_percent;
        }
        setState((prev) => (prev.connected ? prev : { ...prev, connected: true }));
      }
    };

    const onFullscreen = () => {
      setState((prev) => ({ ...prev, fullscreen: Boolean(document.fullscreenElement) }));
    };

    window.addEventListener("message", onMessage);
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      window.removeEventListener("message", onMessage);
      document.removeEventListener("fullscreenchange", onFullscreen);
    };
  }, []);

  React.useEffect(() => {
    let tick = 0;
    const id = window.setInterval(() => {
      tick += 1;
      const canvas = document.getElementById("videoCanvas") as HTMLCanvasElement | null;
      const fps = getRealFps(statsRef.current.fps);
      const net = window.network_stats || {};
      const sys = window.system_stats || {};
      const latencyMs = Math.round(Number(net.latency_ms ?? statsRef.current.latency ?? 0));
      const bandwidthMbps = Number(
        net.bandwidth_mbps || window.video_bitrate || statsRef.current.bandwidth || 0
      );
      const cpuPercent = Math.round(Number(sys.cpu_percent ?? statsRef.current.cpu ?? 0));
      const w = canvas ? canvas.width : 0;
      const h = canvas ? canvas.height : 0;

      setState((prev) => {
        if (
          prev.fps === fps &&
          prev.latencyMs === latencyMs &&
          prev.bandwidthMbps === bandwidthMbps &&
          prev.cpuPercent === cpuPercent &&
          prev.width === w &&
          prev.height === h
        ) {
          return prev;
        }
        return { ...prev, fps, latencyMs, bandwidthMbps, cpuPercent, width: w, height: h };
      });

      if (tick % 2 === 0) {
        setHudDarkBg((prev) => probeTopBarDarkness(prev));
      }
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  // Poll accurate container cgroup memory every 3s only when HUD or panel is visible
  React.useEffect(() => {
    if (!state.hudEnabled && !panelOpen) return;
    let cancelled = false;
    const poll = () => {
      if (document.visibilityState !== "visible") return;
      void fetchContainerMemMb().then((mb) => {
        if (!cancelled && mb !== null) {
          setState((prev) => (prev.memMb === mb ? prev : { ...prev, memMb: mb }));
        }
      });
    };
    poll();
    const id = window.setInterval(poll, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [state.hudEnabled, panelOpen]);

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      setPanelOpen(next);
      if (next) void refreshModules();
    },
    [refreshModules]
  );

  const handleToggleModules = async (nextAppex: boolean, nextOcr: boolean) => {
    setState((prev) => ({ ...prev, modulesBusy: true }));
    try {
      const res = await setModulesState(nextAppex, nextOcr);
      if (res) {
        setState((prev) => ({
          ...prev,
          appexEnabled: res.appex_enabled,
          ocrEnabled: res.ocr_enabled,
          wechatRunning: res.wechat_running ?? prev.wechatRunning,
        }));
        if (res.restarted) {
          toast.info("已恢复小程序模块，正在自动重载微信...", { duration: 3000 });
        } else {
          toast.success("已更新内存优化选项", { duration: 1800 });
        }
      }
    } catch {
      toast.error("切换失败，请稍后重试");
    } finally {
      setState((prev) => ({ ...prev, modulesBusy: false }));
    }
  };

  const handleStartWeChat = async () => {
    setState((prev) => ({ ...prev, wechatActionBusy: true }));
    try {
      const res = await startWeChatApp();
      if (res) {
        setState((prev) => ({ ...prev, wechatRunning: true }));
        toast.success("正在启动微信...", { duration: 2000 });
      }
      window.setTimeout(() => void refreshModules(), 1500);
    } catch {
      toast.error("启动微信失败");
    } finally {
      setState((prev) => ({ ...prev, wechatActionBusy: false }));
    }
  };

  const handleStopWeChat = async () => {
    setState((prev) => ({ ...prev, wechatActionBusy: true }));
    try {
      const res = await stopWeChatApp();
      if (res) {
        setState((prev) => ({ ...prev, wechatRunning: Boolean(res.wechat_running) }));
        toast.success("已关闭微信并释放内存", { duration: 2200 });
      }
    } catch {
      toast.error("关闭微信失败");
    } finally {
      setState((prev) => ({ ...prev, wechatActionBusy: false }));
    }
  };

  /**
   * Revoke the browser's session and return to the login page.
   */
  async function handle_logout() {
    set_logging_out(true);
    const result = await Auth.post("/auth/logout", {});
    if (result.code === 0) {
      window.location.replace("/login");
      return;
    }
    set_logging_out(false);
    toast.error(result.msg);
  }

  return (
    <>
      <TopPerfHud
        visible={state.hudEnabled}
        darkBg={hudDarkBg}
        latencyMs={state.latencyMs}
        fps={state.fps}
        bandwidthMbps={state.bandwidthMbps}
        cpuPercent={state.cpuPercent}
        memMb={state.memMb}
      />

      <FloatingControlDock
        open={panelOpen}
        darkBg={hudDarkBg}
        onOpenChange={handleOpenChange}
        state={state}
        onToggleAudio={() => {
          const next = !state.audioActive;
          persistAndUpdate({ audioActive: next });
          postToSelkies({ type: "pipelineControl", pipeline: "audio", enabled: next });
        }}
        onToggleFullscreen={() => {
          if (document.fullscreenElement) {
            document.exitFullscreen?.().catch(() => {});
          } else {
            postToSelkies({ type: "requestFullscreen" });
            if (!document.fullscreenElement) {
              document.documentElement.requestFullscreen?.().catch(() => {});
            }
          }
        }}
        onToggleHud={() => {
          persistAndUpdate({ hudEnabled: !state.hudEnabled });
        }}
        onChangeEncoder={(encoder) => {
          persistAndUpdate({ encoder });
          postSelkiesSetting({ encoder });
        }}
        onChangeFramerate={(framerate) => {
          persistAndUpdate({ framerate });
          postSelkiesSetting({ framerate, h264_streaming_mode: false });
        }}
        onChangeQuality={(quality) => {
          persistAndUpdate({ quality });
          const preset = QUALITY_PRESET_MAP[quality];
          postSelkiesSetting({ h264_crf: preset.crf, jpeg_quality: preset.jpeg });
        }}
        onToggleFullcolor={(h264Fullcolor) => {
          persistAndUpdate({ h264Fullcolor });
          postSelkiesSetting({ h264_fullcolor: h264Fullcolor });
        }}
        onToggleBrowserCursor={(useBrowserCursors) => {
          persistAndUpdate({ useBrowserCursors });
          postSelkiesSetting({ use_browser_cursors: useBrowserCursors });
        }}
        onToggleAppex={(enabled) => void handleToggleModules(enabled, state.ocrEnabled)}
        onToggleOcr={(enabled) => void handleToggleModules(state.appexEnabled, enabled)}
        onStartWeChat={() => void handleStartWeChat()}
        onStopWeChat={() => void handleStopWeChat()}
        logging_out={logging_out}
        on_logout={() => void handle_logout()}
        onOpenCloneDeviceId={() => {
          setPanelOpen(false);
          setCloneDialogOpen(true);
        }}
        onReload={() => {
          window.location.reload();
        }}
      />

      <CloneDeviceIdDialog
        open={cloneDialogOpen}
        onOpenChange={setCloneDialogOpen}
        onCloned={() => {
          setState((prev) => ({ ...prev, wechatRunning: true }));
          window.setTimeout(() => void refreshModules(), 1500);
        }}
      />

      <ExportFileDialog
        open={exportOpen}
        items={exportItems}
        onClose={() => setExportOpen(false)}
      />

      <Toaster position="top-center" offset="38px" />
    </>
  );
}

export default App;
