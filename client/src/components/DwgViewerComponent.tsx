import { ui, uiError } from "@/i18n/ui";
import {
  useEffect,
  useRef,
  useState,
  forwardRef,
  useImperativeHandle,
} from "react";
import { DWG_WORKER_URL, openDwg } from "@/lib/dwgProgress";
import ParseProgress from "./ParseProgress";
import ThreeViewer, { type ThreeViewerHandle } from "./ThreeViewer";
import type { DwgPreview } from "@/lib/dwgGeometry";
import {
  CAD_DATA_BASE_URL,
  CAD_OPEN_SOURCE_FONT_MAPPING,
} from "@/lib/cadFontConfig";

export interface DwgViewerHandle {
  captureScreenshot: () => Promise<string | null>;
}

interface DwgViewerComponentProps {
  fileBuffer: ArrayBuffer | null;
  fileName?: string;
  className?: string;
  onParsed?: (info: {
    entityCount: number;
    layerCount: number;
    has3d: boolean;
  }) => void;
  onCancel: () => void;
}

/**
 * Hide cad-simple-viewer's built-in UI elements (close button, command bar, dropdowns)
 * so they don't clash with our own UI.
 */
function hideCadViewerUI(container: HTMLElement) {
  const style = document.createElement("style");
  style.textContent = `
    .ml-cli-container {
      display: none !important;
    }
    .ml-ccl-overlay {
      display: none !important;
    }
    .ml-ccl-wrapper {
      display: none !important;
    }
    .ml-ccl-spinner {
      display: none !important;
    }
    .ml-ccl-message {
      display: none !important;
    }
  `;
  container.appendChild(style);
}

let disposing: Promise<void> | undefined;

/**
 * Properly destroy the singleton AcApDocManager instance.
 * The library's destroy() is async and sets _instance = undefined internally.
 * We must await it before creating a new instance.
 */
async function destroySingleton(
  manager: import("@mlightcad/cad-simple-viewer").AcApDocManager
) {
  try {
    manager.curView.stopAnimationLoop();
    manager.curView.clear();
    await manager.destroy();
  } catch (error) {
    console.warn("DWG viewer cleanup failed", error);
    const owner = manager.constructor as { _instance?: typeof manager };
    if (owner._instance === manager) owner._instance = undefined;
  }
}

/**
 * Monkey-patch HTMLCanvasElement.prototype.getContext within a container
 * to force preserveDrawingBuffer: true for WebGL contexts.
 * This allows us to capture screenshots from the CAD viewer's canvas.
 *
 * Returns a cleanup function that restores the original getContext.
 */
function patchGetContextForPreserveBuffer(): () => void {
  const originalGetContext = HTMLCanvasElement.prototype.getContext;

  (HTMLCanvasElement.prototype as any).getContext = function (
    this: HTMLCanvasElement,
    contextId: string,
    options?: any
  ) {
    if (
      contextId === "webgl" ||
      contextId === "webgl2" ||
      contextId === "experimental-webgl"
    ) {
      const patchedOptions = {
        ...(options || {}),
        preserveDrawingBuffer: true,
      };
      return (originalGetContext as any).call(this, contextId, patchedOptions);
    }
    return (originalGetContext as any).call(this, contextId, options);
  };

  return () => {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
  };
}

