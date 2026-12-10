import * as React from "react";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CopyIcon,
  FingerprintIcon,
  FolderOpenIcon,
  Loader2Icon,
  ShieldCheckIcon,
  Trash2Icon,
  UploadCloudIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  cloneDeviceIdFiles,
  fetchDeviceIdInfo,
  inspectDeviceIdFiles,
  type DeviceIdCloneResult,
  type DeviceIdInfo,
  type DeviceIdInspectResult,
} from "@/lib/bridge";
import { focusWeChatOverlay } from "@/lib/selkies";
import { cn } from "@/lib/utils";

const CONFIG_PATH_HINT = "***\\xwechat_files\\all_users\\config";

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface CloneDeviceIdDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloned?: (result: DeviceIdCloneResult) => void;
}

export function CloneDeviceIdDialog({
  open,
  onOpenChange,
  onCloned,
}: CloneDeviceIdDialogProps) {
  const [info, setInfo] = React.useState<DeviceIdInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = React.useState(false);

  const [configFile, setConfigFile] = React.useState<File | null>(null);
  const [crcFile, setCrcFile] = React.useState<File | null>(null);
  const [dragActive, setDragActive] = React.useState(false);
  const [fileHint, setFileHint] = React.useState<string | null>(null);

  const [inspecting, setInspecting] = React.useState(false);
  const [inspectResult, setInspectResult] = React.useState<DeviceIdInspectResult | null>(null);
  const [inspectError, setInspectError] = React.useState<string | null>(null);

  const [cloning, setCloning] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  // Load current container device ID when opened, reset temporary upload state on close
  React.useEffect(() => {
    if (!open) {
      setConfigFile(null);
      setCrcFile(null);
      setFileHint(null);
      setInspectResult(null);
      setInspectError(null);
      setDragActive(false);
      return;
    }
    let cancelled = false;
    setLoadingInfo(true);
    void fetchDeviceIdInfo()
      .then((res) => {
        if (!cancelled) setInfo(res);
      })
      .finally(() => {
        if (!cancelled) setLoadingInfo(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Automatically decrypt & inspect whenever both global_config and global_config.crc are present
  React.useEffect(() => {
    if (!configFile || !crcFile) {
      setInspectResult(null);
      setInspectError(null);
      setInspecting(false);
      return;
    }
    let cancelled = false;
    setInspecting(true);
    setInspectError(null);
    setInspectResult(null);

    void inspectDeviceIdFiles(configFile, crcFile)
      .then((res) => {
        if (!cancelled) setInspectResult(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setInspectError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setInspecting(false);
      });

    return () => {
      cancelled = true;
    };
  }, [configFile, crcFile]);

  const absorbFiles = React.useCallback((incoming: FileList | File[]) => {
    const list = Array.from(incoming || []);
    if (!list.length) return;
    let matchedAny = false;
    const ignoredNames: string[] = [];

    for (const f of list) {
      const lower = (f.name || "").trim().toLowerCase();
      if (lower === "global_config") {
        setConfigFile(f);
        matchedAny = true;
      } else if (lower === "global_config.crc") {
        setCrcFile(f);
        matchedAny = true;
      } else {
        ignoredNames.push(f.name);
      }
    }

    if (ignoredNames.length > 0 && !matchedAny) {
      setFileHint("仅支持名为 global_config 和 global_config.crc 的文件");
    } else if (ignoredNames.length > 0) {
      setFileHint(`已忽略无关文件：${ignoredNames.join("、")}`);
    } else {
      setFileHint(null);
    }
  }, []);

  const handleClose = () => {
    if (cloning) return;
    onOpenChange(false);
    focusWeChatOverlay();
  };

  const handleCopyText = (text: string, label: string) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => toast.success(`已复制${label}`, { duration: 1600 }))
      .catch(() => toast.error("复制失败"));
  };

  const handleClone = async () => {
    if (!configFile || !crcFile || !inspectResult || cloning) return;
    setCloning(true);
    try {
      const res = await cloneDeviceIdFiles(configFile, crcFile);
      onCloned?.(res);
      toast.success(`设备 ID 克隆成功（已备份至 ${res.backup_dir}），正在重启微信...`, {
        duration: 4000,
      });
      onOpenChange(false);
      focusWeChatOverlay();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(msg, { duration: 4500 });
    } finally {
      setCloning(false);
    }
  };

  const canClone =
    Boolean(configFile && crcFile && inspectResult && !inspecting && !cloning) &&
    (inspectResult?.target_exists ?? true);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) handleClose();
      }}
    >
      <DialogContent
        className="sm:max-w-[460px]"
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FingerprintIcon className="size-4 text-emerald-400" />
            克隆设备
          </DialogTitle>
          <DialogDescription>
            克隆时会自动关闭微信、备份原配置并重启。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {/* Current Container Device ID */}
          <div className="rounded-lg border border-border/80 bg-card/60 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">当前设备 ID</span>
              {info && info.backup_count > 0 && (
                <Badge variant="secondary" className="h-4.5 px-1.5 text-[10px] font-normal">
                  已有 {info.backup_count} 份备份
                </Badge>
              )}
            </div>
            <div className="mt-1 flex h-6 items-center justify-between gap-2">
              {loadingInfo ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2Icon className="size-3.5 animate-spin" />
                  读取中...
                </span>
              ) : info?.device_id ? (
                <>
                  <code className="truncate font-mono text-xs text-foreground">
                    {info.device_id}
                  </code>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => handleCopyText(info.device_id!, "当前设备 ID")}
                    title="复制当前设备 ID"
                  >
                    <CopyIcon className="size-3" />
                  </Button>
                </>
              ) : (
                <span className="text-xs text-amber-400">
                  {info?.exists ? "当前配置中未找到设备 ID" : "容器尚未生成配置，请先启动一次微信"}
                </span>
              )}
            </div>
          </div>

          {/* Dual-file Upload / Dropzone */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 px-0.5 text-[11px] text-muted-foreground">
              <FolderOpenIcon className="size-3.5 shrink-0" />
              <span>路径：</span>
              <code className="truncate font-mono text-foreground/85" title={CONFIG_PATH_HINT}>
                {CONFIG_PATH_HINT}
              </code>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) absorbFiles(e.target.files);
                e.target.value = "";
              }}
            />

            <div
              role="button"
              tabIndex={0}
              onClick={() => !cloning && fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && !cloning) {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!cloning) setDragActive(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setDragActive(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setDragActive(false);
                if (!cloning && e.dataTransfer?.files?.length) {
                  absorbFiles(e.dataTransfer.files);
                }
              }}
              className={cn(
                "flex cursor-pointer flex-col gap-2.5 rounded-lg border border-dashed p-3.5 transition-colors",
                dragActive
                  ? "border-emerald-400 bg-emerald-500/10"
                  : "border-white/25 bg-muted/20 hover:border-white/45 hover:bg-muted/35",
                cloning && "pointer-events-none opacity-60"
              )}
            >
              <div className="flex h-6 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <UploadCloudIcon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate text-xs font-medium text-foreground">
                    点击选择或拖入配置文件
                  </span>
                </div>
                <button
                  type="button"
                  tabIndex={configFile || crcFile ? 0 : -1}
                  onClick={(e) => {
                    e.stopPropagation();
                    setConfigFile(null);
                    setCrcFile(null);
                    setFileHint(null);
                  }}
                  className={cn(
                    "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                    !(configFile || crcFile) && "pointer-events-none invisible"
                  )}
                >
                  <Trash2Icon className="size-3" />
                  清空
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {[
                  { label: "global_config", file: configFile },
                  { label: "global_config.crc", file: crcFile },
                ].map((slot) => (
                  <div
                    key={slot.label}
                    className={cn(
                      "flex h-9 items-center justify-between rounded-md border px-2.5 text-[11.5px]",
                      slot.file
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                        : "border-white/15 bg-background/50 text-muted-foreground"
                    )}
                  >
                    <span className="inline-flex min-w-0 items-center gap-1.5 font-mono">
                      {slot.file && <CheckCircle2Icon className="size-3.5 shrink-0 text-emerald-400" />}
                      <span className="truncate">{slot.label}</span>
                    </span>
                    <span className="ml-1.5 shrink-0 text-[10.5px] opacity-80">
                      {slot.file ? formatFileSize(slot.file.size) : "未选择"}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {fileHint && <p className="px-0.5 text-[11px] text-amber-400">{fileHint}</p>}
          </div>

          {/* Live Inspection Preview */}
          {inspecting && (
            <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
              <Loader2Icon className="size-3.5 animate-spin" />
              正在解密并校验配置文件...
            </div>
          )}

          {inspectError && (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2.5 text-xs text-red-300">
              <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
              <span className="leading-relaxed">{inspectError}</span>
            </div>
          )}

          {inspectResult && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-300">
                  <ShieldCheckIcon className="size-3.5" />
                  已解析目标设备 ID
                </span>
                <div className="flex items-center gap-1.5">
                  {inspectResult.same_as_current ? (
                    <Badge
                      variant="outline"
                      className="h-4.5 border-amber-500/40 px-1.5 text-[10px] font-normal text-amber-300"
                    >
                      与当前一致
                    </Badge>
                  ) : (
                    <Badge
                      variant="outline"
                      className="h-4.5 border-emerald-500/40 px-1.5 text-[10px] font-normal text-emerald-300"
                    >
                      {inspectResult.crc_valid ? "校验通过" : "CRC 警告"}
                    </Badge>
                  )}
                </div>
              </div>
              <code className="mt-1.5 block truncate font-mono text-xs text-foreground">
                {inspectResult.device_id}
              </code>
              {!inspectResult.target_exists && (
                <p className="mt-1 text-[11px] text-amber-300">
                  容器尚未生成 global_config，请先启动一次微信后再执行克隆。
                </p>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" disabled={cloning} onClick={handleClose}>
            取消
          </Button>
          <Button size="sm" disabled={!canClone} onClick={() => void handleClone()}>
            {cloning ? (
              <>
                <Loader2Icon className="animate-spin" data-icon="inline-start" />
                关闭微信并写入中...
              </>
            ) : (
              <>
                <FingerprintIcon data-icon="inline-start" />
                克隆设备
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
