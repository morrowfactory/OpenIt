import { ui, uiError } from "@/i18n/ui";
import { useState, useEffect } from "react";
import ThreeViewer, { type ParsedMeshData } from "@/components/ThreeViewer";
import { parseFile } from "@/lib/fileParser";
import ParseProgress, { type BatchProgress } from "./ParseProgress";

interface StepPreviewProps {
  fileUrl: string;
  fileName: string;
  fileExt: string;
  className?: string;
}

/**
 * Standalone 3D preview component that fetches a file from S3 URL,
 * parses it with WASM, and renders with ThreeViewer.
 */
export default function StepPreview({ fileUrl, fileName, fileExt, className }: StepPreviewProps) {
  const [meshData, setMeshData] = useState<ParsedMeshData | null>(null);
  const [status, setStatus] = useState<"loading" | "parsing" | "ready" | "error">("loading");
  const [errorMsg, setErrorMsg] = useState("");
  const [parseInfo, setParseInfo] = useState<{ meshCount: number; vertexCount: number; parseTime: number } | null>(null);
  const [fileSize, setFileSize] = useState(0);
  const [batches, setBatches] = useState<BatchProgress>();

  useEffect(() => {
    if (!fileUrl) return;
    const job = new AbortController();
    const { signal } = job;

    async function load() {
      try {
        setStatus("loading");
        setBatches(undefined);
        setFileSize(0);
        setMeshData(null);
        setErrorMsg("");

        // Fetch file from S3
        const response = await fetch(fileUrl, { signal });
        if (!response.ok) throw new Error(`${ui("下载失败: ")}${response.status}`);
        const blob = await response.blob();
        const file = new File([blob], fileName || `model.${fileExt}`);

        if (signal.aborted) return;
        setFileSize(file.size);
        setStatus("parsing");

        // Parse with WASM
        const { data, parseTime } = await parseFile(file, "standard", {
          signal, onProgress: (current, total) => setBatches({ current, total }),
        });
        if (signal.aborted) return;

        let totalVerts = 0;
        data.meshes.forEach((m) => {
          totalVerts += m.attributes.position.array.length / 3;
        });

        setMeshData(data);
        setParseInfo({ meshCount: data.meshes.length, vertexCount: totalVerts, parseTime });
        setStatus("ready");
      } catch (err: any) {
        if (signal.aborted) return;
        console.error("[StepPreview] Error:", err);
        setErrorMsg(uiError(err.message) || ui("加载失败"));
        setStatus("error");
      }
    }

    load();
    return () => job.abort();
  }, [fileUrl, fileName, fileExt]);

  return (
    <div className={`relative w-full h-full ${className || ""}`}>
      {/* Loading / Parsing overlay */}
      {(status === "loading" || status === "parsing") && (
        <div className="absolute inset-0 z-10 flex items-center bg-background/95 p-5">
          <ParseProgress size={fileSize} batches={batches}
            title={status === "loading" ? ui("正在下载文件...") : ui("正在解析 3D 模型...")} />
        </div>
      )}

      {/* Error */}
      {status === "error" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <p className="text-red-500 text-sm">{errorMsg}</p>
        </div>
      )}

      {/* 3D Viewer */}
      <ThreeViewer meshData={meshData} className="w-full h-full" />

      {/* Info bar */}
      {parseInfo && status === "ready" && (
        <div className="absolute bottom-2 left-2 right-2 flex items-center justify-center gap-4 text-xs text-muted-foreground bg-white/70 backdrop-blur-sm rounded-md py-1.5 px-3">
          <span>{ui("网格:")} {parseInfo.meshCount}</span>
          <span>{ui("顶点:")} {parseInfo.vertexCount.toLocaleString()}</span>
          <span>{ui("解析:")} {parseInfo.parseTime}ms</span>
          <span className="text-slate-400">{ui("左键旋转 / 滚轮缩放 / 右键平移")}</span>
        </div>
      )}
    </div>
  );
}
