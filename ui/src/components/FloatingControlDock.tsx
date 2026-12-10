import * as React from "react";
import {
  ActivityIcon,
  ArrowDownUpIcon,
  CpuIcon,
  FingerprintIcon,
  GaugeIcon,
  LogOutIcon,
  MaximizeIcon,
  MemoryStickIcon,
  MinimizeIcon,
  MonitorIcon,
  PlayIcon,
  PowerIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  Volume2Icon,
  VolumeXIcon,
  WifiIcon,
  XIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { formatMemMb } from "@/lib/bridge";
import { focusWeChatOverlay } from "@/lib/selkies";
import {
  loadUISettings,
  saveUISettings,
  type EncoderMode,
  type FramerateOption,
  type QualityPreset,
} from "@/lib/settings";

export type { QualityPreset };

export interface DockControlState {
  audioActive: boolean;
  fullscreen: boolean;
  hudEnabled: boolean;
  connected: boolean;
  encoder: EncoderMode;
  framerate: FramerateOption;
  quality: QualityPreset;
  h264Fullcolor: boolean;
  useBrowserCursors: boolean;
  appexEnabled: boolean;
  ocrEnabled: boolean;
  wechatRunning: boolean;
  modulesBusy: boolean;
  wechatActionBusy: boolean;
  fps: number;
  latencyMs: number;
  bandwidthMbps: number;
  cpuPercent: number;
  memMb: number;
  width: number;
  height: number;
}

export interface FloatingControlDockProps {
  open: boolean;
  darkBg?: boolean;
  onOpenChange: (open: boolean) => void;
  state: DockControlState;
  onToggleAudio: () => void;
  onToggleFullscreen: () => void;
  onToggleHud: () => void;
  onChangeEncoder: (encoder: "x264enc" | "jpeg") => void;
  onChangeFramerate: (fps: 30 | 60) => void;
  onChangeQuality: (quality: QualityPreset) => void;
  onToggleFullcolor: (enabled: boolean) => void;
  onToggleBrowserCursor: (enabled: boolean) => void;
  onToggleAppex: (enabled: boolean) => void;
  onToggleOcr: (enabled: boolean) => void;
  onStartWeChat: () => void;
  onStopWeChat: () => void;
  logging_out: boolean;
  on_logout: () => void;
  onOpenCloneDeviceId: () => void;
  onReload: () => void;
}

/** Uniform fixed-width recessed segmented control (single clean track, no double borders) */
function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (val: T) => void;
}) {
  return (
    <ToggleGroup
      spacing={1}
      value={[value]}
      onValueChange={(vals) => {
        const next = vals[0] as T | undefined;
        if (next) onChange(next);
      }}
      className={cn(
        "grid h-7 w-[162px] shrink-0 gap-0.5 rounded-lg bg-muted/85 p-[3px]",
        options.length === 2 ? "grid-cols-2" : "grid-cols-3"
      )}
    >
      {options.map((opt) => (
        <ToggleGroupItem
          key={opt.value}
          value={opt.value}
          className="h-full w-full rounded-md border-0 bg-transparent px-0 text-[11.5px] font-normal text-muted-foreground transition-colors hover:bg-transparent hover:text-foreground aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-xs"
        >
          {opt.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

const ORB_SIZE = 38;
const ORB_PAD = 14;

function clampOrb(x: number, y: number) {
  return {
    x: Math.max(ORB_PAD, Math.min(window.innerWidth - ORB_SIZE - ORB_PAD, Math.round(x))),
    y: Math.max(ORB_PAD, Math.min(window.innerHeight - ORB_SIZE - ORB_PAD, Math.round(y))),
  };
}

function loadInitialOrbPos() {
  const saved = loadUISettings().orbPos;
  if (saved) return clampOrb(saved.x, saved.y);
  return clampOrb(window.innerWidth - ORB_SIZE - ORB_PAD, Math.round(window.innerHeight * 0.28));
}

export function FloatingControlDock({
  open,
  darkBg = false,
  onOpenChange,
  state,
  onToggleAudio,
  onToggleFullscreen,
  onToggleHud,
  onChangeEncoder,
  onChangeFramerate,
  onChangeQuality,
  onToggleFullcolor,
  onToggleBrowserCursor,
  onToggleAppex,
  onToggleOcr,
  onStartWeChat,
  onStopWeChat,
  logging_out,
  on_logout,
  onOpenCloneDeviceId,
  onReload,
}: FloatingControlDockProps) {
  const [orbPos, setOrbPos] = React.useState(loadInitialOrbPos);
  const [dragging, setDragging] = React.useState(false);
  const [isMoving, setIsMoving] = React.useState(false);
  const orbRef = React.useRef<HTMLDivElement | null>(null);
  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const dragRef = React.useRef({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  React.useEffect(() => {
    const onResize = () => {
      setOrbPos((prev) => {
        const snapX =
          prev.x + ORB_SIZE / 2 < window.innerWidth / 2
            ? ORB_PAD
            : window.innerWidth - ORB_SIZE - ORB_PAD;
        return clampOrb(snapX, prev.y);
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (orbRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      onOpenChange(false);
      focusWeChatOverlay();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onOpenChange(false);
        focusWeChatOverlay();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onOpenChange]);

  const panelCoords = React.useMemo(() => {
    const pWidth = 316;
    const estHeight = Math.min(390, window.innerHeight - 28);
    const gap = 12;
    let left =
      orbPos.x > window.innerWidth / 2 ? orbPos.x - pWidth - gap : orbPos.x + ORB_SIZE + gap;
    left = Math.max(14, Math.min(window.innerWidth - pWidth - 14, left));
    let top = orbPos.y;
    if (top + estHeight > window.innerHeight - 14) {
      top = window.innerHeight - estHeight - 14;
    }
    top = Math.max(14, top);
    return { left: Math.round(left), top: Math.round(top) };
  }, [orbPos]);

  const handleOrbPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origX: orbPos.x,
      origY: orbPos.y,
    };
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    e.stopPropagation();
  };

  const handleOrbPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d.active) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      if (!d.moved) setIsMoving(true);
      d.moved = true;
    }
    if (d.moved) {
      setOrbPos(clampOrb(d.origX + dx, d.origY + dy));
    }
    e.stopPropagation();
  };

  const handleOrbPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d.active) return;
    d.active = false;
    setDragging(false);
    setIsMoving(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (d.moved) {
      setOrbPos((curr) => {
        const snapX =
          curr.x + ORB_SIZE / 2 < window.innerWidth / 2
            ? ORB_PAD
            : window.innerWidth - ORB_SIZE - ORB_PAD;
        const snapped = clampOrb(snapX, curr.y);
        saveUISettings({ orbPos: snapped });
        return snapped;
      });
    } else {
      const next = !open;
      onOpenChange(next);
      if (!next) focusWeChatOverlay();
    }
    e.stopPropagation();
  };

  const modeBadgeLabel = state.modulesBusy
    ? "切换中"
    : !state.appexEnabled && !state.ocrEnabled
      ? "纯聊天模式"
      : state.appexEnabled && state.ocrEnabled
        ? "完整功能"
        : "按需精简";

  const quickTiles = [
    {
      key: "audio",
      label: "声音",
      active: state.audioActive,
      icon: state.audioActive ? <Volume2Icon className="size-4" /> : <VolumeXIcon className="size-4" />,
      onClick: onToggleAudio,
    },
    {
      key: "fs",
      label: "全屏",
      active: state.fullscreen,
      icon: state.fullscreen ? <MinimizeIcon className="size-4" /> : <MaximizeIcon className="size-4" />,
      onClick: onToggleFullscreen,
    },
    {
      key: "hud",
      label: "状态条",
      active: state.hudEnabled,
      icon: <ActivityIcon className="size-4" />,
      onClick: onToggleHud,
    },
  ];

  return (
    <>
      {/* Crisp Solid Adaptive Floating Button (zero backdrop-blur / zero edge haze) */}
      <div
        ref={orbRef}
        id="wx-orb"
        title="微信控制中心（可拖动）"
        style={{ left: orbPos.x, top: orbPos.y }}
        onPointerDown={handleOrbPointerDown}
        onPointerMove={handleOrbPointerMove}
        onPointerUp={handleOrbPointerUp}
        onMouseDown={(e) => e.stopPropagation()}
        className={cn(
          "fixed z-[99990] flex size-[38px] touch-none items-center justify-center rounded-full border select-none",
          dragging
            ? isMoving
              ? "cursor-grabbing transition-none"
              : "cursor-pointer transition-none"
            : "cursor-pointer transition-[background-color,border-color,color,box-shadow] duration-150",
          open
            ? darkBg
              ? "border-white bg-white text-zinc-900 shadow-[0_6px_18px_rgba(0,0,0,0.42)]"
              : "border-zinc-900 bg-zinc-900 text-white shadow-[0_6px_18px_rgba(0,0,0,0.22)]"
            : darkBg
              ? "border-[#3f3f46] bg-[#27272a] text-zinc-100 shadow-[0_4px_14px_rgba(0,0,0,0.45),0_1px_2px_rgba(0,0,0,0.3)] hover:border-[#52525b] hover:bg-[#303036]"
              : "border-[#e2e4e9] bg-white text-zinc-700 shadow-[0_4px_14px_rgba(0,0,0,0.10),0_1px_3px_rgba(0,0,0,0.06)] hover:border-[#cfd4dc] hover:text-zinc-950 hover:shadow-[0_6px_18px_rgba(0,0,0,0.14),0_1px_3px_rgba(0,0,0,0.08)]"
        )}
      >
        {open ? (
          <XIcon className="size-[16px] stroke-[2]" />
        ) : (
          <SlidersHorizontalIcon className="size-[16px] stroke-[1.9]" />
        )}
      </div>

      {/* Compact 2-Tab shadcn/ui Control Center */}
      {open && (
        <div
          ref={panelRef}
          id="wx-panel"
          style={{ left: panelCoords.left, top: panelCoords.top }}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-[99989] flex max-h-[calc(100vh-28px)] w-[316px] flex-col overflow-hidden rounded-xl border border-border bg-popover/95 text-popover-foreground shadow-2xl backdrop-blur-xl select-none animate-in fade-in-0 zoom-in-95 duration-150"
        >
          {/* Compact Header */}
          <div className="flex items-center justify-between px-3.5 pt-3 pb-2.5">
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "size-2 rounded-full",
                  state.wechatRunning ? "bg-emerald-500" : "bg-muted-foreground"
                )}
              />
              <span className="text-[13px] font-semibold tracking-tight">微信控制中心</span>
            </div>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="xs" disabled={logging_out} onClick={on_logout}>
                <LogOutIcon data-icon="inline-start" aria-hidden="true" />
                退出登录
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => {
                  onOpenChange(false);
                  focusWeChatOverlay();
                }}
                aria-label="关闭面板"
              >
                <XIcon />
              </Button>
            </div>
          </div>

          {/* 2-Tab Navigation: 常用 / 画面 */}
          <Tabs defaultValue="general" className="flex flex-col gap-0">
            <div className="px-3 pb-2.5">
              <TabsList className="grid h-8 w-full grid-cols-2 gap-1 bg-muted/85 p-[3px]">
                <TabsTrigger
                  value="general"
                  className="border-0 text-xs data-active:bg-background data-active:text-foreground dark:data-active:border-transparent dark:data-active:bg-background"
                >
                  <SlidersHorizontalIcon className="size-3.5" />
                  常用
                </TabsTrigger>
                <TabsTrigger
                  value="display"
                  className="border-0 text-xs data-active:bg-background data-active:text-foreground dark:data-active:border-transparent dark:data-active:bg-background"
                >
                  <MonitorIcon className="size-3.5" />
                  画面
                </TabsTrigger>
              </TabsList>
            </div>

            {/* TAB 1: 常用 */}
            <TabsContent value="general" className="flex flex-col gap-2.5 px-3 pb-3">
              {/* 3 Uniform Quick Tiles */}
              <div className="grid grid-cols-3 gap-1.5">
                {quickTiles.map((tile) => (
                  <button
                    key={tile.key}
                    type="button"
                    onClick={tile.onClick}
                    className={cn(
                      "flex h-[54px] cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border text-[11px] font-normal transition-colors",
                      tile.active
                        ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-400 hover:bg-emerald-500/18"
                        : "border-border/70 bg-card/50 text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                    )}
                  >
                    {tile.icon}
                    <span>{tile.label}</span>
                  </button>
                ))}
              </div>

              {/* Memory Saver Grouped Card */}
              <div className="overflow-hidden rounded-lg border border-border/70 bg-card/50">
                <div className="flex h-8 items-center justify-between border-b border-border/60 bg-muted/25 px-3">
                  <span className="text-[11px] font-medium text-muted-foreground">内存优化</span>
                  <Badge variant="outline" className="h-4.5 px-1.5 text-[10px] font-normal">
                    {modeBadgeLabel}
                  </Badge>
                </div>
                <div className="divide-y divide-border/60">
                  <div className="flex h-10 items-center justify-between px-3">
                    <span className="text-xs text-foreground">
                      关闭小程序模块 <span className="text-[11px] text-muted-foreground">省 ~560M</span>
                    </span>
                    <Switch
                      disabled={state.modulesBusy}
                      checked={!state.appexEnabled}
                      onCheckedChange={(disabled) => onToggleAppex(!disabled)}
                    />
                  </div>
                  <div className="flex h-10 items-center justify-between px-3">
                    <span className="text-xs text-foreground">
                      关闭文字识别 <span className="text-[11px] text-muted-foreground">省 ~120M</span>
                    </span>
                    <Switch
                      disabled={state.modulesBusy}
                      checked={!state.ocrEnabled}
                      onCheckedChange={(disabled) => onToggleOcr(!disabled)}
                    />
                  </div>
                </div>
              </div>

              {/* WeChat Lifecycle Card */}
              <div className="overflow-hidden rounded-lg border border-border/70 bg-card/50">
                <div className="flex h-8 items-center justify-between border-b border-border/60 bg-muted/25 px-3">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        state.wechatRunning ? "bg-emerald-500" : "bg-muted-foreground/60"
                      )}
                    />
                    微信{state.wechatRunning ? "运行中" : "已关闭"}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 p-2.5">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={state.wechatActionBusy}
                    onClick={onStartWeChat}
                    className="h-8"
                  >
                    <PlayIcon data-icon="inline-start" />
                    启动微信
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={state.wechatActionBusy || !state.wechatRunning}
                    onClick={onStopWeChat}
                    className="h-8 text-red-400 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300"
                  >
                    <PowerIcon data-icon="inline-start" />
                    关闭微信
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={onReload}
                    className="h-8"
                  >
                    <RefreshCwIcon data-icon="inline-start" />
                    重连画面
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={onOpenCloneDeviceId}
                    className="h-8"
                  >
                    <FingerprintIcon data-icon="inline-start" />
                    克隆设备
                  </Button>
                </div>
              </div>
            </TabsContent>

            {/* TAB 2: 画面 */}
            <TabsContent value="display" className="flex flex-col gap-2.5 px-3 pb-3">
              {/* Strictly Aligned Segmented Controls Card (all right controls fixed w-[162px] h-7) */}
              <div className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border/70 bg-card/50">
                <div className="flex h-10 items-center justify-between px-3">
                  <span className="text-xs text-foreground">画面模式</span>
                  <SegmentedControl
                    value={state.encoder}
                    options={[
                      { value: "x264enc", label: "流畅优先" },
                      { value: "jpeg", label: "文字锐利" },
                    ]}
                    onChange={onChangeEncoder}
                  />
                </div>

                <div className="flex h-10 items-center justify-between px-3">
                  <span className="text-xs text-foreground">刷新率</span>
                  <SegmentedControl
                    value={String(state.framerate) as "30" | "60"}
                    options={[
                      { value: "30", label: "30 帧" },
                      { value: "60", label: "60 帧" },
                    ]}
                    onChange={(v) => onChangeFramerate(Number(v) as 30 | 60)}
                  />
                </div>

                <div className="flex h-10 items-center justify-between px-3">
                  <span className="text-xs text-foreground">画面清晰度</span>
                  <SegmentedControl
                    value={state.quality}
                    options={[
                      { value: "standard", label: "标准" },
                      { value: "high", label: "高清" },
                      { value: "ultra", label: "超清" },
                    ]}
                    onChange={onChangeQuality}
                  />
                </div>
              </div>

              {/* Display Enhancement Switches Card */}
              <div className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border/70 bg-card/50">
                {state.encoder !== "jpeg" && (
                  <div className="flex h-10 items-center justify-between px-3">
                    <span className="text-xs text-foreground">
                      文字增强 <span className="text-[11px] text-muted-foreground">小字不发虚</span>
                    </span>
                    <Switch
                      checked={state.h264Fullcolor}
                      onCheckedChange={onToggleFullcolor}
                    />
                  </div>
                )}
                <div className="flex h-10 items-center justify-between px-3">
                  <span className="text-xs text-foreground">
                    跟随本机鼠标 <span className="text-[11px] text-muted-foreground">零延迟</span>
                  </span>
                  <Switch
                    checked={state.useBrowserCursors}
                    onCheckedChange={onToggleBrowserCursor}
                  />
                </div>
              </div>
            </TabsContent>
          </Tabs>

          {/* Unified 3×2 Aligned Telemetry Footer with Icons */}
          <div className="grid grid-cols-3 border-t border-border/70 bg-muted/25 tabular-nums">
            {[
              {
                key: "latency",
                label: "延迟",
                value: `${state.latencyMs}ms`,
                icon: (
                  <WifiIcon
                    className={cn(
                      "size-3 shrink-0",
                      state.latencyMs >= 180
                        ? "text-red-400"
                        : state.latencyMs >= 80
                          ? "text-amber-400"
                          : "text-emerald-400"
                    )}
                  />
                ),
              },
              {
                key: "fps",
                label: "帧率",
                value: `${state.fps} FPS`,
                icon: <GaugeIcon className="size-3 shrink-0 text-sky-400" />,
              },
              {
                key: "bandwidth",
                label: "码率",
                value: `${state.bandwidthMbps.toFixed(1)} Mbps`,
                icon: <ArrowDownUpIcon className="size-3 shrink-0 text-violet-400" />,
              },
              {
                key: "cpu",
                label: "CPU",
                value: `${state.cpuPercent}%`,
                icon: <CpuIcon className="size-3 shrink-0 text-amber-400" />,
              },
              {
                key: "mem",
                label: "内存",
                value: formatMemMb(state.memMb),
                icon: <MemoryStickIcon className="size-3 shrink-0 text-emerald-400" />,
              },
              {
                key: "res",
                label: state.encoder === "jpeg" ? "JPEG" : "H.264",
                value: state.width && state.height ? `${state.width}×${state.height}` : "--",
                icon: <MonitorIcon className="size-3 shrink-0 text-muted-foreground" />,
              },
            ].map((item, idx) => (
              <div
                key={item.key}
                className={cn(
                  "flex flex-col items-center justify-center gap-0.5 px-2 py-2.5 text-center",
                  idx % 3 !== 2 && "border-r border-border/50",
                  idx < 3 && "border-b border-border/50"
                )}
              >
                <span className="inline-flex items-center justify-center gap-1 text-[10.5px] text-muted-foreground">
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </span>
                <span className="max-w-full truncate text-[11.5px] font-medium text-foreground">
                  {item.value}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
