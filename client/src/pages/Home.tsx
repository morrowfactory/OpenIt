import { loadStepSample } from "@/lib/stepSample";
import { readStep, type StepOptions } from "@/lib/stepReader";
import { ui, uiError } from "@/i18n/ui";
import { lazy, Suspense, useState, useCallback, useRef, useMemo, useEffect } from "react";
import "@/studio.css";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { StorageQuota } from "@/components/StorageQuota";
import { Progress } from "@/components/ui/progress";
import ParseProgress, { type BatchProgress } from "@/components/ParseProgress";
import {
  Ruler, Scissors, Expand, ZoomIn, ZoomOut, Crosshair,
  RotateCcw,
  Maximize2,
  Minimize2,
  Move,
  FileBox,
  Clock,
  Layers,
  Info,
  FileType,
  LogIn,
  UserPlus,
  LogOut,
  Settings,
  User,
  Share2,
  Copy,
  Check,
  FolderOpen,
  Save,
  Box,
  HelpCircle,
  ArrowUpRight, Eye, EyeOff, Search, Zap,
} from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";
import { useEmailAuth } from "@/hooks/useEmailAuth";
import { useAuth } from "@/_core/hooks/useAuth";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { useI18n } from "@/i18n";
import type { ParsedMeshData, ThreeViewerHandle } from "@/components/ThreeViewer";
import type { DwgViewerHandle } from "@/components/DwgViewerComponent";
import ImageViewer from "@/components/ImageViewer";
import VideoViewer, { type VideoViewerHandle } from "@/components/VideoViewer";
import CsvViewer from "@/components/CsvViewer";
import MarkdownViewer from "@/components/MarkdownViewer";
import CodeViewer from "@/components/CodeViewer";
import { getFileExtension, type MeshQuality, QUALITY_PRESETS } from "@/lib/fileMetadata";
import { trpc } from "@/lib/trpc";
import { captureViewerThumbnail } from "@/lib/captureThumb";
import { chunkedUpload, type UploadProgress } from "@/lib/chunkedUpload";
import { captureVideoThumbnail, captureVideoThumbnailFromUrl } from "@/lib/videoThumbnail";
import { SiteFooter } from "@/components/SiteChrome";

const loadThreeViewer = () => import("@/components/ThreeViewer");
const ThreeViewer = lazy(loadThreeViewer);
const DxfViewerComponent = lazy(() => import("@/components/DxfViewerComponent"));
const DwgViewerComponent = lazy(() => import("@/components/DwgViewerComponent"));
const PdfViewer = lazy(() => import("@/components/PdfViewer"));
const WordViewer = lazy(() => import("@/components/WordViewer"));
const ExcelViewer = lazy(() => import("@/components/ExcelViewer"));
const ArchiveViewer = lazy(() =>
  import("@/components/ArchiveViewer").then((module) => ({ default: module.ArchiveViewer }))
);
const EmailViewer = lazy(() => import("@/components/EmailViewer"));
const SUPPORTED_PPT = ["ppt", "pptx"];

function ViewerLoading() {
  const { t } = useI18n();
  return (
    <div className="flex h-full min-h-[500px] items-center justify-center bg-muted/30 text-sm text-muted-foreground">
      {t("home.viewerLoading")}
    </div>
  );
}

async function parseMeshFile(file: File, quality: MeshQuality, options?: StepOptions) {
  if (["stp", "step"].includes(getFileExtension(file.name))) {
    const start = performance.now();
    const data = readStep(file, quality, options);
    void loadThreeViewer().catch(() => {}); // React.lazy handles errors when rendering.
    return { data: await data, parseTime: performance.now() - start };
  }
  const { parseFile } = await import("@/lib/fileParser");
  return parseFile(file, quality);
}

function getRemotePreviewUrl(url: string): string {
  try {
    const parsed = new URL(url, window.location.href);
    if (parsed.origin === window.location.origin) {
      return parsed.href;
    }
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `/api/proxy-file?url=${encodeURIComponent(parsed.href)}`;
    }
  } catch {
    // Fall back to the original URL so the existing error handling can report it.
  }
  return url;
}

async function fetchPreviewBlob(url: string): Promise<Blob> {
  const resp = await fetch(url);
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(detail || `Failed to fetch remote file (${resp.status})`);
  }
  return resp.blob();
}

async function convertOfficePreview(file: File): Promise<File> {
  const formData = new FormData();
  formData.append("file", file, file.name);
  formData.append("fileName", file.name);

  const resp = await fetch("/api/convert-office", {
    method: "POST",
    body: formData,
  });

  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(detail || "Office conversion failed");
  }

  const data = await resp.json();
  const pdfBase64 = data.pdfBase64 as string;
  const binary = Uint8Array.from(atob(pdfBase64), (c) => c.charCodeAt(0));
  return new File([binary], data.fileName || file.name.replace(/\.[^.]+$/, ".pdf"), { type: "application/pdf" });
}

async function convertOfficePreviewFromUrl(url: string): Promise<File> {
  const resp = await fetch(url);
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(detail || "Office source file fetch failed");
  }
  const blob = await resp.blob();
  return convertOfficePreview(new File([blob], "preview.pptx"));
}

/**
 * Load a remote file from S3 URL into the viewer.
 * Used when navigating from Profile with ?preview=<url>&name=<filename> params.
 */
async function loadRemoteFile(
  url: string,
  name: string,
  quality: MeshQuality,
  messages: {
    unsupported: string;
    remoteFailed: string;
    pptFailed: string;
  },
  setters: {
    parseSelected: typeof parseMeshFile;
    setFileName: (v: string) => void;
    setFileSize: (v: number) => void;
    setStatus: (v: FileStatus) => void;
    setViewerMode: (v: ViewerMode) => void;
    setMeshData: (v: ParsedMeshData | null) => void;
    setDxfFileUrl: (v: string | null) => void;
    setDwgFileBuffer: (v: ArrayBuffer | null) => void;
    setImageUrl: (v: string | null) => void;
    setVideoUrl: (v: string | null) => void;
    setDocFile: (v: File | null) => void;
    setParseTime: (v: number) => void;
    setMeshCount: (v: number) => void;
    setVertexCount: (v: number) => void;
    setErrorMsg: (v: string) => void;
    setCurrentFileObj: (v: File | null) => void;
    setSavedFileId: (v: number | null) => void;
    setShareLink: (v: string | null) => void;
    setLinkCopied: (v: boolean) => void;
    setDwgInfo: (v: any) => void;
    setImageInfo: (v: any) => void;
    setVideoInfo: (v: any) => void;
    setPdfInfo: (v: any) => void;
    setWordInfo: (v: any) => void;
    setExcelInfo: (v: any) => void;
  }
) {
  const ext = getFileExtension(name);
  const s = setters;
  const previewUrl = getRemotePreviewUrl(url);

  // Reset all state
  s.setFileName(name);
  s.setErrorMsg("");
  s.setCurrentFileObj(null);
  s.setSavedFileId(null);
  s.setShareLink(null);
  s.setLinkCopied(false);
  s.setMeshData(null);
  s.setDxfFileUrl(null);
  s.setDwgFileBuffer(null);
  s.setDwgInfo(null);
  s.setImageUrl(null);
  s.setImageInfo(null);
  s.setVideoUrl(null);
  s.setVideoInfo(null);
  s.setDocFile(null);
  s.setPdfInfo(null);
  s.setWordInfo(null);
  s.setExcelInfo(null);
  s.setParseTime(0);
  s.setMeshCount(0);
  s.setVertexCount(0);

  try {
    if (SUPPORTED_IMAGE.includes(ext)) {
      s.setViewerMode("image");
      s.setImageUrl(previewUrl);
      s.setStatus("ready");
    } else if (SUPPORTED_VIDEO.includes(ext)) {
      s.setViewerMode("video");
      s.setVideoUrl(previewUrl);
      s.setStatus("ready");
    } else if (SUPPORTED_PDF.includes(ext)) {
      s.setViewerMode("pdf");
      s.setStatus("parsing");
      const blob = await fetchPreviewBlob(previewUrl);
      s.setFileSize(blob.size);
      s.setDocFile(new File([blob], name, { type: "application/pdf" }));
      s.setStatus("ready");
    } else if (SUPPORTED_WORD.includes(ext)) {
      s.setViewerMode("word");
      s.setStatus("parsing");
      const blob = await fetchPreviewBlob(previewUrl);
      s.setFileSize(blob.size);
      s.setDocFile(new File([blob], name));
      s.setStatus("ready");
    } else if (SUPPORTED_EXCEL.includes(ext)) {
      s.setViewerMode("excel");
      s.setStatus("parsing");
      const blob = await fetchPreviewBlob(previewUrl);
      s.setFileSize(blob.size);
      s.setDocFile(new File([blob], name));
      s.setStatus("ready");
    } else if (SUPPORTED_CSV.includes(ext)) {
      s.setViewerMode("csv");
      s.setStatus("parsing");
      const blob = await fetchPreviewBlob(previewUrl);
      s.setFileSize(blob.size);
      s.setDocFile(new File([blob], name));
      s.setStatus("ready");
    } else if (SUPPORTED_ARCHIVE.includes(ext)) {
      s.setViewerMode("archive");
      s.setStatus("parsing");
      const blob = await fetchPreviewBlob(previewUrl);
      s.setFileSize(blob.size);
      s.setDocFile(new File([blob], name));
      s.setStatus("ready");
    } else if (SUPPORTED_2D_DXF.includes(ext)) {
      s.setViewerMode("2d-dxf");
      s.setStatus("parsing");
      s.setDxfFileUrl(previewUrl);
      s.setStatus("ready");
    } else if (SUPPORTED_2D_DWG.includes(ext)) {
      s.setViewerMode("2d-dwg");
      s.setStatus("parsing");
      const blob = await fetchPreviewBlob(previewUrl);
      const buffer = await blob.arrayBuffer();
      s.setFileSize(buffer.byteLength);
      s.setDwgFileBuffer(buffer);
      s.setStatus("ready");
    } else if (SUPPORTED_3D.includes(ext)) {
      s.setViewerMode("3d");
      const blob = await fetchPreviewBlob(previewUrl);
      s.setFileSize(blob.size);
      s.setStatus("parsing");
      const file = new File([blob], name);
      s.setCurrentFileObj(file); // Store file obj so quality change can re-parse
      const { data, parseTime: pt } = await s.parseSelected(file, quality);
      s.setMeshData(data);
      s.setParseTime(pt);
      s.setMeshCount(data.meshes.length);
      let totalVerts = 0;
      data.meshes.forEach((m) => { totalVerts += m.attributes.position.array.length / 3; });
      s.setVertexCount(totalVerts);
      s.setStatus("ready");
    } else if (SUPPORTED_PPT.includes(ext)) {
      s.setViewerMode("pdf");
      s.setStatus("parsing");
      try {
        const pdfFile = await convertOfficePreviewFromUrl(previewUrl);
        s.setDocFile(pdfFile);
        s.setFileSize(pdfFile.size);
        s.setStatus("ready");
      } catch (err: any) {
        s.setStatus("error");
        s.setErrorMsg(uiError(err.message) || messages.pptFailed);
      }
    } else if (SUPPORTED_EMAIL.includes(ext)) {
      s.setViewerMode("email");
      s.setStatus("parsing");
      const blob = await fetchPreviewBlob(previewUrl);
      s.setFileSize(blob.size);
      s.setDocFile(new File([blob], name));
      s.setStatus("ready");
    } else if (SUPPORTED_MARKDOWN.includes(ext)) {
      s.setViewerMode("markdown");
      s.setStatus("parsing");
      const blob = await fetchPreviewBlob(previewUrl);
      s.setFileSize(blob.size);
      s.setDocFile(new File([blob], name));
      s.setStatus("ready");
    } else if (SUPPORTED_CODE.includes(ext)) {
      s.setViewerMode("code");
      s.setStatus("parsing");
      const blob = await fetchPreviewBlob(previewUrl);
      s.setFileSize(blob.size);
      s.setDocFile(new File([blob], name));
      s.setStatus("ready");
    } else {
      s.setStatus("error");
      s.setErrorMsg(messages.unsupported);
    }
  } catch (err: any) {
    if (err.name === "AbortError") {
      s.setCurrentFileObj(null);
      s.setStatus("idle");
      return;
    }
    s.setStatus("error");
    s.setErrorMsg(uiError(err.message) || messages.remoteFailed);
  }
}

