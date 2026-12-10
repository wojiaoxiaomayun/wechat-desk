import {
  DownloadIcon,
  FileArchiveIcon,
  FileIcon,
  FileTextIcon,
  FilmIcon,
  ImageIcon,
  MusicIcon,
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
  buildDownloadUrl,
  clearRemoteAndLocalClipboard,
  type ExportFileItem,
} from "@/lib/bridge";
import { focusWeChatOverlay } from "@/lib/selkies";

const CATEGORY_LABELS: Record<string, string> = {
  video: "视频",
  image: "图片",
  audio: "音频",
  archive: "压缩包",
  document: "文档",
  file: "文件",
};

function formatBytes(bytes: number): string {
  if (typeof bytes !== "number" || bytes < 0 || !Number.isFinite(bytes)) return "未知大小";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatTime(ts: number): string {
  if (!ts) return "";
  try {
    const d = new Date(ts * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return "";
  }
}

function FileCategoryIcon({ category }: { category: string }) {
  switch (category) {
    case "video":
      return <FilmIcon className="size-4 text-emerald-400" />;
    case "image":
      return <ImageIcon className="size-4 text-sky-400" />;
    case "audio":
      return <MusicIcon className="size-4 text-purple-400" />;
    case "archive":
      return <FileArchiveIcon className="size-4 text-amber-400" />;
    case "document":
      return <FileTextIcon className="size-4 text-blue-400" />;
    default:
      return <FileIcon className="size-4 text-muted-foreground" />;
  }
}

export interface ExportFileDialogProps {
  open: boolean;
  items: ExportFileItem[];
  onClose: () => void;
}

export function ExportFileDialog({ open, items, onClose }: ExportFileDialogProps) {
  const totalSize = items.reduce((acc, it) => acc + (it.size > 0 ? it.size : 0), 0);
  const hasSize = items.some((it) => it.size >= 0);

  const handleClose = async () => {
    onClose();
    await clearRemoteAndLocalClipboard();
    focusWeChatOverlay();
  };

  const handleDownload = async () => {
    items.forEach((it, idx) => {
      window.setTimeout(() => {
        const a = document.createElement("a");
        a.href = buildDownloadUrl(it.uri);
        a.download = it.name || "";
        a.style.display = "none";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }, idx * 250);
    });
    await handleClose();
    toast.success(
      items.length === 1 ? `已开始下载：${items[0].name}` : `已开始下载 ${items.length} 个文件`,
      { duration: 2400 }
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) void handleClose();
      }}
    >
      <DialogContent
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>
            {items.length > 1 ? `导出 ${items.length} 个微信文件到本地` : "导出微信文件到本地"}
          </DialogTitle>
          <DialogDescription>
            检测到你在微信中复制了文件，点击下方按钮即可保存到本机。
          </DialogDescription>
        </DialogHeader>

        <div className="flex max-h-[240px] flex-col gap-2 overflow-y-auto">
          {items.map((it) => {
            const cat = CATEGORY_LABELS[it.category] || "文件";
            const metaParts = [
              it.size >= 0 ? formatBytes(it.size) : "大小未知",
              it.mtime ? formatTime(it.mtime) : "",
            ].filter(Boolean);

            return (
              <div
                key={it.uri}
                className="flex items-center gap-3 rounded-lg border border-border bg-card/80 p-3"
              >
                <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-secondary/70">
                  <FileCategoryIcon category={it.category} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-foreground" title={it.name}>
                    {it.name}
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                    <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                      {cat} · {it.ext || "FILE"}
                    </Badge>
                    <span className="truncate">{metaParts.join(" · ")}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => void handleClose()}>
            取消
          </Button>
          <Button size="sm" onClick={() => void handleDownload()}>
            <DownloadIcon data-icon="inline-start" />
            {items.length > 1 ? "全部保存" : "保存到本地"}
            {hasSize && totalSize > 0 ? ` (${formatBytes(totalSize)})` : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
