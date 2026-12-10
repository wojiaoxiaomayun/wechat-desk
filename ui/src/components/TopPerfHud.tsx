import { formatMemMb } from "@/lib/bridge";
import { cn } from "@/lib/utils";

export interface TopPerfHudProps {
  visible: boolean;
  darkBg: boolean;
  latencyMs: number;
  fps: number;
  bandwidthMbps: number;
  cpuPercent: number;
  memMb: number;
}

export function TopPerfHud({
  visible,
  darkBg,
  latencyMs,
  fps,
  bandwidthMbps,
  cpuPercent,
  memMb,
}: TopPerfHudProps) {
  const dotColor =
    latencyMs >= 180
      ? "bg-red-500"
      : latencyMs >= 80
        ? "bg-amber-500"
        : darkBg
          ? "bg-emerald-500"
          : "bg-emerald-600";

  const sepClass = cn("text-[10px]", darkBg ? "text-slate-400/35" : "text-slate-500/40");

  return (
    <div
      id="wx-perf-hud"
      className={cn(
        "pointer-events-none fixed top-[2px] left-1/2 z-[99980] inline-flex h-[28px] max-w-[calc(100vw-320px)] -translate-x-1/2 items-center gap-[7px] overflow-hidden px-1.5 text-[11.5px] font-normal whitespace-nowrap tabular-nums transition-opacity duration-150 select-none",
        visible ? "opacity-100" : "opacity-0",
        darkBg ? "text-slate-300/85" : "text-slate-600/90"
      )}
    >
      <span className="inline-flex items-center gap-1">
        <span className={cn("size-1.5 rounded-full", dotColor)} />
        <span>{latencyMs}ms</span>
      </span>
      <span className={sepClass}>·</span>
      <span>{fps} FPS</span>
      <span className={sepClass}>·</span>
      <span>{bandwidthMbps.toFixed(1)} Mbps</span>
      <span className={sepClass}>·</span>
      <span>CPU {cpuPercent}%</span>
      {memMb > 0 && (
        <>
          <span className={sepClass}>·</span>
          <span>{formatMemMb(memMb)}</span>
        </>
      )}
    </div>
  );
}