type FileStatus = "idle" | "loading" | "parsing" | "ready" | "error";
type ViewerMode = "3d" | "2d-dxf" | "2d-dwg" | "image" | "video" | "pdf" | "word" | "excel" | "csv" | "archive" | "svg" | "email" | "markdown" | "code" | null;

const SUPPORTED_3D = ["stp", "step", "stl", "obj", "3mf", "igs", "iges"];
const SUPPORTED_2D_DXF = ["dxf"];
const SUPPORTED_2D_DWG = ["dwg"];
const SUPPORTED_IMAGE = ["jpg", "jpeg", "jfif", "png", "gif", "svg", "webp", "bmp", "tiff", "tif"];
const SUPPORTED_VIDEO = ["mp4", "mov", "webm", "avi", "mkv", "m4v", "3gp"];
const SUPPORTED_PDF = ["pdf"];
const SUPPORTED_WORD = ["doc", "docx"];
const SUPPORTED_EXCEL = ["xls", "xlsx"];
const SUPPORTED_ARCHIVE = ["zip", "rar", "7z"];
const SUPPORTED_CSV = ["csv"];
const SUPPORTED_EMAIL = ["eml", "msg"];
const SUPPORTED_MARKDOWN = ["md"];
const SUPPORTED_CODE = ["json", "css", "txt", "log"];
const ALL_SUPPORTED = [...SUPPORTED_3D, ...SUPPORTED_2D_DXF, ...SUPPORTED_2D_DWG, ...SUPPORTED_IMAGE, ...SUPPORTED_VIDEO, ...SUPPORTED_PDF, ...SUPPORTED_WORD, ...SUPPORTED_EXCEL, ...SUPPORTED_CSV, ...SUPPORTED_ARCHIVE, ...SUPPORTED_EMAIL, ...SUPPORTED_MARKDOWN, ...SUPPORTED_CODE, ...SUPPORTED_PPT];
// On iOS Safari, the accept attribute greys out files with unrecognized MIME types
// (e.g. .stp, .dwg, .dxf). We use a broad accept to allow all files, then validate
// the extension in handleFile() instead.
const ACCEPT_STRING = "*/*";