const DwgViewerComponent = forwardRef<DwgViewerHandle, DwgViewerComponentProps>(
  function DwgViewerComponent(
    { fileBuffer, fileName, className, onParsed, onCancel },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [progress, setProgress] = useState("");
    const [size, setSize] = useState(0);
    const [percent, setPercent] = useState<number>();
    const [slow, setSlow] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [isReady, setIsReady] = useState(false);
    const [preview, setPreview] = useState<DwgPreview>();
    const [three, setThree] = useState(false);
    const threeRef = useRef<ThreeViewerHandle>(null);

    // Expose captureScreenshot method via ref
    useImperativeHandle(ref, () => ({
      captureScreenshot: async () => {
        if (threeRef.current) return threeRef.current.captureScreenshot();
        const container = containerRef.current;
        if (!container) return null;

        // Find the largest canvas in the container
        const canvases = container.querySelectorAll("canvas");
        let bestCanvas: HTMLCanvasElement | null = null;
        let bestArea = 0;
        canvases.forEach(c => {
          const area = c.width * c.height;
          if (area > bestArea) {
            bestArea = area;
            bestCanvas = c;
          }
        });

        if (!bestCanvas || bestArea === 0) return null;

        const canvas = bestCanvas as HTMLCanvasElement;

        // With preserveDrawingBuffer: true (patched), toDataURL should work directly
        try {
          const dataUrl = canvas.toDataURL("image/png");
          if (dataUrl && dataUrl.length > 1000) {
            return dataUrl;
          }
        } catch (err) {
          console.warn("DWG canvas toDataURL failed:", err);
        }

        // Fallback: try readPixels
        try {
          const gl =
            canvas.getContext("webgl2") ||
            canvas.getContext("webgl") ||
            canvas.getContext("experimental-webgl");

          if (gl) {
            const glCtx = gl as WebGLRenderingContext;
            const width = canvas.width;
            const height = canvas.height;

            const pixels = new Uint8Array(width * height * 4);
            glCtx.readPixels(
              0,
              0,
              width,
              height,
              glCtx.RGBA,
              glCtx.UNSIGNED_BYTE,
              pixels
            );

            // Check if we got meaningful content
            let hasContent = false;
            const bgR = 0x1e,
              bgG = 0x1e,
              bgB = 0x2e;
            for (let i = 0; i < pixels.length; i += 400) {
              const r = pixels[i];
              const g = pixels[i + 1];
              const b = pixels[i + 2];
              const a = pixels[i + 3];
              if (a > 0) {
                const diffR = Math.abs(r - bgR);
                const diffG = Math.abs(g - bgG);
                const diffB = Math.abs(b - bgB);
                if (diffR > 20 || diffG > 20 || diffB > 20) {
                  hasContent = true;
                  break;
                }
              }
            }

            if (hasContent) {
              const tempCanvas = document.createElement("canvas");
              tempCanvas.width = width;
              tempCanvas.height = height;
              const ctx = tempCanvas.getContext("2d")!;
              const imageData = ctx.createImageData(width, height);

              for (let y = 0; y < height; y++) {
                const srcRow = (height - 1 - y) * width * 4;
                const dstRow = y * width * 4;
                for (let x = 0; x < width * 4; x++) {
                  imageData.data[dstRow + x] = pixels[srcRow + x];
                }
              }

              ctx.putImageData(imageData, 0, 0);
              return tempCanvas.toDataURL("image/png");
            }
          }
        } catch (err) {
          console.warn("DWG WebGL readPixels failed:", err);
        }

        return null;
      },
    }));

    useEffect(() => {
      if (!fileBuffer || !containerRef.current) return;

      const job = new AbortController();
      const { signal } = job;
      let manager:
        import("@mlightcad/cad-simple-viewer").AcApDocManager | undefined;
      const timer = window.setTimeout(() => setSlow(true), 5000);
      let unpatchGetContext: (() => void) | null = null;

      const loadDwg = async () => {
        setIsLoading(true);
        setSize(fileBuffer.byteLength);
        setSlow(false);
        setPercent(undefined);
        setError(null);
        setIsReady(false);
        setThree(false);
        setPreview(undefined);
        setProgress("正在初始化 CAD 查看器...");

        try {
          setProgress("正在加载 CAD 引擎...");
          const mod = await import("@mlightcad/cad-simple-viewer");
          const { AcApDocManager, AcApSettingManager } = mod;

          if (signal.aborted) return;

          setProgress("正在初始化渲染引擎...");

          const currentContainer = containerRef.current!;

          if (disposing) await disposing;
          if (signal.aborted) return;

          // Clear any leftover DOM content from a previous instance
          currentContainer
            .querySelectorAll("canvas, .ml-cli-container, .ml-ccl-overlay")
            .forEach(el => el.remove());

          // Monkey-patch getContext to force preserveDrawingBuffer: true
          // This is needed so we can capture screenshots from the WebGL canvas later
          unpatchGetContext = patchGetContextForPreserveBuffer();

          AcApSettingManager.instance.fontMapping =
            CAD_OPEN_SOURCE_FONT_MAPPING;

          AcApDocManager.createInstance({
            container: currentContainer,
            autoResize: true,
            baseUrl: CAD_DATA_BASE_URL,
            webworkerFileUrls: {
              dwgParser: DWG_WORKER_URL,
              dxfParser: "/assets/dxf-parser-worker.js",
              mtextRender: "/assets/mtext-renderer-worker.js",
            },
          });
          manager = AcApDocManager.instance;

          // Hide cad-simple-viewer's built-in progress/UI immediately after instance creation
          // to prevent its "Parsing blocks" spinner from overlapping with our own loading overlay
          if (currentContainer) {
            hideCadViewerUI(currentContainer);
          }

          // Restore original getContext after the CAD viewer has created its canvas
          if (unpatchGetContext) {
            unpatchGetContext();
            unpatchGetContext = null;
          }

          setProgress("正在解析 DWG 文件...");

          const reportProgress = (
            value: number | undefined,
            extracting: boolean
          ) => {
            setProgress(
              extracting
                ? "正在提取 DWG 三维模型..."
                : value === undefined
                  ? "正在解析 DWG 文件..."
                  : "正在绘制 DWG 图纸..."
            );
            setPercent(value);
          };
          let model: DwgPreview | undefined;
          const success = await openDwg(
            manager,
            fileName || "drawing.dwg",
            fileBuffer,
            signal,
            reportProgress,
            result => {
              model = result.model3d;
            }
          );

          if (signal.aborted) return;

          if (success) {
            setPreview(model);
            setThree(!!model?.startIn3d);
            setIsReady(true);
            setIsLoading(false);
            setProgress("");

            const { blockTable, layerTable } =
              manager.curDocument.database.tables;
            onParsed?.({
              entityCount:
                blockTable.modelSpace.newIterator().count +
                (model?.entities ?? 0),
              layerCount: layerTable.numEntries,
              has3d: !!model?.entities,
            });

            // Zoom to fit after rendering completes, then set pan mode
            setTimeout(() => {
              if (!signal.aborted) {
                try {
                  AcApDocManager.instance?.curView?.zoomToFitDrawing();
                } catch {
                  // Zoom is optional
                }
                // Set view mode to PAN so left-drag pans the view
                try {
                  const view = AcApDocManager.instance?.curView;
                  if (view) {
                    // AcEdViewMode.PAN = 1
                    view.mode = 1;
                  }
                } catch {
                  // Pan mode is optional
                }
              }
            }, 800);

            // Hide cad-simple-viewer's built-in UI
            if (containerRef.current) {
              hideCadViewerUI(containerRef.current);
            }
          } else {
            throw new Error(
              ui("DWG 文件加载失败。可能原因：\n") +
                ui("1. 文件版本不兼容\n") +
                ui("2. 文件已损坏或加密\n") +
                ui("3. 文件包含不支持的内容")
            );
          }
        } catch (err: any) {
          if (!signal.aborted) {
            console.error("DWG load error:", err);
            setError(
              uiError(err.message) ||
                ui("解析 DWG 文件失败，请确认文件格式正确")
            );
            setIsLoading(false);
            setProgress("");
          }
        } finally {
          window.clearTimeout(timer);
          // Ensure we always restore getContext even if an error occurs
          if (unpatchGetContext) {
            unpatchGetContext();
          }
        }
      };

      loadDwg();

      return () => {
        window.clearTimeout(timer);
        job.abort();
        if (manager) disposing = destroySingleton(manager);
        if (unpatchGetContext) {
          unpatchGetContext();
        }
      };
    }, [fileBuffer, fileName]);

    return (
      <div className={`relative w-full h-full ${className || ""}`}>
        {/* CAD Viewer Container */}
        <div
          ref={containerRef}
          className="w-full h-full"
          style={{
            background: "#1e1e2e",
          }}
        />

        {isReady && !!preview?.entities && (
          <>
            {three && (
              <div className="absolute inset-0 z-10" data-dwg-view="3d">
                <ThreeViewer
                  ref={threeRef}
                  meshData={preview.mesh}
                  dwg
                  className="min-h-0!"
                />
              </div>
            )}
            <div
              className="absolute start-3 top-3 z-20 flex gap-1 rounded-lg bg-background p-1 text-sm font-medium shadow-sm"
              dir="ltr"
            >
              {["2D", "3D"].map(label => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={three === (label === "3D")}
                  onClick={() => setThree(label === "3D")}
                  className="min-h-10 min-w-12 rounded-md aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                >
                  {label}
                </button>
              ))}
            </div>
          </>
        )}

        {/* Loading overlay */}
        {isLoading && (
          <div className="absolute inset-0 z-50 flex flex-col items-center overflow-y-auto bg-background/95 px-4 py-2">
            <div className="my-auto w-full">
              <ParseProgress
                size={size}
                title={ui(progress)}
                percent={percent}
                slowHint={slow ? ui("图纸仍在解析中，请耐心等待。") : undefined}
                onCancel={onCancel}
              />
              {fileName && (
                <p className="text-xs text-muted-foreground mt-2 max-w-full truncate text-center [@media(max-height:500px)]:hidden">
                  {fileName}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Error overlay */}
        {error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-background/80 z-10">
            <div className="p-6 bg-destructive/10 text-destructive rounded-lg text-sm max-w-md text-center">
              <p className="font-medium mb-1">{ui("DWG 文件解析失败")}</p>
              <p className="whitespace-pre-line">{error}</p>
            </div>
          </div>
        )}

        {/* Hint */}
        {isReady && !isLoading && !error && (
          <div className="pointer-events-none absolute bottom-3 start-3 max-w-[calc(100%-24px)] bg-background/80 backdrop-blur-sm px-3 py-1.5 rounded-md text-xs text-muted-foreground border shadow-sm z-10">
            {three
              ? window.matchMedia("(pointer: coarse)").matches
                ? ui("单指旋转 · 双指缩放或平移")
                : ui("拖动旋转 · 滚轮缩放")
              : window.matchMedia("(pointer: coarse)").matches
                ? ui("单指拖动平移 · 双指捏合缩放")
                : ui("滚轮缩放 · 按住滚轮拖动平移")}
            {preview?.partial && (three || !preview.entities) && (
              <p className="font-medium text-foreground">
                {preview.entities
                  ? ui("部分曲面为近似显示或仅显示轮廓")
                  : ui("部分三维实体无法预览")}
              </p>
            )}
          </div>
        )}
      </div>
    );
  }
);

export default DwgViewerComponent;