/** Header auth buttons — shows login/register or user dropdown */
function HeaderAuth() {
  const { t } = useI18n();
  const { user: oauthUser, logout: oauthLogout } = useAuth();
  const { emailUser, isLoggedIn, isAdmin: isEmailAdmin, logout, isPending } = useEmailAuth();

  const isOAuthAdmin = oauthUser?.role === "admin";
  const showAdmin = isOAuthAdmin || isEmailAdmin;

  const isApproved = emailUser?.status === "approved";

  if (isLoggedIn) {
    return (
      <div className="flex items-center gap-2">
        <div className="hidden sm:flex items-center gap-1.5 text-sm text-muted-foreground">
          <User className="w-3.5 h-3.5" />
          <span className="max-w-[120px] truncate">{emailUser?.nickname}</span>
          {isPending && (
            <Badge variant="outline" className="text-[10px] py-0 px-1 text-yellow-600 border-yellow-300">{t("common.pendingReview")}</Badge>
          )}
        </div>
        {isApproved && (
          <Link href="/profile">
            <Button variant="outline" size="sm" className="h-8 gap-1 text-xs">
              <FolderOpen className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{t("home.myFiles")}</span>
            </Button>
          </Link>
        )}
        {showAdmin && (
          <Link href="/admin/users">
            <Button variant="outline" size="sm" className="h-8 gap-1 text-xs">
              <Settings className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t("common.profile")}</span>
            </Button>
          </Link>
        )}
        <Button variant="ghost" size="sm" className="h-8 gap-1 text-xs text-muted-foreground" onClick={logout}>
          <LogOut className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{t("common.logout")}</span>
        </Button>
      </div>
    );
  }

  // Also check OAuth user
  if (oauthUser) {
    return (
      <div className="flex items-center gap-2">
        <div className="hidden sm:flex items-center gap-1.5 text-sm text-muted-foreground">
          <User className="w-3.5 h-3.5" />
          <span className="max-w-[120px] truncate">{oauthUser.name || oauthUser.email}</span>
        </div>
        {isOAuthAdmin && (
          <Link href="/admin/users">
            <Button variant="outline" size="sm" className="h-8 gap-1 text-xs">
              <Settings className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t("common.profile")}</span>
            </Button>
          </Link>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="h-8 gap-1 text-xs text-muted-foreground"
          onClick={async () => {
            await oauthLogout();
            window.location.href = "/";
          }}
        >
          <LogOut className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{t("common.logout")}</span>
        </Button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1.5">
      <Link href="/login">
        <Button variant="outline" size="sm" className="h-8 gap-1 text-xs">
          <LogIn className="w-3.5 h-3.5" />
          {t("common.login")}
        </Button>
      </Link>
      <Link href="/register">
        <Button size="sm" className="h-8 gap-1 text-xs">
          <UserPlus className="w-3.5 h-3.5" />
          {t("common.register")}
        </Button>
      </Link>
    </div>
  );
}

export default function Home() {
  const { t, language } = useI18n();
  const [tool, setTool] = useState<"measure" | "section" | "explode" | null>(null);
  const [cut, setCut] = useState(50);
  const [distance, setDistance] = useState<number | null>(null);
  const [selection, select] = useState<number | null>(null);
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [filter, setFilter] = useState("");
  const [loadingSample, setLoadingSample] = useState(false);
  const [meshData, setMeshData] = useState<ParsedMeshData | null>(null);
  const [dxfFileUrl, setDxfFileUrl] = useState<string | null>(null);
  const [dwgFileBuffer, setDwgFileBuffer] = useState<ArrayBuffer | null>(null);
  const [viewerMode, setViewerMode] = useState<ViewerMode>(null);
  const [status, setStatus] = useState<FileStatus>("idle");
  const [fileName, setFileName] = useState<string>("");
  const [fileSize, setFileSize] = useState<number>(0);
  const [parseTime, setParseTime] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [meshCount, setMeshCount] = useState<number>(0);
  const [vertexCount, setVertexCount] = useState<number>(0);
  const [dwgInfo, setDwgInfo] = useState<{ entityCount: number; layerCount: number; has3d: boolean } | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageInfo, setImageInfo] = useState<{ width: number; height: number } | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoInfo, setVideoInfo] = useState<{ width: number; height: number; duration: number } | null>(null);
  const [docFile, setDocFile] = useState<File | null>(null);
  const [pdfInfo, setPdfInfo] = useState<{ pages: number; width: number; height: number; title?: string; author?: string } | null>(null);
  const [wordInfo, setWordInfo] = useState<{ paragraphs: number; images: number; tables: number } | null>(null);
  const [excelInfo, setExcelInfo] = useState<{ sheets: number; sheetNames: string[]; rows: number; cols: number } | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [currentFileObj, setCurrentFileObj] = useState<File | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [savedFileId, setSavedFileId] = useState<number | null>(null);
  const [archiveS3Url, setArchiveS3Url] = useState<string | null>(null);
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [meshQuality, setMeshQuality] = useState<MeshQuality>("standard");
  const [isReparsing, setIsReparsing] = useState(false);
  const stepJob = useRef<AbortController | null>(null);
  const [stepProgress, setStepProgress] = useState<BatchProgress & { preview: ParsedMeshData }>();
  useEffect(() => () => stepJob.current?.abort(), []);

  const parseSelected = useCallback(async (file: File, quality: MeshQuality) => {
    const ext = getFileExtension(file.name);
    if (ext !== "stp" && ext !== "step") return parseMeshFile(file, quality);
    const job = new AbortController();
    stepJob.current = job;
    try {
      return await parseMeshFile(file, quality, {
        signal: job.signal,
        onProgress: (current, total, preview) => setStepProgress({ current, total, preview }),
      });
    } finally {
      stepJob.current = null;
      setStepProgress(undefined);
    }
  }, []);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const viewerContainerRef = useRef<HTMLDivElement>(null);
  const videoViewerRef = useRef<VideoViewerHandle>(null);
  const threeViewerRef = useRef<ThreeViewerHandle>(null);
  const dwgViewerRef = useRef<DwgViewerHandle>(null);

  const cancelDwg = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    setPendingThumbFileId(null);
    setCurrentFileObj(null);
    setDwgFileBuffer(null);
    setDwgInfo(null);
    setViewerMode(null);
    setStatus("idle");
  };

  const { emailUser, isLoggedIn, isApproved } = useEmailAuth();

  // Fullscreen toggle for viewer container
  const toggleFullscreen = useCallback(() => {
    const container = viewerContainerRef.current;
    if (!container) return;
    if (!document.fullscreenElement) {
      container.requestFullscreen().then(() => setIsFullscreen(true)).catch(() => {});
    } else {
      document.exitFullscreen().then(() => setIsFullscreen(false)).catch(() => {});
    }
  }, []);

  // Keep links shared before the release notes moved to their own page.
  useEffect(() => {
    const openReleases = () => {
      if (window.location.hash === "#viewer-releases") window.location.replace("/releases/");
    };
    openReleases();
    window.addEventListener("hashchange", openReleases);
    return () => window.removeEventListener("hashchange", openReleases);
  }, []);

  // Listen for fullscreen change (e.g. user presses Esc)
  useEffect(() => {
    const handleFsChange = () => {
      const isFs = !!document.fullscreenElement;
      setIsFullscreen(isFs);
      // After exiting fullscreen, the canvas/viewer may retain fullscreen dimensions.
      // Dispatch a resize event after a short delay to force viewers to recalculate.
      if (!isFs) {
        // Multiple delayed resize dispatches to ensure layout has settled
        setTimeout(() => window.dispatchEvent(new Event("resize")), 50);
        setTimeout(() => window.dispatchEvent(new Event("resize")), 200);
        setTimeout(() => window.dispatchEvent(new Event("resize")), 500);
      }
    };
    document.addEventListener("fullscreenchange", handleFsChange);
    return () => document.removeEventListener("fullscreenchange", handleFsChange);
  }, []);

  // Keyboard shortcut: F to toggle fullscreen
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "f" || e.key === "F") {
        // Don't trigger if user is typing in an input
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
        if (status === "ready") {
          toggleFullscreen();
        }
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [status, toggleFullscreen]);

  // Pending thumbnail generation for a specific file ID
  const [pendingThumbFileId, setPendingThumbFileId] = useState<number | null>(null);

  // Handle ?preview=<url>&name=<filename>&generateThumb=<fileId> from Profile page
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const previewUrl = params.get("preview");
    const previewName = params.get("name");
    const generateThumbId = params.get("generateThumb");
    if (previewUrl && previewName) {
      // Clean URL params without reload
      window.history.replaceState({}, "", "/");
      if (generateThumbId) {
        setPendingThumbFileId(parseInt(generateThumbId, 10));
      }
      setStatus("loading");
      loadRemoteFile(previewUrl, previewName, meshQuality, {
        unsupported: t("home.unsupported"),
        remoteFailed: t("home.remoteFailed"),
        pptFailed: t("home.pptFailed"),
      }, {
        parseSelected, setFileName, setFileSize, setStatus, setViewerMode,
        setMeshData, setDxfFileUrl, setDwgFileBuffer,
        setImageUrl, setVideoUrl, setDocFile,
        setParseTime, setMeshCount, setVertexCount,
        setErrorMsg, setCurrentFileObj, setSavedFileId,
        setShareLink, setLinkCopied, setDwgInfo,
        setImageInfo, setVideoInfo, setPdfInfo,
        setWordInfo, setExcelInfo,
      });
    }
  }, [meshQuality, parseSelected, t]);

  /**
   * Convert a data URL to a resized thumbnail base64 string.
   */
  const dataUrlToThumbBase64 = (dataUrl: string): Promise<string | null> => {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const maxW = 400;
        const scale = Math.min(1, maxW / img.width);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const thumbDataUrl = canvas.toDataURL("image/jpeg", 0.85);
          resolve(thumbDataUrl.split(",")[1] || null);
        } else {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    });
  };

  /**
   * Helper: capture thumbnail using viewer ref methods first, then fallback to generic capture.
   * DWG viewer ref can capture within the rendering frame (bypasses preserveDrawingBuffer issue).
   * Three.js viewer ref forces a render + toDataURL (reliable with preserveDrawingBuffer).
   */
  const captureThumbFromViewer = async (): Promise<string | null> => {
    // Try DWG viewer ref first
    if (viewerMode === "2d-dwg" && dwgViewerRef.current) {
      try {
        const dataUrl = await dwgViewerRef.current.captureScreenshot();
        if (dataUrl && dataUrl.length > 500) {
          // Convert to resized base64 thumbnail
          return await dataUrlToThumbBase64(dataUrl);
        }
      } catch (err) {
        console.warn("DWG ref capture failed:", err);
      }
    }
    // Try Three.js viewer ref
    if (viewerMode === "3d" && threeViewerRef.current) {
      try {
        const dataUrl = await threeViewerRef.current.captureScreenshot();
        if (dataUrl && dataUrl.length > 500) {
          return await dataUrlToThumbBase64(dataUrl);
        }
      } catch (err) {
        console.warn("Three.js ref capture failed:", err);
      }
    }
    // Fallback to generic container capture (html2canvas for Word/Excel/PDF, etc.)
    const container = viewerContainerRef.current;
    if (container) {
      return await captureViewerThumbnail(container);
    }
    return null;
  };

  // Auto-generate thumbnail when preview loads with generateThumb param
  useEffect(() => {
    if (viewerMode === "2d-dwg" && !dwgInfo) return;
    if (pendingThumbFileId && status === "ready" && viewerContainerRef.current) {
      const fileId = pendingThumbFileId;
      setPendingThumbFileId(null);
      (async () => {
        try {
          // For video files, use the video thumbnail capture method
          const ext = (fileName || "").split(".").pop()?.toLowerCase() || "";
          const isVideo = ["mp4","mov","webm","avi","mkv","m4v","3gp"].includes(ext);

          let thumbBase64: string | null = null;

          if (isVideo) {
            // Video thumbnail: try multiple strategies
            // Strategy 1: Capture directly from the VideoViewer's loaded video element
            // This is the most reliable since the video is already loaded and playing
            // Wait a moment for the video to be fully rendered
            await new Promise(r => setTimeout(r, 1500));
            if (videoViewerRef.current) {
              thumbBase64 = await videoViewerRef.current.captureFrame();
            }
            // Strategy 2: From local File object (if available, e.g. just uploaded)
            if (!thumbBase64 && currentFileObj) {
              thumbBase64 = await captureVideoThumbnail(currentFileObj);
            }
            // Strategy 3: Via backend proxy (avoids CORS for S3 URLs)
            if (!thumbBase64 && videoUrl) {
              thumbBase64 = await captureVideoThumbnailFromUrl(videoUrl);
            }
          } else {
            // Non-video: use the standard viewer capture
            await new Promise(r => setTimeout(r, 2000));
            thumbBase64 = await captureThumbFromViewer();
          }

          if (thumbBase64) {
            await uploadThumbnailMut.mutateAsync({
              fileId,
              thumbnailBase64: thumbBase64,
            });
            toast.success(t("home.thumbGenerated"));
          } else {
            toast.error(t("home.thumbCaptureFailed"));
          }
        } catch (err) {
          console.warn("Auto thumbnail generation failed:", err);
          toast.error(t("home.thumbFailed"));
        }
      })();
    }
  }, [pendingThumbFileId, status, viewerMode, dwgInfo]);
  const { data: quota, refetch: refetchQuota } = trpc.userFiles.quota.useQuery(undefined, { enabled: isLoggedIn && isApproved });
  const uploadMut = trpc.userFiles.upload.useMutation();
  const toggleShareMut = trpc.userFiles.toggleShare.useMutation();
  const uploadThumbnailMut = trpc.userFiles.uploadThumbnail.useMutation();

  const landing = status === "idle" || status === "error";
  useEffect(() => {
    setTool(null);
    setCut(50);
    setDistance(null);
    select(null);
    setHidden(new Set());
    setFilter("");
  }, [meshData]);

  const recordUpload = trpc.fileUpload.record.useMutation();

  const handleFile = useCallback(async (file: File, sample = false, preview?: ParsedMeshData) => {
    setPendingThumbFileId(null);
    const ext = getFileExtension(file.name);

    // Determine category for tracking
    const getCategory = (ext: string) => {
      if (SUPPORTED_3D.includes(ext)) return "3d";
      if (SUPPORTED_2D_DXF.includes(ext) || SUPPORTED_2D_DWG.includes(ext)) return "cad";
      if (SUPPORTED_MARKDOWN.includes(ext)) return "markdown";
      if (SUPPORTED_IMAGE.includes(ext)) return "image";
      if (SUPPORTED_VIDEO.includes(ext)) return "video";
      if (SUPPORTED_PDF.includes(ext) || SUPPORTED_WORD.includes(ext) || SUPPORTED_EXCEL.includes(ext) || SUPPORTED_PPT.includes(ext) || SUPPORTED_CSV.includes(ext)) return "document";
      if (SUPPORTED_ARCHIVE.includes(ext)) return "archive";
      if (SUPPORTED_EMAIL.includes(ext)) return "email";
      if (SUPPORTED_CODE.includes(ext)) return "code";
      return "unknown";
    };

    if (!ALL_SUPPORTED.includes(ext)) {
      // Record unsupported file upload for analytics
      recordUpload.mutate({
        fileName: file.name,
        fileExt: ext,
        fileSize: file.size,
        mimeType: file.type || undefined,
        category: "unknown",
        isSupported: false,
      });
      setStatus("error");
      setErrorMsg(
        t("home.unsupportedWithFormats")
          .replace("{ext}", ext)
          .replace("{formats}", ALL_SUPPORTED.map((e) => `.${e}`).join(", "))
      );
      return;
    }

    if (!sample) recordUpload.mutate({
      fileName: file.name,
      fileExt: ext,
      fileSize: file.size,
      mimeType: file.type || undefined,
      category: getCategory(ext),
      isSupported: true,
    });

    setFileName(file.name);
    setFileSize(file.size);
    setErrorMsg("");
    setCurrentFileObj(file);
    setSavedFileId(null);
    setArchiveS3Url(null);
    setShareLink(null);
    setLinkCopied(false);
    setMeshData(null);
    setDxfFileUrl(null);
    setDwgFileBuffer(null);
    setDwgInfo(null);
    setImageUrl(null);
    setImageInfo(null);
    setVideoUrl(null);
    setVideoInfo(null);
    setDocFile(null);
    setPdfInfo(null);
    setWordInfo(null);
    setExcelInfo(null);

    if (SUPPORTED_PDF.includes(ext)) {
      // PDF file - use PdfViewer
      setViewerMode("pdf");
      setStatus("parsing");
      try {
        setDocFile(file);
        setParseTime(0);
        setMeshCount(0);
        setVertexCount(0);
        setStatus("ready");
      } catch (err: any) {
        setStatus("error");
        setErrorMsg(uiError(err.message) || t("home.loadPdfFailed"));
      }
    } else if (SUPPORTED_WORD.includes(ext)) {
      // Word file - use WordViewer
      setViewerMode("word");
      setStatus("parsing");
      try {
        setDocFile(file);
        setParseTime(0);
        setMeshCount(0);
        setVertexCount(0);
        setStatus("ready");
      } catch (err: any) {
        setStatus("error");
        setErrorMsg(uiError(err.message) || t("home.loadWordFailed"));
      }
    } else if (SUPPORTED_EXCEL.includes(ext)) {
      // Excel file - use ExcelViewer
      setViewerMode("excel");
      setStatus("parsing");
      try {
        setDocFile(file);
        setParseTime(0);
        setMeshCount(0);
        setVertexCount(0);
        setStatus("ready");
      } catch (err: any) {
        setStatus("error");
        setErrorMsg(uiError(err.message) || t("home.loadExcelFailed"));
      }
    } else if (SUPPORTED_PPT.includes(ext)) {
      setViewerMode("pdf");
      setStatus("parsing");
      try {
        const pdfFile = await convertOfficePreview(file);
        setDocFile(pdfFile);
        setFileSize(pdfFile.size);
        setParseTime(0);
        setMeshCount(0);
        setVertexCount(0);
        setStatus("ready");
      } catch (err: any) {
        setStatus("error");
        setErrorMsg(uiError(err.message) || t("home.pptFailed"));
      }
    } else if (SUPPORTED_CSV.includes(ext)) {
      // CSV file - use CsvViewer
      setViewerMode("csv");
      setStatus("parsing");
      try {
        setDocFile(file);
        setParseTime(0);
        setMeshCount(0);
        setVertexCount(0);
        setStatus("ready");
      } catch (err: any) {
        setStatus("error");
        setErrorMsg(uiError(err.message) || t("home.loadCsvFailed"));
      }
    } else if (SUPPORTED_ARCHIVE.includes(ext)) {
      // Archive file - use ArchiveViewer
      setViewerMode("archive");
      setStatus("parsing");
      try {
        setDocFile(file);
        setParseTime(0);
        setMeshCount(0);
        setVertexCount(0);
        setStatus("ready");
      } catch (err: any) {
        setStatus("error");
        setErrorMsg(uiError(err.message) || t("home.loadArchiveFailed"));
      }
    } else if (SUPPORTED_EMAIL.includes(ext)) {
      // Email file (.eml, .msg) - use EmailViewer (preview only, no save)
      setViewerMode("email");
      setStatus("parsing");
      try {
        setDocFile(file);
        setParseTime(0);
        setMeshCount(0);
        setVertexCount(0);
        setStatus("ready");
      } catch (err: any) {
        setStatus("error");
        setErrorMsg(uiError(err.message) || t("home.loadEmailFailed"));
      }
    } else if (SUPPORTED_MARKDOWN.includes(ext)) {
      // Markdown file (.md) - use MarkdownViewer
      setViewerMode("markdown");
      setStatus("parsing");
      try {
        setDocFile(file);
        setParseTime(0);
        setMeshCount(0);
        setVertexCount(0);
        setStatus("ready");
      } catch (err: any) {
        setStatus("error");
        setErrorMsg(uiError(err.message) || t("home.loadMarkdownFailed"));
      }
    } else if (SUPPORTED_CODE.includes(ext)) {
      // Code file (.css) - use CodeViewer
      setViewerMode("code");
      setStatus("parsing");
      try {
        setDocFile(file);
        setParseTime(0);
        setMeshCount(0);
        setVertexCount(0);
        setStatus("ready");
      } catch (err: any) {
        setStatus("error");
        setErrorMsg(uiError(err.message) || t("home.loadCodeFailed"));
      }
    } else if (SUPPORTED_VIDEO.includes(ext)) {
      // Video file - use VideoViewer
      setViewerMode("video");
      setStatus("parsing");

      try {
        const blobUrl = URL.createObjectURL(file);
        setVideoUrl(blobUrl);
        setParseTime(0);
        setMeshCount(0);
        setVertexCount(0);
        setStatus("ready");
      } catch (err: any) {
        setStatus("error");
        setErrorMsg(uiError(err.message) || t("home.loadVideoFailed"));
      }
    } else if (SUPPORTED_IMAGE.includes(ext)) {
      // Image file - use ImageViewer
      setViewerMode("image");
      setStatus("parsing");

      try {
        const blobUrl = URL.createObjectURL(file);
        setImageUrl(blobUrl);
        setParseTime(0);
        setMeshCount(0);
        setVertexCount(0);
        setStatus("ready");
      } catch (err: any) {
        setStatus("error");
        setErrorMsg(uiError(err.message) || t("home.loadImageFailed"));
      }
    } else if (SUPPORTED_2D_DWG.includes(ext)) {
      // DwgViewer owns decoding and drawing after the file has been read.
      setViewerMode("2d-dwg");
      setStatus("parsing");

      try {
        const buffer = await file.arrayBuffer();
        setDwgFileBuffer(buffer);
        setParseTime(0);
        setMeshCount(0);
        setVertexCount(0);
        setStatus("ready");
      } catch (err: any) {
        setStatus("error");
        setErrorMsg(uiError(err.message) || t("home.loadDwgFailed"));
      }
    } else if (SUPPORTED_2D_DXF.includes(ext)) {
      // DXF file - use DxfViewer
      setViewerMode("2d-dxf");
      setStatus("parsing");

      try {
        const blobUrl = URL.createObjectURL(file);
        setDxfFileUrl(blobUrl);
        setParseTime(0);
        setMeshCount(0);
        setVertexCount(0);
        setStatus("ready");
      } catch (err: any) {
        setStatus("error");
        setErrorMsg(uiError(err.message) || t("home.loadDxfFailed"));
      }
    } else {
      // 3D file - use ThreeViewer
      setViewerMode("3d");
      setStatus("parsing");

      try {
        const { data, parseTime: pt } = preview
          ? { data: preview, parseTime: 0 }
          : await parseSelected(file, meshQuality);
        setMeshData(data);
        setParseTime(pt);
        setMeshCount(data.meshes.length);

        let totalVerts = 0;
        data.meshes.forEach((m) => {
          totalVerts += m.attributes.position.array.length / 3;
        });
        setVertexCount(totalVerts);

        setStatus("ready");
      } catch (err: any) {
        if (err.name === "AbortError") {
          setCurrentFileObj(null);
          setStatus("idle");
          return;
        }
        setStatus("error");
        setErrorMsg(err.message || t("home.parseFailed"));
      }
    }
  }, [meshQuality, parseSelected, t]);

  async function openSample(name: string) {
    setLoadingSample(true);
    setErrorMsg("");
    try {
      if (name === "drive.step") {
        const { file, data } = await loadStepSample(meshQuality);
        await handleFile(file, true, data);
        return;
      }
      const response = await fetch("/studio/" + name);
      if (!response.ok || response.headers.get("content-type")?.includes("text/html")) throw new Error();
      await handleFile(new File([await response.blob()], name), true);
    } catch {
      setStatus("error");
      setErrorMsg("示例文件未能完整加载，请检查网络后重试。");
    } finally {
      setLoadingSample(false);
    }
  }

  // Re-parse 3D file when quality changes
  const handleQualityChange = useCallback(async (newQuality: MeshQuality) => {
    if (newQuality === meshQuality) return;

    // If we have a loaded 3D file, re-parse it with the new quality
    if (viewerMode === "3d" && currentFileObj && status === "ready") {
      const ext = getFileExtension(currentFileObj.name);
      // Only STP/STEP/IGS/IGES benefit from quality settings (STL/OBJ/3MF are mesh-based)
      if (["stp", "step", "igs", "iges"].includes(ext)) {
        setIsReparsing(true);
        setStatus("parsing");
        try {
          const { data, parseTime: pt } = await parseSelected(currentFileObj, newQuality);
          setMeshQuality(newQuality);
          setMeshData(data);
          setParseTime(pt);
          setMeshCount(data.meshes.length);
          let totalVerts = 0;
          data.meshes.forEach((m) => {
            totalVerts += m.attributes.position.array.length / 3;
          });
          setVertexCount(totalVerts);
          setStatus("ready");
          toast.success(t("home.qualityChanged").replace("{quality}", t(`quality.${newQuality}`)));
        } catch (err: any) {
          setStatus("ready");
          if (err.name !== "AbortError") toast.error(uiError(err.message) || t("home.reparseFailed"));
        } finally {
          setIsReparsing(false);
        }
      }
    }
  }, [meshQuality, viewerMode, currentFileObj, status, parseSelected, t]);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragOver(false);
      const file = e.dataTransfer.files[0];
      if (file && !loadingSample) handleFile(file);
    },
    [handleFile, loadingSample]
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setIsDragOver(false);
  }, []);

  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file && !loadingSample) handleFile(file);
    },
    [handleFile, loadingSample]
  );

  const formatFileSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const fileExt = useMemo(() => getFileExtension(fileName), [fileName]);
  const is2DFile = useMemo(
    () => SUPPORTED_2D_DXF.includes(fileExt) || SUPPORTED_2D_DWG.includes(fileExt),
    [fileExt]
  );
  const isImageFile = useMemo(
    () => SUPPORTED_IMAGE.includes(fileExt),
    [fileExt]
  );
  const isVideoFile = useMemo(
    () => SUPPORTED_VIDEO.includes(fileExt),
    [fileExt]
  );
  const isPdfFile = useMemo(
    () => SUPPORTED_PDF.includes(fileExt),
    [fileExt]
  );
  const isWordFile = useMemo(
    () => SUPPORTED_WORD.includes(fileExt),
    [fileExt]
  );
  const isExcelFile = useMemo(
    () => SUPPORTED_EXCEL.includes(fileExt),
    [fileExt]
  );
  const isPptFile = useMemo(
    () => SUPPORTED_PPT.includes(fileExt),
    [fileExt]
  );
  const isArchiveFile = useMemo(
    () => SUPPORTED_ARCHIVE.includes(fileExt),
    [fileExt]
  );
  const isEmailFile = useMemo(
    () => SUPPORTED_EMAIL.includes(fileExt),
    [fileExt]
  );
  const isMarkdownFile = useMemo(
    () => SUPPORTED_MARKDOWN.includes(fileExt),
    [fileExt]
  );
  const isCodeFile = useMemo(
    () => SUPPORTED_CODE.includes(fileExt),
    [fileExt]
  );
  const isDocFile = isPdfFile || isWordFile || isExcelFile || isPptFile || isMarkdownFile || isCodeFile;

  // Reset file input value so the same file can be re-selected
  const triggerFileInput = useCallback(() => {
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
      fileInputRef.current.click();
    }
  }, []);

  const handleDwgParsed = useCallback(
    (info: { entityCount: number; layerCount: number; has3d: boolean }) => {
      setDwgInfo(info);
    },
    []
  );

  const handleImageLoaded = useCallback(
    (info: { width: number; height: number }) => {
      setImageInfo(info);
    },
    []
  );

  const handleVideoLoaded = useCallback(
    (info: { width: number; height: number; duration: number }) => {
      setVideoInfo(info);
    },
    []
  );

  const handlePdfInfo = useCallback(
    (info: { pages: number; width: number; height: number; title?: string; author?: string }) => {
      setPdfInfo(info);
    },
    []
  );

  const handleWordInfo = useCallback(
    (info: { paragraphs: number; images: number; tables: number }) => {
      setWordInfo(info);
    },
    []
  );

  const handleExcelInfo = useCallback(
    (info: { sheets: number; sheetNames: string[]; rows: number; cols: number }) => {
      setExcelInfo(info);
    },
    []
  );

  return (
    <div className="min-h-screen bg-background">
      {/* Hidden file input - always in DOM */}
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPT_STRING}
        className="hidden"
        onChange={handleInputChange}
      />
      {/* Note: accept allows all files on iOS; extension validation is done in handleFile */}

      <header className="suite">
        <a href="/" className="suite-logo">OpenIt</a>
        <a href="/" aria-current="page">{t("brand.name") === "OpenIt" ? "CAD / 3D" : t("brand.name")}</a>
        <a href="/cargo/">{t("home.cargoPlanner")}</a>
        <div className="suite-account">
          <Link href="/parts"><Box size={16}/>{t("home.parts")}</Link>
          <LanguageSwitcher />
          <Link href="/help" aria-label={t("home.help")}><HelpCircle size={18}/></Link>
          <HeaderAuth />
        </div>
      </header>

      <main className={landing ? "studio-start" : "studio-work"}>
        {!landing && <div className="studio-command">
          <FileBox size={20}/><strong className="truncate me-auto">{fileName}</strong>
          {viewerMode === "3d" && status === "ready" && (
            <div className="studio-tools">
              {([["measure", Ruler], ["section", Scissors], ["explode", Expand]] as const).map(([key, Icon]) => (
                <button key={key} aria-pressed={tool === key}
                  disabled={key === "explode" && meshCount < 2}
                  onClick={() => setTool(tool === key ? null : key)}>
                  <Icon size={16} />{t("studio." + key)}
                </button>
              ))}
            </div>
          )}
          <Button disabled={status === "loading" || status === "parsing"} onClick={triggerFileInput}><FolderOpen/>{t("home.pickFile")}</Button>
        </div>}
        <div className="studio-layout">
          <div className="studio-stage">
            <Card className="studio-frame">
              <div
                ref={viewerContainerRef}
                className={`relative bg-background ${
                  stepProgress
                    ? "studio-partial"
                    : isFullscreen
                      ? "h-screen w-screen"
                      : viewerMode === "2d-dwg"
                        ? "h-[calc(100dvh-158px)] min-h-36 overflow-hidden"
                        : status === "ready"
                          ? "h-[calc(100dvh-158px)] min-h-[500px] overflow-hidden"
                          : ""
                }`}
              >
                <Suspense fallback={viewerMode === "2d-dwg" ? (
                  <div className="flex h-full items-center px-4">
                    <ParseProgress size={fileSize} title={ui("正在加载 CAD 引擎...")} onCancel={cancelDwg} />
                  </div>
                ) : <ViewerLoading />}>
                {landing ? (
                  <>
                    <section className={isDragOver ? "studio-drop dragging" : "studio-drop"}
                      onDrop={handleDrop} onDragOver={handleDragOver} onDragLeave={handleDragLeave}
                      onClick={e => {
                        if (!loadingSample && !(e.target as Element).closest("button, a")) triggerFileInput();
                      }}>
                      <img src="/studio/gearbox.webp" alt=""/>
                      <div>
                        <strong className="flex items-center gap-2 text-blue-700"><FolderOpen size={21}/>{t("brand.name")}</strong>
                        <h1>{t("home.heroTitle")}</h1>
                        <p>{t("home.dropBody")}</p>
                        <div className="flex gap-3 flex-wrap my-5">
                          <Button disabled={loadingSample} onClick={triggerFileInput}><FolderOpen/>{t("home.pickFile")}</Button>
                          <Button asChild variant="outline"><Link href={isApproved ? "/profile" : "/parts"}><Box/>{t(isApproved ? "home.myFiles" : "home.parts")}</Link></Button>
                        </div>
                        <div className="text-sm text-slate-600">DWG · DXF · STEP · IGES · STL · PDF</div>
                      </div>
                    </section>
                    {status === "error" && <p role="alert" className="p-4 text-destructive break-words">{uiError(errorMsg)}</p>}
                    <h2 className="mt-6 mb-3 text-xl font-semibold">{t("studio.examples")}</h2>
                    <div className="studio-samples">
                      {["drive.step","flange.dxf"].map(name => (
                        <button key={name} disabled={loadingSample} onClick={() => openSample(name)}>
                          <img alt="" src={name === "drive.step" ? "/studio/gearbox.webp" : "/studio/flange.svg"}/>
                          <span>{name}<ArrowUpRight size={18}/></span>
                        </button>
                      ))}
                      <a href="/cargo/"><img alt="" src="/studio/container.webp"/><span>{t("home.cargoPlanner")} · 40HQ <ArrowUpRight size={18}/></span></a>
                    </div>
                    <details className="mt-5 text-sm">
                      <summary className="cursor-pointer font-medium">{t("home.format")}</summary>
                      <div className="grid gap-3 py-4 sm:grid-cols-2">
                      <div className="flex flex-wrap gap-1.5 items-center">
                        <span className="text-xs text-primary font-medium shrink-0">
                          3D:
                        </span>
                        <Badge variant="outline">.STP</Badge>
                        <Badge variant="outline">.STEP</Badge>
                        <Badge variant="outline">.STL</Badge>
                        <Badge variant="outline">.OBJ</Badge>
                        <Badge variant="outline">.3MF</Badge>
                        <Badge variant="outline">.IGS</Badge>
                      </div>
                      <div className="flex flex-wrap gap-1.5 items-center">
                        <span className="text-xs text-primary font-medium shrink-0">
                          CAD:
                        </span>
                        <Badge variant="outline">.DXF</Badge>
                        <Badge variant="outline">.DWG</Badge>
                      </div>
                      <div className="flex flex-wrap gap-1.5 items-center">
                        <span className="text-xs text-primary font-medium shrink-0">
                          {t("home.format.image")}
                        </span>
                        <Badge variant="outline">.JPG</Badge>
                        <Badge variant="outline">.JFIF</Badge>
                        <Badge variant="outline">.PNG</Badge>
                        <Badge variant="outline">.GIF</Badge>
                        <Badge variant="outline">.SVG</Badge>
                        <Badge variant="outline">.WebP</Badge>
                        <Badge variant="outline">.BMP</Badge>
                        <Badge variant="outline">.TIFF</Badge>
                      </div>
                      <div className="flex flex-wrap gap-1.5 items-center">
                        <span className="text-xs text-primary font-medium shrink-0">
                          {t("home.format.video")}
                        </span>
                        <Badge variant="outline">.MP4</Badge>
                        <Badge variant="outline">.MOV</Badge>
                        <Badge variant="outline">.WebM</Badge>
                      </div>
                      <div className="flex flex-wrap gap-1.5 items-center">
                        <span className="text-xs text-primary font-medium shrink-0">
                          {t("home.format.doc")}
                        </span>
                        <Badge variant="outline">.PDF</Badge>
                        <Badge variant="outline">.DOCX</Badge>
                        <Badge variant="outline">.XLSX</Badge>
                        <Badge variant="outline">.PPTX</Badge>
                        <Badge variant="outline">.PPT</Badge>
                        <Badge variant="outline">.CSV</Badge>
                      </div>
                      <div className="flex flex-wrap gap-1.5 items-center">
                        <span className="text-xs text-primary font-medium shrink-0">
                          {t("home.format.text")}
                        </span>
                        <Badge variant="outline">.MD</Badge>
                        <Badge variant="outline">.JSON</Badge>
                        <Badge variant="outline">.CSS</Badge>
                        <Badge variant="outline">.TXT</Badge>
                        <Badge variant="outline">.LOG</Badge>
                      </div>
                      <div className="flex flex-wrap gap-1.5 items-center">
                        <span className="text-xs text-primary font-medium shrink-0">
                          {t("home.format.archive")}
                        </span>
                        <Badge variant="outline">.ZIP</Badge>
                        <Badge variant="outline">.RAR</Badge>
                        <Badge variant="outline">.7Z</Badge>
                      </div>
                      <div className="flex flex-wrap gap-1.5 items-center">
                        <span className="text-xs text-primary font-medium shrink-0">
                          {t("home.format.email")}
                        </span>
                        <Badge variant="outline">.EML</Badge>
                        <Badge variant="outline">.MSG</Badge>
                      </div>
                      </div>
                    </details>
                  </>
                ) : stepProgress ? (
                  <>
                    <Suspense fallback={<div />}>
                      <ThreeViewer meshData={stepProgress.preview} className="min-h-0! min-w-0" />
                    </Suspense>
                    <div className="self-center bg-background px-4 py-3">
                      <ParseProgress size={fileSize} batches={stepProgress}
                        title={ui("正在加载，当前仅显示部分零件")}
                        onCancel={() => stepJob.current?.abort()} />
                    </div>
                  </>
                ) : status === "loading" || status === "parsing" ? (
                  <div className="flex min-h-[calc(100dvh-158px)] items-center justify-center bg-muted/30 p-3">
                    <div className="w-full min-w-0 max-w-lg rounded-xl border bg-background p-4 shadow-sm sm:p-8">
                      <div className="mb-4 flex items-center gap-2">
                        <FileBox size={20} className="shrink-0 text-primary" />
                        <bdi className="truncate font-semibold">{fileName}</bdi>
                        {fileSize > 0 && <bdi dir="ltr" className="ms-auto shrink-0 text-sm text-muted-foreground">{formatFileSize(fileSize)}</bdi>}
                      </div>
                      <ParseProgress size={fileSize}
                        title={status === "loading" ? ui("正在下载文件...") : undefined}
                        onCancel={stepJob.current ? () => stepJob.current?.abort() : undefined} />
                    </div>
                  </div>
                ) : viewerMode === "pdf" && docFile ? (
                  <PdfViewer
                    file={docFile}
                    onInfo={handlePdfInfo}
                  />
                ) : viewerMode === "word" && docFile ? (
                  <WordViewer
                    file={docFile}
                    onInfo={handleWordInfo}
                  />
                ) : viewerMode === "excel" && docFile ? (
                  <ExcelViewer
                    file={docFile}
                    onInfo={handleExcelInfo}
                  />
                ) : viewerMode === "csv" && docFile ? (
                  <CsvViewer
                    file={docFile}
                    onInfo={(info: { rows: number; cols: number; headers: string[] }) => {
                      setMeshCount(info.rows);
                      setVertexCount(info.cols);
                      setParseTime(0);
                    }}
                  />
                ) : viewerMode === "archive" && docFile ? (
                  <ArchiveViewer
                    file={docFile}
                    s3Url={archiveS3Url || undefined}
                  />
                ) : viewerMode === "email" && docFile ? (
                  <EmailViewer
                    file={docFile}
                    onInfo={(info) => {
                      setMeshCount(info.attachmentCount);
                      setVertexCount(0);
                      setParseTime(0);
                    }}
                  />
                ) : viewerMode === "markdown" && docFile ? (
                  <MarkdownViewer file={docFile} />
                ) : viewerMode === "code" && docFile ? (
                  <CodeViewer file={docFile} />
                ) : viewerMode === "video" ? (
                  <VideoViewer
                    ref={videoViewerRef}
                    videoUrl={videoUrl}
                    fileSize={fileSize}
                    fileName={fileName}
                    onVideoLoaded={handleVideoLoaded}
                  />
                ) : viewerMode === "image" ? (
                  <ImageViewer
                    imageUrl={imageUrl}
                    fileSize={fileSize}
                    fileName={fileName}
                    onImageLoaded={handleImageLoaded}
                  />
                ) : viewerMode === "2d-dwg" ? (
                  <DwgViewerComponent
                    ref={dwgViewerRef}
                    fileBuffer={dwgFileBuffer}
                    fileName={fileName}
                    onParsed={handleDwgParsed}
                    onCancel={cancelDwg}
                  />
                ) : viewerMode === "2d-dxf" ? (
                  <DxfViewerComponent fileUrl={dxfFileUrl} fileSize={fileSize} />
                ) : (
                  <ThreeViewer ref={threeViewerRef} meshData={meshData}
                    selection={selection} hidden={hidden} exploded={tool === "explode"}
                    section={tool === "section" ? cut : null}
                    measuring={tool === "measure"} onDistance={setDistance}
                  />
                )}
                </Suspense>
                {status === "ready" && viewerMode === "3d" && <>
                  <div className="studio-camera">
                    <button title={t("studio.fit")} onClick={() => threeViewerRef.current?.resetView()}><Crosshair size={19}/></button>
                    <button title="+" onClick={() => threeViewerRef.current?.zoom(0.8)}><ZoomIn size={19}/></button>
                    <button title="−" onClick={() => threeViewerRef.current?.zoom(1.25)}><ZoomOut size={19}/></button>
                  </div>
                  {tool === "section" && <label className="studio-readout">
                    X · {cut}% <input type="range" value={cut} onChange={e => setCut(e.target.valueAsNumber)}/>
                  </label>}
                  {tool === "measure" && <output className="studio-readout">
                    {distance == null ? t("studio.pick") :
                      "≈ " + distance.toFixed(2) + " " + (["step","stp","igs","iges"].includes(fileExt) ? "mm" : t("studio.units"))}
                  </output>}
                </>}
                {/* Fullscreen toggle button — hidden for archive mode to avoid overlapping the action bar */}
                {status === "ready" && viewerMode !== "archive" && (viewerMode !== "2d-dwg" || dwgInfo) && (
                  <button
                    onClick={toggleFullscreen}
                    className="absolute top-3 right-3 z-50 p-2 rounded-lg bg-background/80 backdrop-blur-sm border border-border shadow-md hover:bg-accent transition-colors"
                    title={isFullscreen ? t("home.fullscreenOff") : t("home.fullscreenOn")}
                  >
                    {isFullscreen ? (
                      <Minimize2 className="w-5 h-5 text-foreground" />
                    ) : (
                      <Maximize2 className="w-5 h-5 text-foreground" />
                    )}
                  </button>
                )}
                {/* Fullscreen overlay: filename + controls hint */}
                {isFullscreen && status === "ready" && viewerMode !== "2d-dwg" && (
                  <div className="absolute bottom-0 left-0 right-0 z-40 pointer-events-none">
                    <div className="bg-gradient-to-t from-black/60 to-transparent px-6 py-4">
                      <p className="text-white text-sm font-medium truncate mb-1">{fileName}</p>
                      <div className="flex items-center gap-4 text-white/70 text-xs">
                        {viewerMode === "3d" ? (
                          <>
                            <span>{t("home.leftRotate")}</span>
                            <span>{t("home.wheelZoom")}</span>
                            <span>{t("home.rightPan")}</span>
                          </>
                        ) : viewerMode === "image" ? (
                          <>
                            <span>{t("home.wheelZoom")}</span>
                            <span>{t("home.dragPan")}</span>
                          </>
                        ) : viewerMode === "2d-dxf" ? (
                          <>
                            <span>{t("home.wheelZoom")}</span>
                            <span>{t("home.dragPan")}</span>
                          </>
                        ) : viewerMode === "video" ? (
                          <>
                            <span>{t("home.playPause")}</span>
                            <span>{t("home.dragProgress")}</span>
                          </>
                        ) : viewerMode === "pdf" ? (
                          <>
                            <span>{t("home.pageBrowse")}</span>
                            <span>{t("home.zoomView")}</span>
                          </>
                        ) : null}
                        <span className="ml-auto text-white/50">{t("home.exitFsHint")}</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </Card>

            {/* Controls hint */}
            {status === "ready" && viewerMode !== "2d-dwg" && (
              <div className="studio-hints text-xs text-muted-foreground">
                {viewerMode === "3d" ? (
                  <>
                    <span className="flex items-center gap-1.5">
                      <RotateCcw className="w-3.5 h-3.5" />
                      {t("home.leftRotate")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <Maximize2 className="w-3.5 h-3.5" />
                      {t("home.wheelZoom")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <Move className="w-3.5 h-3.5" />
                      {t("home.rightPan")}
                    </span>
                  </>
                ) : viewerMode === "video" ? (
                  <>
                    <span className="flex items-center gap-1.5">
                      <Move className="w-3.5 h-3.5" />
                      {t("home.playPause")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <Maximize2 className="w-3.5 h-3.5" />
                      {t("home.fullscreenPlay")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <RotateCcw className="w-3.5 h-3.5" />
                      {t("home.dragProgress")}
                    </span>
                  </>
                ) : viewerMode === "pdf" ? (
                  <>
                    <span className="flex items-center gap-1.5">
                      <Move className="w-3.5 h-3.5" />
                      {t("home.pageBrowse")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <Maximize2 className="w-3.5 h-3.5" />
                      {t("home.zoomView")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <RotateCcw className="w-3.5 h-3.5" />
                      {t("home.rotatePage")}
                    </span>
                  </>
                ) : viewerMode === "word" ? (
                  <>
                    <span className="flex items-center gap-1.5">
                      <Move className="w-3.5 h-3.5" />
                      {t("home.scrollBrowse")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <Maximize2 className="w-3.5 h-3.5" />
                      {t("home.zoomView")}
                    </span>
                  </>
                ) : viewerMode === "excel" ? (
                  <>
                    <span className="flex items-center gap-1.5">
                      <Move className="w-3.5 h-3.5" />
                      {t("home.scrollBrowse")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <Maximize2 className="w-3.5 h-3.5" />
                      {t("home.zoomView")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5" />
                      {t("home.switchSheet")}
                    </span>
                  </>
                ) : viewerMode === "image" ? (
                  <>
                    <span className="flex items-center gap-1.5">
                      <Move className="w-3.5 h-3.5" />
                      {t("home.dragPan")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <Maximize2 className="w-3.5 h-3.5" />
                      {t("home.wheelZoom")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <RotateCcw className="w-3.5 h-3.5" />
                      {t("home.toolbarRotate")}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="flex items-center gap-1.5">
                      <Move className="w-3.5 h-3.5" />
                      {t("home.middlePan")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <Maximize2 className="w-3.5 h-3.5" />
                      {t("home.wheelZoom")}
                    </span>
                  </>
                )}
              </div>
            )}

            {/* Model Stats (3D only) - shown below viewer on desktop */}
            {status === "ready" && viewerMode === "3d" && (
              <Card>
                <CardContent className="py-3">
                  <div className="flex items-center flex-wrap gap-x-6 gap-y-2 text-sm">
                    <span className="flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-muted-foreground" />
                      <span className="text-muted-foreground">{t("home.part")}</span>
                      <span className="font-medium">{meshCount}</span>
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="text-muted-foreground">{t("home.vertex")}</span>
                      <span className="font-medium">{vertexCount.toLocaleString()}</span>
                    </span>
                    {parseTime > 0 && (
                      <span className="flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-muted-foreground" />
                        <span className="text-muted-foreground">{t("home.parse")}</span>
                        <span className="font-medium">{(parseTime / 1000).toFixed(2)}s</span>
                      </span>
                    )}
                    {meshData?.batched && (
                      <p className="w-full text-xs text-muted-foreground">{ui("装配体已分批加载，部分颜色和线型可能与原图不同。")}</p>
                    )}
                    {["stp", "step", "igs", "iges"].includes(fileExt) && (
                      <span className="ms-auto flex flex-wrap items-center gap-1.5">
                        <Zap className="w-3.5 h-3.5 text-muted-foreground" />
                        <span className="text-muted-foreground">{t("home.quality")}</span>
                        {(["fast", "standard", "high"] as MeshQuality[]).map((q) => (
                          <Button
                            key={q}
                            variant={meshQuality === q ? "default" : "ghost"}
                            size="sm"
                            aria-pressed={meshQuality === q}
                            className="h-10 px-3 text-xs sm:h-7 sm:px-2"
                            disabled={isReparsing}
                            onClick={() => handleQualityChange(q)}
                          >
                            {t(`quality.${q}`)}
                          </Button>
                        ))}
                        {isReparsing && (
                          <div className="w-3 h-3 rounded-full border-2 border-primary/30 border-t-primary animate-spin" />
                        )}
                      </span>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Image Info - shown below viewer on desktop */}
            {status === "ready" && viewerMode === "image" && (
              <Card>
                <CardContent className="py-3">
                  <div className="flex items-center flex-wrap gap-x-6 gap-y-2 text-sm">
                    {imageInfo && (
                      <>
                        <span className="flex items-center gap-1.5">
                          <Info className="w-3.5 h-3.5 text-muted-foreground" />
                          <span className="text-muted-foreground">{t("home.resolution")}</span>
                          <span className="font-medium">{imageInfo.width} × {imageInfo.height}</span>
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span className="text-muted-foreground">{t("home.pixels")}</span>
                          <span className="font-medium">{(imageInfo.width * imageInfo.height).toLocaleString()}</span>
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span className="text-muted-foreground">{t("home.aspectRatio")}</span>
                          <span className="font-medium">{(imageInfo.width / imageInfo.height).toFixed(2)}</span>
                        </span>
                      </>
                    )}
                    <span className="flex items-center gap-1.5">
                      <span className="text-muted-foreground">{t("home.alphaChannel")}</span>
                      <span className="font-medium">{fileExt === "png" || fileExt === "gif" ? t("home.supported") : t("home.notSupported")}</span>
                    </span>
                    {fileExt === "gif" && (
                      <span className="flex items-center gap-1.5">
                        <span className="text-muted-foreground">{t("home.animation")}</span>
                        <span className="font-medium">{t("home.supported")}</span>
                      </span>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* CAD DXF Info - shown below viewer on desktop */}
            {status === "ready" && viewerMode === "2d-dxf" && (
              <Card>
                <CardContent className="py-3">
                  <div className="flex items-center flex-wrap gap-x-6 gap-y-2 text-sm">
                    <span className="flex items-center gap-1.5">
                      <FileType className="w-3.5 h-3.5 text-muted-foreground" />
                      <span className="text-muted-foreground">{t("home.renderEngine")}</span>
                      <span className="font-medium">DXF Viewer (WebGL)</span>
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="text-muted-foreground">{t("home.viewType")}</span>
                      <span className="font-medium">{t("home.orthographic2d")}</span>
                    </span>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* CAD DWG Info - shown below viewer on desktop */}
            {status === "ready" && viewerMode === "2d-dwg" && (
              <Card>
                <CardContent className="py-3">
                  <div className="flex items-center flex-wrap gap-x-6 gap-y-2 text-sm">
                    <span className="flex items-center gap-1.5">
                      <FileType className="w-3.5 h-3.5 text-muted-foreground" />
                      <span className="text-muted-foreground">{t("home.renderEngine")}</span>
                      <span className="font-medium">CAD Viewer (WebGL)</span>
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="text-muted-foreground">{t("home.view")}</span>
                      <span className="font-medium">{dwgInfo?.has3d ? "2D / 3D WebGL" : "2D WebGL"}</span>
                    </span>
                    {dwgInfo && (
                      <>
                        <span className="flex items-center gap-1.5">
                          <span className="text-muted-foreground">{t("home.entity")}</span>
                          <span className="font-medium">{dwgInfo.entityCount.toLocaleString()}</span>
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span className="text-muted-foreground">{t("home.layer")}</span>
                          <span className="font-medium">{dwgInfo.layerCount}</span>
                        </span>
                      </>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}
          </div>

          <div className="studio-info flex flex-col gap-4">
            {status === "ready" && viewerMode === "3d" && meshData && (
              <section className="studio-tree">
                <h2 className="font-semibold mb-3">{t("studio.tree")} · {meshData.meshes.length}</h2>
                <label className="flex gap-2 items-center border rounded px-2 py-1.5 mb-2">
                  <Search size={16}/>
                  <input className="min-w-0 flex-1" type="search" placeholder={t("studio.filter")} value={filter} onChange={e => setFilter(e.target.value)}/>
                </label>
                <div className="max-h-[36vh] overflow-auto">
                  {meshData.meshes.map((mesh,i) => {
                    const name = !mesh.name || mesh.name === "unnamed" ? t("home.part") + " " + (i + 1) : mesh.name;
                    if (!name.toLowerCase().includes(filter.toLowerCase())) return null;
                    const off = hidden.has(i);
                    return <div className="flex items-center" key={i}>
                      <button className="min-w-0 flex-1" disabled={off} aria-pressed={selection === i}
                        onClick={() => select(selection === i ? null : i)}>
                        <Box size={15}/><span className="truncate" title={name}>{name}</span>
                      </button>
                      <button aria-label={name} aria-pressed={!off} onClick={() => {
                        const next = new Set(hidden);
                        if (off) next.delete(i);
                        else next.add(i);
                        if (selection === i) select(null);
                        setHidden(next);
                      }}>{off ? <EyeOff size={16}/> : <Eye size={16}/>}</button>
                    </div>;
                  })}
                </div>
              </section>
            )}
            {/* File Info */}
            {!landing && <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-medium flex items-center gap-2">
                  <Info className="w-4 h-4" />
                  {t("home.fileInfo")}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {status === "ready" ? (
                  <div className="space-y-2">
                    <div className="flex justify-between text-sm">
                      <span className="text-muted-foreground">{t("home.fileName")}</span>
                      <span
                        className="font-medium truncate ml-2 max-w-[180px]"
                        title={fileName}
                      >
                        {fileName}
                      </span>
                    </div>
                    <Separator />
                    <div className="flex justify-between text-sm">
                      <span className="text-muted-foreground">{t("home.fileSize")}</span>
                      <span className="font-medium">
                        {formatFileSize(fileSize)}
                      </span>
                    </div>
                    <Separator />
                    <div className="flex justify-between text-sm">
                      <span className="text-muted-foreground">{t("home.format")}</span>
                      <Badge variant="secondary" className="text-xs">
                        {fileExt.toUpperCase()}
                      </Badge>
                    </div>
                    <Separator />
                    <div className="flex justify-between text-sm">
                      <span className="text-muted-foreground">{t("home.type")}</span>
                      <Badge
                        variant={is2DFile ? "outline" : isDocFile ? "default" : isImageFile ? "default" : isVideoFile ? "default" : "secondary"}
                        className="text-xs"
                      >
                        {isPdfFile ? (
                          <span className="flex items-center gap-1">
                            <FileType className="w-3 h-3" />
                            {t("home.typePdf")}
                          </span>
                        ) : isWordFile ? (
                          <span className="flex items-center gap-1">
                            <FileType className="w-3 h-3" />
                            {t("home.typeWord")}
                          </span>
                        ) : isExcelFile ? (
                          <span className="flex items-center gap-1">
                            <Layers className="w-3 h-3" />
                            {t("home.typeExcel")}
                          </span>
                        ) : isPptFile ? (
                          <span className="flex items-center gap-1">
                            <FileType className="w-3 h-3" />
                            PowerPoint
                          </span>
                        ) : isVideoFile ? (
                          <span className="flex items-center gap-1">
                            {t("home.typeVideo")}
                          </span>
                        ) : isImageFile ? (
                          <span className="flex items-center gap-1">
                            {t("home.typeImage")}
                          </span>
                        ) : is2DFile ? (
                          <span className="flex items-center gap-1">
                            <FileType className="w-3 h-3" />
                            {t("home.typeCad")}
                          </span>
                        ) : isEmailFile ? (
                          <span className="flex items-center gap-1">
                            <FileType className="w-3 h-3" />
                            {t("home.typeEmail")}
                          </span>
                        ) : isMarkdownFile ? (
                          <span className="flex items-center gap-1">
                            <FileType className="w-3 h-3" />
                            {t("home.typeMarkdown")}
                          </span>
                        ) : isCodeFile ? (
                          <span className="flex items-center gap-1">
                            <FileType className="w-3 h-3" />
                            {t("home.typeCode")}
                          </span>
                        ) : (
                          <span className="flex items-center gap-1">
                            <Layers className="w-3 h-3" />
                            {t("home.type3d")}
                          </span>
                        )}
                      </Badge>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {fileSize ? formatFileSize(fileSize) : t("home.viewerLoading")}
                  </p>
                )}
              </CardContent>
            </Card>}

            {/* Save & Share Actions (logged-in approved users) */}
            {status === "ready" && isLoggedIn && isApproved && !savedFileId && currentFileObj && viewerMode !== "email" && (
              <div className="space-y-2">
                <Button
                  variant="outline"
                  className="w-full gap-2"
                  onClick={async () => {
                    if (!currentFileObj || !emailUser) return;
                    if (currentFileObj.size > 100 * 1024 * 1024) {
                      toast.error(t("home.fileTooLarge"));
                      return;
                    }
                    setIsSaving(true);
                    setUploadProgress(null);
                    const abortController = new AbortController();
                    uploadAbortRef.current = abortController;
                    try {
                      const ext = currentFileObj.name.split(".").pop()?.toLowerCase() || "";
                      const getCategory = (e: string) => {
                        if (["stp","step","stl"].includes(e)) return "3d";
                        if (["dxf","dwg"].includes(e)) return "cad";
                        if (["jpg","jpeg","png","gif"].includes(e)) return "image";
                        if (["mp4","mov","webm","avi","mkv","m4v","3gp"].includes(e)) return "video";
                        return "document";
                      };
                      const result = await chunkedUpload(
                        currentFileObj,
                        emailUser.id,
                        getCategory(ext),
                        (progress) => setUploadProgress(progress),
                        abortController.signal
                      );
                      if (result.cancelled) {
                        toast.info(t("home.uploadCancelled"));
                        setUploadProgress(null);
                        return;
                      }
                      if (!result.success) {
                        throw new Error(result.error || t("home.uploadFailed"));
                      }
                      setSavedFileId(result.file.id);
                      if (viewerMode === "archive" && result.file.s3Url) {
                        setArchiveS3Url(result.file.s3Url);
                      }
                      refetchQuota();
                      setUploadProgress(null);
                      toast.success(t("home.fileSaved"));

                      // Auto-capture thumbnail from preview area
                      const isImageFile = ["jpg","jpeg","png","gif","webp","bmp"].includes(ext);
                      const isVideoFile = ["mp4","mov","webm","avi","mkv","m4v","3gp"].includes(ext);
                      if (isVideoFile) {
                        try {
                          let thumbBase64: string | null = null;
                          if (videoViewerRef.current) {
                            thumbBase64 = await videoViewerRef.current.captureFrame();
                          }
                          if (!thumbBase64 && currentFileObj) {
                            thumbBase64 = await captureVideoThumbnail(currentFileObj);
                          }
                          if (thumbBase64) {
                            await uploadThumbnailMut.mutateAsync({
                              fileId: result.file.id,
                              thumbnailBase64: thumbBase64,
                            });
                            toast.success(t("home.videoThumbGenerated"));
                          }
                        } catch (thumbErr) {
                          console.warn("Video thumbnail generation failed:", thumbErr);
                        }
                      } else if (!isImageFile) {
                        try {
                          const waitMs = viewerMode === "2d-dwg" ? 5000 : 2000;
                          await new Promise(r => setTimeout(r, waitMs));
                          const thumbBase64 = await captureThumbFromViewer();
                          if (thumbBase64) {
                            await uploadThumbnailMut.mutateAsync({
                              fileId: result.file.id,
                              thumbnailBase64: thumbBase64,
                            });
                          }
                        } catch (thumbErr) {
                          console.warn("Thumbnail generation failed:", thumbErr);
                        }
                      }
                    } catch (err: any) {
                      if (err.name === "AbortError") {
                        toast.info(t("home.uploadCancelled"));
                      } else {
                        toast.error(uiError(err.message) || t("home.saveFailed"));
                      }
                      setUploadProgress(null);
                    } finally {
                      setIsSaving(false);
                      uploadAbortRef.current = null;
                    }
                  }}
                  disabled={isSaving}
                >
                  <Save className="w-4 h-4" />
                  {isSaving
                    ? uploadProgress
                      ? uploadProgress.phase === "compressing"
                        ? t("home.compressingImage")
                        : uploadProgress.phase === "completing"
                          ? t("home.completingUpload")
                          : uploadProgress.phase === "waiting"
                            ? t("home.waiting")
                            : uploadProgress.phase === "resuming"
                              ? t("home.resumingUpload")
                              : `${t("home.uploading")} ${uploadProgress.percent}%`
                      : t("home.saving")
                    : t("home.saveToFiles")}
                </Button>
                {isSaving && uploadProgress && uploadProgress.phase === "resuming" && (
                  <div className="mt-2 p-3 bg-blue-50 border border-blue-200 rounded-lg">
                    <div className="flex items-center gap-2 text-blue-700 text-sm">
                      <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                      </svg>
                      <span>{language === "zh" && uploadProgress.waitMessage || t("home.resumeUpload") + " " + uploadProgress.uploadedChunks + "/" + uploadProgress.totalChunks}</span>
                    </div>
                  </div>
                )}
                {isSaving && uploadProgress && uploadProgress.phase === "uploading" && (
                  <div className="space-y-1">
                    <Progress value={uploadProgress.percent} className="h-2" />
                    <div className="flex justify-between text-[11px] text-muted-foreground">
                      <span>{uploadProgress.uploadedChunks}/{uploadProgress.totalChunks} {t("home.chunk")}</span>
                      <span>{uploadProgress.speed || ""}</span>
                    </div>
                  </div>
                )}
                {isSaving && uploadProgress && uploadProgress.phase === "waiting" && (
                  <div className="mt-2 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-amber-700 text-sm">
                        <svg className="w-4 h-4 animate-pulse flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                          <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                        </svg>
                        <span>{language === "zh" && uploadProgress.waitMessage || t("home.serverBusy") + " " + (uploadProgress.waitSeconds ?? "")}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          uploadAbortRef.current?.abort();
                        }}
                        className="px-2 py-1 text-xs font-medium text-red-600 hover:text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded transition-colors flex-shrink-0"
                      >
                        {t("home.cancelUpload")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}


            {/* My files link */}
            {isLoggedIn && isApproved && (
              <Button asChild variant="outline" className="w-full gap-2">
                <Link href="/profile">
                  <FolderOpen className="w-4 h-4" />
                  {t("home.myFiles")}
                </Link>
              </Button>
            )}

            {/* PDF Info */}
            {status === "ready" && viewerMode === "pdf" && (
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm font-medium flex items-center gap-2">
                    <FileType className="w-4 h-4" />
                    {t("home.pdfInfo")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {pdfInfo && (
                    <>
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">{t("home.pages")}</span>
                        <span className="font-medium">{pdfInfo.pages}</span>
                      </div>
                      <Separator />
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">{t("home.pageSize")}</span>
                        <span className="font-medium">{pdfInfo.width} × {pdfInfo.height} pt</span>
                      </div>
                      {pdfInfo.title && (
                        <>
                          <Separator />
                          <div className="flex justify-between text-sm">
                            <span className="text-muted-foreground">{t("home.title")}</span>
                            <span className="font-medium truncate ml-2 max-w-[150px]" title={pdfInfo.title}>{pdfInfo.title}</span>
                          </div>
                        </>
                      )}
                      {pdfInfo.author && (
                        <>
                          <Separator />
                          <div className="flex justify-between text-sm">
                            <span className="text-muted-foreground">{t("home.author")}</span>
                            <span className="font-medium">{pdfInfo.author}</span>
                          </div>
                        </>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            )}

            {/* Word Info */}
            {status === "ready" && viewerMode === "word" && (
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm font-medium flex items-center gap-2">
                    <FileType className="w-4 h-4" />
                    {t("home.wordInfo")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {wordInfo && (
                    <>
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">{t("home.paragraphs")}</span>
                        <span className="font-medium">{wordInfo.paragraphs}</span>
                      </div>
                      <Separator />
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">{t("home.images")}</span>
                        <span className="font-medium">{wordInfo.images}</span>
                      </div>
                      <Separator />
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">{t("home.tables")}</span>
                        <span className="font-medium">{wordInfo.tables}</span>
                      </div>
                    </>
                  )}
                </CardContent>
              </Card>
            )}

            {/* Excel Info */}
            {status === "ready" && viewerMode === "excel" && (
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm font-medium flex items-center gap-2">
                    <Layers className="w-4 h-4" />
                    {t("home.excelInfo")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {excelInfo && (
                    <>
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">{t("home.sheets")}</span>
                        <span className="font-medium">{excelInfo.sheets}</span>
                      </div>
                      <Separator />
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">{t("home.rows")}</span>
                        <span className="font-medium">{excelInfo.rows}</span>
                      </div>
                      <Separator />
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">{t("home.cols")}</span>
                        <span className="font-medium">{excelInfo.cols}</span>
                      </div>
                      {excelInfo.sheetNames.length > 1 && (
                        <>
                          <Separator />
                          <div className="text-sm">
                            <span className="text-muted-foreground">{t("home.sheetNames")}</span>
                            <div className="mt-1 flex flex-wrap gap-1">
                              {excelInfo.sheetNames.map((name) => (
                                <Badge key={name} variant="outline" className="text-xs">{name}</Badge>
                              ))}
                            </div>
                          </div>
                        </>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            )}

            {/* Video Info */}
            {status === "ready" && viewerMode === "video" && (
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm font-medium flex items-center gap-2">
                    <Info className="w-4 h-4" />
                    {t("home.videoInfo")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {videoInfo && (
                    <>
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">{t("home.resolution")}</span>
                        <span className="font-medium">
                          {videoInfo.width} × {videoInfo.height}
                        </span>
                      </div>
                      <Separator />
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">{t("home.duration")}</span>
                        <span className="font-medium">
                          {Math.floor(videoInfo.duration / 60)}:{Math.floor(videoInfo.duration % 60).toString().padStart(2, '0')}
                        </span>
                      </div>
                      <Separator />
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">{t("home.aspectRatio")}</span>
                        <span className="font-medium">
                          {(videoInfo.width / videoInfo.height).toFixed(2)}
                        </span>
                      </div>
                      <Separator />
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">{t("home.qualityLabel")}</span>
                        <span className="font-medium">
                          {videoInfo.height >= 2160 ? '4K' : videoInfo.height >= 1080 ? '1080p' : videoInfo.height >= 720 ? '720p' : videoInfo.height >= 480 ? '480p' : `${videoInfo.height}p`}
                        </span>
                      </div>
                    </>
                  )}
                </CardContent>
              </Card>
            )}

            {isLoggedIn && isApproved && quota && <StorageQuota quota={quota} />}

            {/* Share button (after save) */}
            {savedFileId && !shareLink && (
              <Button
                variant="outline"
                className="w-full gap-2"
                onClick={async () => {
                  try {
                    const result = await toggleShareMut.mutateAsync({ fileId: savedFileId, enabled: true });
                    const link = `${window.location.origin}/share/${result.file.shareToken}`;
                    setShareLink(link);
                    toast.success(t("home.shareGenerated"));
                  } catch (err: any) {
                    toast.error(uiError(err.message) || t("home.shareFailed"));
                  }
                }}
              >
                <Share2 className="w-4 h-4" />
                {t("home.generateShare")}
              </Button>
            )}

            {/* Share link display */}
            {shareLink && (
              <Card className="border-primary/30 bg-primary/5">
                <CardContent className="pt-3 pb-3 space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium text-primary">
                    <Share2 className="w-4 h-4" />
                    {t("home.shareLink")}
                  </div>
                  <div className="flex gap-2">
                    <input
                      readOnly
                      value={shareLink}
                      className="min-w-0 flex-1 text-xs bg-background border rounded px-2 py-1.5 truncate"
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      className="shrink-0 gap-1"
                      onClick={() => {
                        navigator.clipboard.writeText(shareLink);
                        setLinkCopied(true);
                        toast.success(t("home.linkCopied"));
                        setTimeout(() => setLinkCopied(false), 2000);
                      }}
                    >
                      {linkCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {linkCopied ? t("home.copied") : t("home.copy")}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Help Guide Link */}
            <Button asChild variant="outline" className="w-full gap-2 text-muted-foreground hover:text-foreground">
              <Link href="/help">
                <HelpCircle className="w-4 h-4" />
                {t("home.help")}
              </Link>
            </Button>
          </div>
        </div>
        <section className="mt-10 border-t pt-8" aria-labelledby="cloudparts-seo-title">
          <div className="grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
            <div>
              <h2 id="cloudparts-seo-title" className="text-xl font-semibold tracking-tight text-slate-950">
                {t("home.seoTitle")}
              </h2>
              <p className="mt-3 text-sm leading-6 text-slate-600">
                {t("home.seoBody")}
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border bg-white p-4">
                <h3 className="text-sm font-medium text-slate-950">{t("home.supportedFormats")}</h3>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  STP, STEP, STL, OBJ, 3MF, IGS, DWG, DXF, PDF, DOCX, XLSX, PPTX, PPT, CSV, ZIP, RAR, 7Z.
                </p>
              </div>
              <div className="rounded-lg border bg-white p-4">
                <h3 className="text-sm font-medium text-slate-950">{t("home.scenarios")}</h3>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  {t("home.scenariosBody")}
                </p>
              </div>
              <div className="rounded-lg border bg-white p-4">
                <h3 className="text-sm font-medium text-slate-950">{t("home.value")}</h3>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  {t("home.valueBody")}
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
