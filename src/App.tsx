import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { ConfirmHost, confirmDialog as askConfirm } from "./components/ConfirmDialog";
import { TitleBar } from "./shell/TitleBar";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { AboutContent, EngineCard, GuideContent, HomeToolBoard, RecentFiles, type RecentFile, QuickStartPicker, SettingsContent, ToolGrid, WelcomeGuide, type UiFont, type UiSize } from "./components/ProductUi";
import { BRAND } from "./brand";
import { QualityNotices, normalizeNotices, type QualityNoticeItem } from "./components/QualityNotice";
import { BatchQueue } from "./components/BatchQueue";
import { cancelConversion, isCancelled, listenConvertProgress } from "./components/convertProgress";
import { tryPdfPassword, useBatchPasswordDialog } from "./components/BatchPassword";
import { DEFAULT_ENGINE_PREFERENCES, normalizePreferences, parseUnsupported, planFor, type EnginePreferences, type EngineStatus } from "./engines";
import { InstallWizard } from "./engine-wizard/InstallWizard";
import { OPEN_EVENT, fakeEngineStatus, openEngineWizard } from "./engine-wizard/bus";
import { GROUP_COPY, TOOLS, type ToolId, type ViewId } from "./product";
import { PdfReader, type ReaderStatus } from "./reader/PdfReader";
import { DocShell, type DocMode } from "./shell/DocShell";
import { ConvertPanel, type DocConversionRecord } from "./shell/ConvertPanel";
import { DEFAULT_STAMP, stampIsEmpty, type StampOptions } from "./stamp/StampSettings";
import { commandResult, engineSuffix, PER_FILE, runPerFileTool, TO_PDF_TOOLS, type CommandResult, type CompressLevel, type ConvertResult, type ToolOptions } from "./tools/perFile";
import { needsToolPassword, ToolSettings } from "./tools/ToolSettings";
import { PageManager, type ComposeRequest } from "./reader/PageManager";
import { DefaultAppSetting } from "./reader/DefaultAppSetting";
import { openLocalPdf, PasswordCancelled, RenderQueue } from "./reader/pdfjs";
import { GROUP_ICONS, Icon, TOOL_ICONS } from "./icons/Icon";
import "./theme/fonts.css";
import "./theme/tokens.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/home.css";
import "./styles/workspace.css";
import "./styles/pages.css";
import "./styles/document.css";
import "./styles/edit.css";
import "./styles/convert.css";
import "./styles/titlebar.css";
import "./reader/reader.css";

type JobStatus = "waiting" | "running" | "paused" | "completed" | "failed" | "cancelled" | "skipped";
type Job = {
  id: number;
  name: string;
  path: string;
  kind: string;
  status: JobStatus;
  progress: number;
  detail: string;
  output?: string;
  toolId?: ToolId;
  notices?: QualityNoticeItem[];
  /** PDF 页数：异步读取，undefined = 还没读，null = 读不出 */
  pages?: number | null;
  /** 加密 PDF：需要先输入密码 */
  locked?: boolean;
  password?: string;
  startedAt?: number;
  duration?: number;
  engine?: string;
  /** 阶段补充说明（如 Office 首次启动需要较久） */
  hint?: string;
  /** 已收到后端真实进度（不再用估算进度） */
  realProgress?: boolean;
};
type HistoryEntry = { id: number; source: string; time: string; output?: string; error?: string; skipped?: boolean; notices?: QualityNoticeItem[]; tool?: string; engine?: string; pages?: number; duration?: number };
type LocalFile = { path: string; size: number };
type ToastMessage = { id: number; kind: "success" | "error"; title: string; detail: string; path: string; notices?: QualityNoticeItem[]; engineHelp?: boolean };
type AppSettings = {
  outputFolder: string;
  libreOfficeOverride: string;
  tempDirectory: string;
  namingRule: string;
  conflictPolicy: "rename" | "overwrite" | "skip";
  ocrConfidence: number;
  imageDpi: number;
  autoOpenResult: boolean;
  enginePreferences: EnginePreferences;
  keepHistory: boolean;
  uiSize: UiSize;
  uiFont: UiFont;
};

const STORAGE_KEY = "fnt.queue.v2";
const HISTORY_KEY = "fnt.history.v1";
const GUIDE_KEY = "fnt.guide.seen.v3";
const SETTINGS_KEY = "docbox.settings.v1";
const SIDEBAR_KEY = "docbox.sidebar.collapsed.v1";
const RECENT_KEY = "docbox.recent.v1";
const MAX_RECENT = 5;
/** 同时打开的文档上限：阅读器只保留当前标签的 PDF.js 文档，关闭或切换标签即释放。 */
const MAX_DOC_TABS = 8;
type HistoryFilterId = "all" | "notice" | "failed" | "today";
const HISTORY_FILTERS: { id: HistoryFilterId; label: string; test: (entry: HistoryEntry) => boolean }[] = [
  { id: "all", label: "全部", test: () => true },
  { id: "notice", label: "有质量提示", test: (entry) => Boolean(entry.notices?.length) },
  { id: "failed", label: "失败或跳过", test: (entry) => Boolean(entry.error || entry.skipped) },
  { id: "today", label: "今天", test: (entry) => new Date(entry.time).toDateString() === new Date().toDateString() },
];
function formatDuration(ms: number) {
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)} 秒` : `${Math.floor(ms / 60_000)} 分 ${Math.round((ms % 60_000) / 1000)} 秒`;
}
function greeting() {
  const hour = new Date().getHours();
  return hour < 6 ? "夜深了" : hour < 11 ? "早上好" : hour < 13 ? "中午好" : hour < 18 ? "下午好" : "晚上好";
}
function historyTime(time: string) {
  const date = new Date(time);
  return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : `${date.getMonth() + 1}月${date.getDate()}日`;
}
function readRecent(): RecentFile[] {
  try { const list = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); return Array.isArray(list) ? list.filter((item) => item && typeof item.path === "string").slice(0, MAX_RECENT) : []; } catch { return []; }
}
const IS_TAURI = "__TAURI_INTERNALS__" in window;
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"]);
const OFFICE_EXTENSIONS = new Set(["doc", "docx", "ppt", "pptx", "xls", "xlsx", "csv", "html", "htm"]);
const TO_PDF_EXTENSIONS = new Set(["pdf", "txt", "md", "markdown", ...IMAGE_EXTENSIONS, ...OFFICE_EXTENSIONS]);
const STATUS_LABEL: Record<JobStatus, string> = {
  waiting: "等待中",
  running: "处理中",
  paused: "已暂停",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  skipped: "已跳过",
};

function jobStatusText(job: Job) {
  if (job.status === "running") return `处理中 ${job.progress}%`;
  if (job.status === "waiting") return "等待处理";
  if (job.status === "paused") return `已暂停 ${job.progress}%`;
  if (job.status === "completed") return "处理完成";
  if (job.status === "failed") return "处理失败";
  if (job.status === "skipped") return "已跳过";
  return "已取消";
}

function loadJobs(): Job[] {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved ? (JSON.parse(saved) as Job[]) : [];
  } catch {
    return [];
  }
}

function loadHistory(): HistoryEntry[] {
  try {
    const saved = localStorage.getItem(HISTORY_KEY);
    return saved ? (JSON.parse(saved) as HistoryEntry[]) : [];
  } catch {
    return [];
  }
}

const DEFAULT_SETTINGS: AppSettings = {
  outputFolder: "",
  libreOfficeOverride: "",
  tempDirectory: "",
  namingRule: "{name}",
  conflictPolicy: "rename",
  ocrConfidence: 80,
  imageDpi: 150,
  autoOpenResult: true,
  enginePreferences: DEFAULT_ENGINE_PREFERENCES,
  keepHistory: true,
  uiSize: "normal",
  uiFont: "round",
};

function loadSettings(): AppSettings {
  try {
    const saved = localStorage.getItem(SETTINGS_KEY);
    const merged = saved ? { ...DEFAULT_SETTINGS, ...(JSON.parse(saved) as Partial<AppSettings>) } : DEFAULT_SETTINGS;
    return { ...merged, enginePreferences: normalizePreferences(merged.enginePreferences) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function fileName(path: string) {
  return path.split(/[\\/]/).pop() ?? path;
}

function isImage(path: string) {
  return IMAGE_EXTENSIONS.has(path.split(".").pop()?.toLowerCase() ?? "");
}

function isPdf(path: string) {
  return path.toLowerCase().endsWith(".pdf");
}

function extension(path: string) {
  return path.split(".").pop()?.toLowerCase() ?? "";
}

function jobKind(path: string) {
  if (isImage(path)) return "图片 → PDF";
  if (isPdf(path)) return "PDF 工具 / 合并";
  if (TO_PDF_EXTENSIONS.has(extension(path))) return `${extension(path).toUpperCase()} → PDF`;
  return "暂不支持的格式";
}

function toolMatchesPath(toolId: ToolId, path: string) {
  const suffix = extension(path);
  if (["mixed-pdf", "batch-pdf"].includes(toolId)) return TO_PDF_EXTENSIONS.has(suffix);
  if (toolId === "word-pdf") return ["doc", "docx"].includes(suffix);
  if (toolId === "ppt-pdf") return ["ppt", "pptx"].includes(suffix);
  if (toolId === "sheet-pdf") return ["xls", "xlsx", "csv"].includes(suffix);
  if (toolId === "text-pdf") return ["txt", "md", "markdown"].includes(suffix);
  if (toolId === "html-pdf") return ["html", "htm"].includes(suffix);
  if (["images-pdf", "scan-pdf"].includes(toolId)) return isImage(path);
  if (toolId.startsWith("ocr-")) return isPdf(path) || isImage(path);
  return isPdf(path);
}

const INITIAL_JOBS = loadJobs();
const INITIAL_HISTORY = loadHistory();
const INITIAL_SETTINGS = loadSettings();

function FilePreview({ path, onOpenInReader }: { path?: string; onOpenInReader?: (path: string) => void }) {
  const [content, setContent] = useState("");
  const [error, setError] = useState("");
  const suffix = path ? extension(path) : "";
  const textType = ["txt", "md", "markdown", "csv", "html", "htm", "json", "log"].includes(suffix);

  useEffect(() => {
    setContent("");
    setError("");
    if (!path || !textType) return;
    if (!IS_TAURI) {
      setError("浏览器演示环境不读取本机文件；桌面版可正常预览。");
      return;
    }
    invoke<string>("read_preview_text", { path }).then(setContent).catch((reason) => setError(String(reason)));
  }, [path, textType]);

  if (!path) return <div className="file-preview placeholder">转换结果将在这里预览。</div>;
  if (!IS_TAURI) return <div className="file-preview placeholder">浏览器演示环境不读取本机文件；桌面版可正常预览。</div>;
  const source = convertFileSrc(path);
  if (IMAGE_EXTENSIONS.has(suffix)) return <div className="file-preview"><img src={source} alt={fileName(path)} /></div>;
  if (suffix === "pdf") return <div className="file-preview pdf"><PdfReader key={path} path={path} compact onOpenInReader={onOpenInReader} /></div>;
  if (textType) return <div className="file-preview text"><pre>{error || content || "正在读取文本…"}</pre></div>;
  if (["mp3", "wav", "m4a", "ogg"].includes(suffix)) return <div className="file-preview media"><audio controls src={source}>当前系统无法预览此音频格式。</audio></div>;
  if (["mp4", "webm", "mov", "mkv"].includes(suffix)) return <div className="file-preview media"><video controls src={source}>当前系统无法预览此视频格式。</video></div>;
  return <div className="file-preview placeholder">该结果格式暂不提供内嵌预览，可使用“打开结果”。</div>;
}


const ENGINE_CACHE_KEY = "docbox.engines.v1";
const probeQueue = new RenderQueue(1);
function parentFolder(path: string) {
  const index = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return index > 0 ? path.slice(0, index) : path;
}
const ENGINE_NOTE_SAMPLES: { extension: string; title: string; tools: ToolId[] }[] = [
  { extension: "docx", title: "Word（DOCX）", tools: ["mixed-pdf", "batch-pdf", "word-pdf"] },
  { extension: "doc", title: "Word 旧格式（DOC）", tools: ["word-pdf"] },
  { extension: "xlsx", title: "Excel / CSV", tools: ["mixed-pdf", "batch-pdf", "sheet-pdf"] },
  { extension: "xls", title: "Excel 旧格式（XLS）", tools: ["sheet-pdf"] },
  { extension: "pptx", title: "PowerPoint", tools: ["mixed-pdf", "batch-pdf", "ppt-pdf"] },
];

function loadCachedEngineStatus(): EngineStatus | null {
  try {
    const saved = localStorage.getItem(ENGINE_CACHE_KEY);
    const parsed = saved ? (JSON.parse(saved) as EngineStatus) : null;
    return parsed && parsed.engines && parsed.categories ? parsed : null;
  } catch {
    return null;
  }
}

export default function App() {
  const [jobs, setJobs] = useState<Job[]>(INITIAL_JOBS);
  const [history, setHistory] = useState<HistoryEntry[]>(INITIAL_HISTORY);
  const [view, setView] = useState<ViewId>("home");
  const [activeToolId, setActiveToolId] = useState<ToolId>("mixed-pdf");
  const [showWelcome, setShowWelcome] = useState(() => localStorage.getItem(GUIDE_KEY) !== "1");
  const [showEngineWizard, setShowEngineWizard] = useState(false);
  const [showQuickPicker, setShowQuickPicker] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem(SIDEBAR_KEY) === "1");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [readerPath, setReaderPath] = useState<string | null>(null);
  const [docTabs, setDocTabs] = useState<string[]>([]);
  const docTabsRef = useRef<string[]>([]);
  const [batchPasswordDialog, askBatchPassword] = useBatchPasswordDialog();
  /** 正在运行的后端任务：jobId → 对应的队列任务（多文件合成一个 PDF 时为多个） */
  const progressTargetsRef = useRef(new Map<string, number[]>());
  const [docMode, setDocMode] = useState<DocMode>("read");
  const [docStatus, setDocStatus] = useState<ReaderStatus | null>(null);
  const [docToolsHost, setDocToolsHost] = useState<HTMLDivElement | null>(null);
  const [recentFiles, setRecentFiles] = useState<RecentFile[]>(readRecent);
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyFilter, setHistoryFilter] = useState<HistoryFilterId>("all");
  const [historyId, setHistoryId] = useState<number | null>(null);
  const viewRef = useRef<ViewId>("home");
  const dropHandlerRef = useRef<((paths: string[]) => void) | null>(null);
  const registerDrop = useCallback((handler: ((paths: string[]) => void) | null) => { dropHandlerRef.current = handler; }, []);
  const [selectedId, setSelectedId] = useState<number | null>(INITIAL_JOBS[0]?.id ?? null);
  const [pagesPerFile, setPagesPerFile] = useState(1);
  const [imageDpi, setImageDpi] = useState(INITIAL_SETTINGS.imageDpi);
  const [ocrConfidence, setOcrConfidence] = useState(INITIAL_SETTINGS.ocrConfidence);
  const [stampOptions, setStampOptions] = useState<StampOptions>(DEFAULT_STAMP);
  const [compressLevel, setCompressLevel] = useState<CompressLevel>("balanced");
  const [compressGrayscale, setCompressGrayscale] = useState(false);
  const [wordMode, setWordMode] = useState<"layout" | "text">("layout");
  const [wordOcr, setWordOcr] = useState(true);
  const [ocrMergeLines, setOcrMergeLines] = useState(false);
  const [outputFolder, setOutputFolder] = useState(INITIAL_SETTINGS.outputFolder);
  const [libreOfficeOverride, setLibreOfficeOverride] = useState(INITIAL_SETTINGS.libreOfficeOverride);
  const [tempDirectory, setTempDirectory] = useState(INITIAL_SETTINGS.tempDirectory);
  const [namingRule, setNamingRule] = useState(INITIAL_SETTINGS.namingRule);
  const [conflictPolicy, setConflictPolicy] = useState<"rename" | "overwrite" | "skip">(INITIAL_SETTINGS.conflictPolicy);
  const [autoOpenResult, setAutoOpenResult] = useState(INITIAL_SETTINGS.autoOpenResult);
  const [enginePreferences, setEnginePreferences] = useState<EnginePreferences>(INITIAL_SETTINGS.enginePreferences);
  const [keepHistory, setKeepHistory] = useState(INITIAL_SETTINGS.keepHistory);
  const [uiSize, setUiSize] = useState<UiSize>(INITIAL_SETTINGS.uiSize);
  const [uiFont, setUiFont] = useState<UiFont>(INITIAL_SETTINGS.uiFont);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [batchStatus, setBatchStatus] = useState<"idle" | "running" | "paused" | "cancelled">("idle");
  const pauseRef = useRef(false);
  const cancelRef = useRef(false);
  const jobsRef = useRef(jobs);
  const activeToolIdRef = useRef(activeToolId);
  const terminalSignaturesRef = useRef(new Map(
    INITIAL_JOBS
      .filter((job) => job.status === "completed" || job.status === "failed")
      .map((job) => [job.id, `${job.status}|${job.output ?? ""}|${job.detail}`]),
  ));
  const revealedOutputsRef = useRef(new Set(INITIAL_JOBS.flatMap((job) => job.output ? [job.output] : [])));
  const pendingRevealRef = useRef(new Set<string>());
  const [password, setPassword] = useState("");
  const toolOptions: ToolOptions = { pagesPerFile, imageDpi, ocrConfidence, stampOptions, compressLevel, compressGrayscale, wordMode, wordOcr, ocrMergeLines, namingRule, conflictPolicy, password };
  /** 工具设置栏（工具页与文档右栏共用）改动的写回。 */
  const setToolOptions = (patch: Partial<ToolOptions>) => {
    if (patch.pagesPerFile !== undefined) setPagesPerFile(patch.pagesPerFile);
    if (patch.imageDpi !== undefined) setImageDpi(patch.imageDpi);
    if (patch.ocrConfidence !== undefined) setOcrConfidence(patch.ocrConfidence);
    if (patch.stampOptions !== undefined) setStampOptions(patch.stampOptions);
    if (patch.compressLevel !== undefined) setCompressLevel(patch.compressLevel);
    if (patch.compressGrayscale !== undefined) setCompressGrayscale(patch.compressGrayscale);
    if (patch.wordMode !== undefined) setWordMode(patch.wordMode);
    if (patch.wordOcr !== undefined) setWordOcr(patch.wordOcr);
    if (patch.ocrMergeLines !== undefined) setOcrMergeLines(patch.ocrMergeLines);
    if (patch.namingRule !== undefined) setNamingRule(patch.namingRule);
    if (patch.conflictPolicy !== undefined) setConflictPolicy(patch.conflictPolicy);
    if (patch.password !== undefined) setPassword(patch.password);
  };
  const [engineStatus, setEngineStatus] = useState<EngineStatus | null | undefined>(() => loadCachedEngineStatus());
  const [engineDetecting, setEngineDetecting] = useState(false);
  const [engineError, setEngineError] = useState<string | null>(null);
  const engineStatusRef = useRef(engineStatus);
  const enginePreferencesRef = useRef(enginePreferences);
  const presentationReady = Boolean(engineStatus && planFor("pptx", engineStatus, enginePreferences)?.supported);
  const activeTool = TOOLS.find((tool) => tool.id === activeToolId) ?? TOOLS[0];
  const selectedJob = jobs.find((job) => job.id === selectedId);
  const activeToolJobs = useMemo(() => jobs.filter((job) => job.toolId ? job.toolId === activeToolId : toolMatchesPath(activeToolId, job.path)), [activeToolId, jobs]);
  const activeInputJobs = useMemo(() => activeToolJobs.filter((job) => toolMatchesPath(activeToolId, job.path)), [activeToolId, activeToolJobs]);
  const imageJobs = useMemo(() => activeInputJobs.filter((job) => isImage(job.path)), [activeInputJobs]);
  const pdfJobs = useMemo(() => activeInputJobs.filter((job) => isPdf(job.path)), [activeInputJobs]);
  const completedCount = useMemo(() => jobs.filter((job) => job.status === "completed").length, [jobs]);
  const toPdfJobs = useMemo(() => activeInputJobs.filter((job) => TO_PDF_EXTENSIONS.has(extension(job.path))), [activeInputJobs]);
  const activeProgress = activeInputJobs.length === 0 ? 0 : Math.round(activeInputJobs.reduce((sum, job) => sum + job.progress, 0) / activeInputJobs.length);
  const hasRunningJobs = jobs.some((job) => job.status === "running");
  const waitingCount = jobs.filter((job) => job.status === "waiting" || job.status === "paused").length;
  const failedCount = jobs.filter((job) => job.status === "failed" || job.status === "cancelled").length;
  const processingCount = jobs.filter((job) => job.status === "running").length;
  const queueProgress = jobs.length === 0 ? 0 : Math.round(jobs.reduce((sum, job) => sum + job.progress, 0) / jobs.length);
  const isPerFile = Boolean(PER_FILE[activeToolId]);
  /** 逐文件工具本次会处理的文件：等待中、格式相符、加密文件已输入密码（解密工具用设置里的密码）。 */
  const runnableJobs = useMemo(() => activeInputJobs.filter((job) => (job.status === "waiting" || job.status === "paused") && (!job.locked || job.password || activeToolId === "decrypt-pdf")), [activeInputJobs, activeToolId]);
  const canRunActiveTool = isPerFile ? runnableJobs.length > 0 : activeTool.requirement === "image"
    ? imageJobs.length > 0
    : activeTool.requirement === "pdf"
      ? Boolean(selectedJob && toolMatchesPath(activeToolId, selectedJob.path))
      : activeTool.requirement === "ocr"
        ? Boolean(selectedJob && toolMatchesPath(activeToolId, selectedJob.path))
        : activeInputJobs.length > 0;

  useEffect(() => {
    // 密码只留在内存里，不写入本机存储
    localStorage.setItem(STORAGE_KEY, JSON.stringify(jobs.map(({ password: _password, ...rest }) => rest)));
    jobsRef.current = jobs;
  }, [jobs]);

  useEffect(() => {
    activeToolIdRef.current = activeToolId;
  }, [activeToolId]);

  useEffect(() => { viewRef.current = view; }, [view]);

  // 通过文件关联 / 命令行参数启动，或已运行时双击其他 PDF（单实例转发）：直接打开到阅读器
  useEffect(() => {
    if (!IS_TAURI) return;
    invoke<string | null>("take_launch_file").then((path) => { if (path) { openDoc(path); setView("reader"); setShowWelcome(false); } }).catch(() => undefined);
    let dispose: (() => void) | undefined;
    listen<string>("open-pdf", (event) => { openDoc(event.payload); setPreviewOpen(false); setView("reader"); }).then((unlisten) => { dispose = unlisten; });
    return () => dispose?.();
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(".main-content")?.scrollTo({ top: 0, behavior: "auto" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [view, activeToolId]);

  useEffect(() => {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 500)));
  }, [history]);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      outputFolder,
      libreOfficeOverride,
      tempDirectory,
      namingRule,
      conflictPolicy,
      ocrConfidence,
      imageDpi,
      autoOpenResult,
      enginePreferences,
      keepHistory,
      uiSize,
      uiFont,
    } satisfies AppSettings));
  }, [keepHistory, uiSize, uiFont, autoOpenResult, conflictPolicy, enginePreferences, imageDpi, libreOfficeOverride, namingRule, ocrConfidence, outputFolder, tempDirectory]);

  useEffect(() => {
    engineStatusRef.current = engineStatus;
    enginePreferencesRef.current = enginePreferences;
  }, [engineStatus, enginePreferences]);

  // 页数：添加文件后在后台逐个读取（不阻塞添加）；加密文件标记为“需要密码”，不弹窗
  const probingRef = useRef(new Set<number>());
  useEffect(() => {
    if (!IS_TAURI) return;
    for (const job of jobs) {
      if (!isPdf(job.path) || job.pages !== undefined || probingRef.current.has(job.id)) continue;
      probingRef.current.add(job.id);
      probeQueue.run(async () => {
        let opened: Awaited<ReturnType<typeof openLocalPdf>> | null = null;
        try {
          opened = await openLocalPdf(job.path, () => Promise.resolve(null));
          updateJob(job.id, { pages: opened.doc.numPages, locked: false });
        } catch (error) {
          updateJob(job.id, error instanceof PasswordCancelled ? { pages: null, locked: true } : { pages: null });
        } finally {
          void opened?.task.destroy();
        }
      });
    }
  }, [jobs]);

  /** “输入密码”：验证通过后记下密码（只在内存）并读出页数；可选对本批其他加密文件使用同一密码（§13 第 6 项）。 */
  async function unlockJob(job: Job) {
    const toolId = activeToolIdRef.current;
    let incorrect = false;
    for (;;) {
      const others = jobsRef.current.filter((item) => item.id !== job.id && item.locked && !item.password && isPdf(item.path)
        && (item.status === "waiting" || item.status === "paused")
        && (item.toolId ? item.toolId === toolId : toolMatchesPath(toolId, item.path)));
      const answer = await askBatchPassword({ fileName: job.name, others: others.length, incorrect });
      if (!answer) return; // 取消输入时保持“需要密码”
      const pages = await tryPdfPassword(job.path, answer.password);
      if (pages === null) { incorrect = true; continue; }
      updateJob(job.id, { password: answer.password, pages, locked: true });
      if (!answer.applyAll) return;
      for (const other of others) {
        const count = await tryPdfPassword(other.path, answer.password);
        updateJob(other.id, count === null ? { detail: "共用密码不适用于此文件，请单独输入" } : { password: answer.password, pages: count, locked: true });
      }
      return;
    }
  }

  useEffect(() => {
    const additions: HistoryEntry[] = [];
    for (const job of jobs) {
      if (job.status !== "completed" && job.status !== "failed" && job.status !== "skipped") {
        terminalSignaturesRef.current.delete(job.id);
        continue;
      }
      const signature = `${job.status}|${job.output ?? ""}|${job.detail}`;
      if (terminalSignaturesRef.current.get(job.id) === signature) continue;
      terminalSignaturesRef.current.set(job.id, signature);
      additions.push({
        id: Date.now() + additions.length,
        source: job.path,
        time: new Date().toISOString(),
        output: job.output,
        error: job.status === "failed" || job.status === "skipped" || !job.output ? job.detail : undefined,
        skipped: job.status === "skipped" || undefined,
        notices: job.notices && job.notices.length > 0 ? job.notices : undefined,
        tool: job.toolId ? TOOLS.find((tool) => tool.id === job.toolId)?.title : undefined,
        engine: job.engine || undefined,
        pages: typeof job.pages === "number" ? job.pages : undefined,
        duration: job.duration,
      });
    }
    if (additions.length > 0) {
      const latest = additions[additions.length - 1];
      if (keepHistory) setHistory((current) => [...additions.slice().reverse(), ...current].slice(0, 500));
      setToast({
        id: Date.now(),
        kind: latest.error ? "error" : "success",
        title: latest.skipped ? "已跳过" : latest.error ? "处理失败" : "转换成功",
        detail: latest.error || (latest.notices ? "结果已经保存到电脑，请留意下方质量提示。" : "结果已经保存到电脑。"),
        path: latest.output || latest.source,
        notices: latest.notices,
      });
    }
  }, [jobs]);

  useEffect(() => {
    for (const job of jobs) {
      if (job.status === "completed" && job.output && !revealedOutputsRef.current.has(job.output)) {
        pendingRevealRef.current.add(job.output);
      } else if (job.status !== "completed" && job.output) {
        revealedOutputsRef.current.delete(job.output);
        pendingRevealRef.current.delete(job.output);
      }
    }
    if (!autoOpenResult) {
      pendingRevealRef.current.forEach((path) => revealedOutputsRef.current.add(path));
      pendingRevealRef.current.clear();
      return;
    }
    if (!IS_TAURI || batchStatus === "running" || batchStatus === "paused" || hasRunningJobs) return;
    const pending = Array.from(pendingRevealRef.current);
    const latest = pending[pending.length - 1];
    pending.forEach((path) => revealedOutputsRef.current.add(path));
    pendingRevealRef.current.clear();
    if (latest) invoke("reveal_path", { path: latest }).catch(() => undefined);
  }, [autoOpenResult, batchStatus, hasRunningJobs, jobs]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast((current) => current?.id === toast.id ? null : current), toast.kind === "error" ? 10000 : 7000);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  // 后端阶段 / 页进度（convert-progress 事件，§13 第 1、5 项）
  useEffect(() => {
    if (!IS_TAURI) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenConvertProgress((event) => {
      const ids = progressTargetsRef.current.get(event.jobId);
      if (!ids) return;
      const targets = new Set(ids);
      setJobs((current) => current.map((job) => targets.has(job.id) && job.status === "running"
        ? { ...job, detail: event.label, hint: event.hint, ...(typeof event.percent === "number" ? { progress: Math.min(99, Math.max(0, Math.round(event.percent))), realProgress: true } : {}) }
        : job));
    }).then((stop) => { if (disposed) stop(); else unlisten = stop; });
    return () => { disposed = true; unlisten?.(); };
  }, []);

  /** 登记后端任务，返回 jobId；结束后调用 release()。 */
  function trackConversion(ids: number[]) {
    const key = `job-${ids[0]}-${Date.now()}`;
    progressTargetsRef.current.set(key, ids);
    return { key, release: () => progressTargetsRef.current.delete(key) };
  }

  useEffect(() => {
    if (!hasRunningJobs) return;
    const interval = window.setInterval(() => {
      setJobs((current) => current.map((job) => job.status === "running" && !job.realProgress && job.progress < 92
        ? { ...job, progress: Math.min(92, job.progress + Math.max(1, Math.round((92 - job.progress) / 9))) }
        : job));
    }, 550);
    return () => window.clearInterval(interval);
  }, [hasRunningJobs]);

  useEffect(() => {
    if (!IS_TAURI) {
      setEngineStatus(null);
      return;
    }
    invoke("configure_resource_paths", {
      libreofficePath: libreOfficeOverride || null,
      tempDirectory: tempDirectory || null,
      enginePreferences,
    }).then(() => detectEngines(false))
      .catch((error) => { setEngineError(String(error)); setEngineStatus(null); });
  }, [enginePreferences, libreOfficeOverride, tempDirectory]);

  async function detectEngines(refresh: boolean): Promise<EngineStatus | null> {
    // 仅开发版：localStorage["docbox.debug.fakeEngines"] = none | wps | libreoffice | wps-broken | failed，用来测试安装向导各分支
    const fake = import.meta.env.DEV ? localStorage.getItem("docbox.debug.fakeEngines") : null;
    if (fake) {
      const status = fakeEngineStatus(fake);
      setEngineStatus(status);
      setEngineError(status ? null : "模拟：检测失败");
      return status;
    }
    if (!IS_TAURI) return null;
    setEngineDetecting(true);
    try {
      // 后端在本次运行内缓存检测结果；界面先显示上次保存的结果，“重新检测”时强制刷新
      const status = await invoke<EngineStatus>("conversion_engine_status", { refresh });
      setEngineStatus(status);
      setEngineError(null);
      try { localStorage.setItem(ENGINE_CACHE_KEY, JSON.stringify(status)); } catch { /* 忽略本地存储失败 */ }
      return status;
    } catch (error) {
      setEngineError(String(error));
      setEngineStatus(null);
      return null;
    } finally {
      setEngineDetecting(false);
    }
  }

  // v0.7.5：任何地方调用 openEngineWizard() 都会打开“安装转换引擎”向导
  useEffect(() => {
    const open = () => setShowEngineWizard(true);
    window.addEventListener(OPEN_EVENT, open);
    return () => window.removeEventListener(OPEN_EVENT, open);
  }, []);

  useEffect(() => {
    if (!IS_TAURI) return;
    let dispose: (() => void) | undefined;
    getCurrentWebview().onDragDropEvent(async (event) => {
      if (event.payload.type !== "drop") return;
      const files = await invoke<LocalFile[]>("expand_dropped_paths", { paths: event.payload.paths });
      const paths = files.map((file) => file.path);
      // 阅读器：拖入的第一个 PDF 直接打开；页面管理：拖入的 PDF 加入网格
      if (viewRef.current === "reader") {
        const pdf = paths.find((path) => isPdf(path));
        if (pdf) openDoc(pdf);
        return;
      }
      // 首页：只有 PDF 时直接打开阅读，其他文件加入“文件转 PDF”
      if (viewRef.current === "home" && paths.length > 0) {
        if (paths.every((path) => isPdf(path))) { paths.forEach((path) => openDoc(path)); setView("reader"); return; }
        selectTool("mixed-pdf");
      }
      if (dropHandlerRef.current) { dropHandlerRef.current(paths); return; }
      addPaths(paths);
    }).then((unlisten) => { dispose = unlisten; });
    return () => dispose?.();
  }, []);

  function addPaths(paths: string[]) {
    if (paths.length === 0) return;
    const targetToolId = activeToolIdRef.current;
    const existing = new Set(jobsRef.current.map((job) => `${job.toolId ?? targetToolId}|${job.path.toLowerCase()}`));
    const now = Date.now();
    const converting = TO_PDF_TOOLS.has(targetToolId);
    const rejected: { path: string; reason: string }[] = [];
    const added: Job[] = [];
    paths.filter((path) => !existing.has(`${targetToolId}|${path.toLowerCase()}`)).forEach((path, index) => {
      const plan = converting && toolMatchesPath(targetToolId, path) ? planFor(extension(path), engineStatusRef.current, enginePreferencesRef.current) : undefined;
      if (plan && !plan.supported && targetToolId !== "batch-pdf") {
        // 无可用引擎的 PPT/PPTX、旧格式：选择时即提示，不进入队列
        rejected.push({ path, reason: plan.reason });
        return;
      }
      added.push({
        id: now + index,
        name: fileName(path),
        path,
        kind: jobKind(path),
        toolId: targetToolId,
        status: plan && !plan.supported ? "skipped" : "waiting",
        progress: plan && !plan.supported ? 100 : 0,
        detail: plan && !plan.supported ? `已跳过：${plan.reason}` : plan?.supported ? `已加入本地队列 · 将使用${plan.label}` : "已加入本地队列",
      });
    });
    if (rejected.length > 0) {
      setToast({ id: Date.now(), kind: "error", title: rejected.length === 1 ? "这个文件无法转换" : `${rejected.length} 个文件无法转换`, detail: `${rejected[0].reason}${rejected.length > 1 ? `（${rejected.map((item) => fileName(item.path)).join("、")}）` : ""}`, path: rejected[0].path, engineHelp: true });
    }
    if (added.length === 0) return;
    jobsRef.current = [...jobsRef.current, ...added];
    setJobs((current) => [...current, ...added]);
    setSelectedId(added[0].id);
  }

  async function chooseFiles() {
    const selected = await open({
      multiple: true,
      directory: false,
      filters: [{ name: "支持的文件", extensions: ["pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "csv", "txt", "md", "markdown", "html", "htm", "png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "mp3", "mp4"] }],
    });
    if (!selected) return [];
    const paths = Array.isArray(selected) ? selected : [selected];
    addPaths(paths);
    return paths;
  }

  function quickStart() {
    setShowQuickPicker(true);
  }

  function openQueuedJob(job: Job) {
    setSelectedId(job.id);
    if (job.toolId) {
      activeToolIdRef.current = job.toolId;
      setActiveToolId(job.toolId);
      setView("workspace");
      return;
    }
    setView("batch");
  }

  function toggleSidebar() {
    setSidebarCollapsed((collapsed) => {
      localStorage.setItem(SIDEBAR_KEY, collapsed ? "0" : "1");
      return !collapsed;
    });
  }

  async function chooseFolder() {
    const selected = await open({ multiple: false, directory: true });
    if (!selected || Array.isArray(selected)) return;
    try {
      const files = await invoke<LocalFile[]>("list_supported_files", { directory: selected });
      addPaths(files.map((file) => file.path));
    } catch (error) {
      setJobs((current) => [...current, { id: Date.now(), name: fileName(selected), path: selected, kind: "文件夹", toolId: activeToolIdRef.current, status: "failed", progress: 0, detail: String(error) }]);
    }
  }

  function moveJob(id: number, offset: -1 | 1) {
    setJobs((current) => {
      const index = current.findIndex((job) => job.id === id);
      if (index < 0) return current;
      const source = current[index];
      const relatedIndexes = current.flatMap((job, jobIndex) => {
        const sameTool = source.toolId
          ? job.toolId === source.toolId
          : !job.toolId && toolMatchesPath(activeToolIdRef.current, job.path);
        return sameTool ? [jobIndex] : [];
      });
      const visibleIndex = relatedIndexes.indexOf(index);
      const target = relatedIndexes[visibleIndex + offset];
      if (target === undefined) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
    setSelectedId(id);
  }

  function removeJob(id: number) {
    setJobs((current) => current.filter((job) => job.id !== id));
    setSelectedId((current) => current === id ? null : current);
  }

  function retryJob(id: number) {
    updateJob(id, { status: "waiting", progress: 0, detail: "等待重新运行", output: undefined, notices: undefined });
    setSelectedId(id);
  }

  async function mergeImages() {
    if (imageJobs.length === 0) return;
    const destination = await save({ defaultPath: "合并图片.pdf", filters: [{ name: "PDF 文档", extensions: ["pdf"] }] });
    if (!destination) return;
    const imageIds = new Set(imageJobs.map((job) => job.id));
    setJobs((current) => current.map((job) => imageIds.has(job.id) ? { ...job, status: "running", progress: 40, detail: "正在生成 PDF" } : job));
    try {
      const { output } = commandResult(await invoke<CommandResult>("merge_images_to_pdf", { sources: imageJobs.map((job) => job.path), destination }));
      setJobs((current) => current.map((job) => imageIds.has(job.id) ? { ...job, status: "completed", progress: 100, detail: "转换完成", output } : job));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      setJobs((current) => current.map((job) => imageIds.has(job.id) ? { ...job, status: "failed", progress: 0, detail } : job));
    }
  }

  async function createScanStylePdf() {
    if (imageJobs.length === 0) return;
    const destination = await save({ defaultPath: "扫描件风格.pdf", filters: [{ name: "PDF 文档", extensions: ["pdf"] }] });
    if (!destination) return;
    const ids = new Set(imageJobs.map((job) => job.id));
    setJobs((current) => current.map((job) => ids.has(job.id) ? { ...job, status: "running", progress: 35, detail: "正在增强对比度并生成扫描件风格 PDF" } : job));
    try {
      const { output, notices } = commandResult(await invoke<CommandResult>("images_to_scan_pdf", { sources: imageJobs.map((job) => job.path), destination }));
      setJobs((current) => current.map((job) => ids.has(job.id) ? { ...job, status: "completed", progress: 100, detail: "扫描件风格 PDF 已生成", output, notices } : job));
    } catch (error) {
      const detail = String(error);
      setJobs((current) => current.map((job) => ids.has(job.id) ? { ...job, status: "failed", progress: 0, detail } : job));
    }
  }

  async function convertQueueToPdf(sourceJobs = toPdfJobs) {
    if (sourceJobs.length === 0) return;
    const destination = await save({ defaultPath: sourceJobs.length === 1 ? `${sourceJobs[0].name.replace(/\.[^.]+$/, "")}.pdf` : "合并转换.pdf", filters: [{ name: "PDF 文档", extensions: ["pdf"] }] });
    if (!destination) return;
    const ids = new Set(sourceJobs.map((job) => job.id));
    setJobs((current) => current.map((job) => ids.has(job.id) ? { ...job, status: "running", progress: 35, detail: "正在按队列顺序转成 PDF", hint: undefined, realProgress: false } : job));
    const tracked = trackConversion(sourceJobs.map((job) => job.id));
    try {
      const result = await invoke<ConvertResult>("files_to_pdf", { sources: sourceJobs.map((job) => job.path), destination, jobId: tracked.key });
      const notices = normalizeNotices(result.notices);
      setJobs((current) => current.map((job) => {
        if (!ids.has(job.id)) return job;
        const own = sourceJobs.length > 1 ? notices.filter((item) => !item.file || item.file === job.name) : notices;
        return { ...job, status: "completed", progress: 100, detail: `已转成 PDF${engineSuffix(result, job.name)}`, output: result.destination, notices: own };
      }));
    } catch (error) {
      const detail = String(error);
      const unsupported = parseUnsupported(detail);
      setJobs((current) => current.map((job) => !ids.has(job.id) ? job : isCancelled(error)
        ? { ...job, status: "cancelled", progress: 0, detail: "已取消，未保留不完整的输出", hint: undefined }
        : { ...job, status: "failed", progress: 0, detail: unsupported ?? detail, hint: undefined }));
    } finally {
      tracked.release();
    }
  }

  async function selectOutputFolder() {
    const selected = await open({ multiple: false, directory: true });
    if (!selected || Array.isArray(selected)) return null;
    setOutputFolder(selected);
    return selected;
  }

  async function selectLibreOfficePath() {
    const selected = await open({ multiple: false, directory: false, filters: [{ name: "LibreOffice 程序", extensions: ["exe"] }] });
    if (!selected || Array.isArray(selected)) return;
    setLibreOfficeOverride(selected);
  }

  async function selectTempDirectory() {
    const selected = await open({ multiple: false, directory: true });
    if (!selected || Array.isArray(selected)) return;
    setTempDirectory(selected);
  }

  /** 逐文件处理的工具：结果保存到“保存到”文件夹（未设置时与原文件相同位置），按同名策略命名；可暂停、取消。 */
  async function runPerFile() {
    if (batchStatus === "running" || batchStatus === "paused") return;
    const toolId = activeToolIdRef.current;
    const spec = PER_FILE[toolId];
    const candidates = runnableJobs;
    if (!spec || candidates.length === 0) return;
    if (spec.extension === "pdf" && (TO_PDF_TOOLS.has(toolId) || toolId === "text-pdf" || toolId === "html-pdf")) {
      try {
        await invoke<number>("validate_batch_inputs", { sources: candidates.map((job) => job.path) });
      } catch (error) {
        candidates.forEach((job) => updateJob(job.id, { status: "failed", detail: String(error), progress: 0 }));
        return;
      }
    }
    pauseRef.current = false;
    cancelRef.current = false;
    setBatchStatus("running");
    for (let index = 0; index < candidates.length; index += 1) {
      const job = candidates[index];
      while (pauseRef.current && !cancelRef.current) {
        await new Promise((resolve) => window.setTimeout(resolve, 200));
      }
      if (cancelRef.current) {
        candidates.slice(index).forEach((item) => updateJob(item.id, { status: "cancelled", progress: 0, detail: "已取消" }));
        break;
      }
      const startedAt = Date.now();
      updateJob(job.id, { status: "running", progress: 20, detail: `正在处理 ${index + 1} / ${candidates.length}`, output: undefined, notices: undefined, startedAt, hint: undefined, realProgress: false });
      const tracked = trackConversion([job.id]);
      const baseName = job.name.replace(/\.[^.]+$/, "");
      const stem = toolId === "batch-pdf" ? (namingRule.split("{name}").join(baseName).split("{index}").join(String(index + 1).padStart(3, "0")) || baseName) : `${baseName}${spec.suffix}`;
      try {
        const destination = await invoke<string>("resolve_output_path", { directory: outputFolder || parentFolder(job.path), fileName: `${stem}.${spec.extension}`, conflict: conflictPolicy });
        const result = await runToolOnFile(toolId, job, destination, tracked.key);
        updateJob(job.id, { status: "completed", progress: 100, detail: result.detail, output: result.output, notices: result.notices, engine: result.engine, duration: Date.now() - startedAt, hint: undefined });
      } catch (error) {
        const detail = String(error);
        const unsupported = parseUnsupported(detail);
        if (isCancelled(error)) updateJob(job.id, { status: "cancelled", progress: 0, detail: "已取消，未保留不完整的输出", hint: undefined, duration: Date.now() - startedAt });
        else if (unsupported) updateJob(job.id, { status: "skipped", progress: 100, detail: `已跳过：${unsupported}`, duration: Date.now() - startedAt });
        else if (detail.includes("SKIP_EXISTS")) updateJob(job.id, { status: "skipped", progress: 100, detail: "已跳过：输出文件已存在", duration: Date.now() - startedAt });
        else updateJob(job.id, { status: "failed", progress: 0, detail, hint: undefined, duration: Date.now() - startedAt });
      } finally {
        tracked.release();
      }
    }
    setBatchStatus(cancelRef.current ? "cancelled" : "idle");
  }

  /** 对单个文件调用对应命令（实现在 tools/perFile.ts，文档右栏共用）。 */
  function runToolOnFile(toolId: ToolId, job: Job, destination: string, jobId?: string) {
    return runPerFileTool(toolId, { path: job.path, name: job.name, password: job.password }, destination, toolOptions, jobId);
  }

  function togglePause() {
    const paused = !pauseRef.current;
    pauseRef.current = paused;
    setBatchStatus(paused ? "paused" : "running");
    setJobs((current) => current.map((job) => job.status === "waiting" || job.status === "paused" ? { ...job, status: paused ? "paused" : "waiting", detail: paused ? "批量队列已暂停" : "等待继续处理" } : job));
  }

  function cancelBatch() {
    cancelRef.current = true;
    pauseRef.current = false;
    setBatchStatus("cancelled");
    // 正在运行的文件：当前页结束后停止，并删除不完整输出
    for (const [key, ids] of progressTargetsRef.current) {
      void cancelConversion(key);
      ids.forEach((id) => updateJob(id, { detail: "正在取消…", hint: undefined }));
    }
  }

  function updateJob(id: number, patch: Partial<Job>) {
    setJobs((current) => current.map((job) => job.id === id ? { ...job, ...patch } : job));
  }

  async function mergeQueuedPdfs() {
    if (pdfJobs.length === 0) return;
    const destination = await save({ defaultPath: "合并文档.pdf", filters: [{ name: "PDF 文档", extensions: ["pdf"] }] });
    if (!destination) return;
    const ids = new Set(pdfJobs.map((job) => job.id));
    setJobs((current) => current.map((job) => ids.has(job.id) ? { ...job, status: "running", progress: 40, detail: "正在合并 PDF" } : job));
    try {
      const { output } = commandResult(await invoke<CommandResult>("merge_pdfs", { sources: pdfJobs.map((job) => job.path), destination }));
      setJobs((current) => current.map((job) => ids.has(job.id) ? { ...job, status: "completed", progress: 100, detail: "PDF 合并完成", output } : job));
    } catch (error) {
      const detail = String(error);
      setJobs((current) => current.map((job) => ids.has(job.id) ? { ...job, status: "failed", progress: 0, detail } : job));
    }
  }

  /** 文档外壳：打开（或切换到）一个标签页。 */
  function openDoc(path: string) {
    const tabs = docTabsRef.current;
    if (!tabs.some((item) => item.toLowerCase() === path.toLowerCase())) {
      if (tabs.length >= MAX_DOC_TABS) {
        setToast({ id: Date.now(), kind: "error", title: `最多同时打开 ${MAX_DOC_TABS} 个文档`, detail: "请先关闭一个标签页再打开新的 PDF。", path });
        return;
      }
      docTabsRef.current = [...tabs, path];
      setDocTabs(docTabsRef.current);
    }
    setReaderPath(path);
    setRecentFiles((list) => {
      const next = [{ path, time: Date.now() }, ...list.filter((item) => item.path.toLowerCase() !== path.toLowerCase())].slice(0, MAX_RECENT);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* 本地存储不可用时不记录 */ }
      return next;
    });
  }

  function clearRecent() {
    setRecentFiles([]);
    try { localStorage.removeItem(RECENT_KEY); } catch { /* 忽略 */ }
  }

  /** 首页“打开文件”：PDF 在阅读器中打开，其他文件加入“文件转 PDF”。 */
  async function openAnyFile() {
    const selected = await open({ multiple: true, directory: false });
    const paths = !selected ? [] : Array.isArray(selected) ? selected : [selected];
    if (paths.length === 0) return;
    const pdfs = paths.filter((path) => isPdf(path));
    const others = paths.filter((path) => !isPdf(path));
    if (others.length > 0) {
      selectTool("mixed-pdf");
      addPaths(others);
      return;
    }
    pdfs.forEach((path) => openDoc(path));
    setView("reader");
  }

  function addFolderFromHome() {
    selectTool("batch-pdf");
    void chooseFolder();
  }

  /** 有未保存的标注/编辑时先确认。注意：Tauri 对话框插件把 window.confirm 换成了异步版本（返回 Promise，同步判断恒为真），必须 await。 */
  async function confirmDiscardAnnotations() {
    if (!docStatus?.dirty) return true;
    if (docMode === "edit") return askConfirm("还有未保存的修改或标注，离开会丢弃它们（原文件不受影响）。继续吗？", { title: "DocBox", kind: "warning" });
    return true;
  }

  async function switchDoc(path: string) {
    if (path === readerPath || !(await confirmDiscardAnnotations())) return;
    setReaderPath(path);
  }

  async function closeDoc(path: string) {
    if (path === readerPath && !(await confirmDiscardAnnotations())) return;
    const index = docTabs.indexOf(path);
    const rest = docTabs.filter((item) => item !== path);
    docTabsRef.current = rest;
    setDocTabs(rest);
    if (path === readerPath) {
      setReaderPath(rest[Math.min(index, rest.length - 1)] ?? null);
      setDocMode("read");
    }
  }

  async function changeDocMode(next: DocMode) {
    if (next === docMode || !(await confirmDiscardAnnotations())) return;
    setDocMode(next);
  }

  /** 转换模式：把当前文档交给对应工具的队列。 */
  async function convertCurrentDoc(id: ToolId) {
    if (!readerPath || !(await confirmDiscardAnnotations())) return;
    selectTool(id);
    addPaths([readerPath]);
  }

  /** 文档右栏直接转换的结果：写入转换历史；右栏已关闭时用提示条告知。 */
  function recordDocConversion(record: DocConversionRecord, panelVisible: boolean) {
    if (keepHistory) setHistory((current) => [{ id: Date.now(), time: new Date().toISOString(), ...record }, ...current].slice(0, 500));
    if (!panelVisible) setToast({ id: Date.now(), kind: record.error && !record.skipped ? "error" : "success", title: record.skipped ? "已跳过" : record.error ? "处理失败" : "转换成功", detail: record.error || "结果已经保存到电脑。", path: record.output || record.source, notices: record.notices });
  }

  function openReader(path?: string | null) {
    if (path) openDoc(path);
    setPreviewOpen(false);
    setView("reader");
  }

  async function chooseReaderFile() {
    const selected = await open({ multiple: false, directory: false, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (typeof selected === "string") openReader(selected);
  }

  async function pickPdfs() {
    const selected = await open({ multiple: true, directory: false, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    return !selected ? [] : Array.isArray(selected) ? selected : [selected];
  }

  /** 页面管理保存：另存为 → compose_pdf；结果写入任务与历史。 */
  async function saveComposed(request: ComposeRequest, suggestedName: string, pageCount: number) {
    // 默认位置：设置过“保存到”文件夹就用它，否则与原文件相同位置
    const folder = (outputFolder || (request.sources[0] ? parentFolder(request.sources[0]) : "")).replace(/[\\/]+$/, "");
    const destination = await save({ defaultPath: folder ? `${folder}\\${suggestedName}` : suggestedName, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (!destination) return null;
    const result = commandResult(await invoke<CommandResult>("compose_pdf", { ...request, destination }));
    const job: Job = { id: Date.now(), name: fileName(result.output), path: request.sources[0] ?? result.output, kind: "PDF", toolId: "organize-pdf", status: "completed", progress: 100, detail: `已生成 ${pageCount} 页${request.sources.length > 1 ? `（合并 ${request.sources.length} 个 PDF）` : ""}`, output: result.output, notices: result.notices };
    jobsRef.current = [...jobsRef.current, job];
    setJobs((current) => [...current, job]);
    return result.output;
  }

  function selectTool(id: ToolId) {
    if (id === "read-pdf") {
      openReader();
      return;
    }
    activeToolIdRef.current = id;
    setActiveToolId(id);
    setSelectedId(jobsRef.current.find((job) => (job.toolId ? job.toolId === id : toolMatchesPath(id, job.path)) && toolMatchesPath(id, job.path))?.id ?? null);
    setView("workspace");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function closeWelcome(nextView?: ViewId) {
    setShowWelcome(false);
    if (nextView) setView(nextView);
  }

  function neverShowWelcome() {
    localStorage.setItem(GUIDE_KEY, "1");
    setShowWelcome(false);
  }

  async function runActiveTool() {
    if (PER_FILE[activeToolId]) { await runPerFile(); return; }
    switch (activeToolId) {
      case "mixed-pdf": await convertQueueToPdf(activeInputJobs); break;
      case "images-pdf": await mergeImages(); break;
      case "scan-pdf": await createScanStylePdf(); break;
      case "merge-pdf": await mergeQueuedPdfs(); break;
    }
  }

  const running = batchStatus === "running" || hasRunningJobs;
  const runningStage = activeInputJobs.find((job) => job.status === "running");
  const needsEngineNote = ["mixed-pdf", "batch-pdf", "word-pdf", "ppt-pdf", "sheet-pdf"].includes(activeToolId);
  const engineNoteRows = needsEngineNote ? ENGINE_NOTE_SAMPLES.filter((item) => item.tools.includes(activeToolId)).map((item) => ({ ...item, plan: planFor(item.extension, engineStatus, enginePreferences) })) : [];
  const needsPassword = needsToolPassword(activeToolId);
  const missingPassword = needsPassword && !password;
  const missingStamp = activeToolId === "stamp-pdf" && stampIsEmpty(stampOptions);
  const needsAttention = activeInputJobs.filter((job) => job.status === "failed" || (job.locked && !job.password && activeToolId !== "decrypt-pdf" && job.status === "waiting")).length;
  const runDisabled = !canRunActiveTool || running || missingPassword || missingStamp;
  const saveActionLabel = activeToolId === "batch-pdf" ? "选择输出文件夹并开始" : "选择保存位置并开始";
  const nextStepTitle = running
    ? `正在处理 ${activeProgress}%`
    : activeToolJobs.length === 0
      ? "先添加需要处理的文件"
      : !canRunActiveTool
        ? "请选择符合当前工具格式的文件"
        : missingPassword
          ? `请先${activeToolId === "decrypt-pdf" ? "输入原 PDF 密码" : "设置 PDF 密码"}`
          : missingStamp
            ? "请先添加水印文字、图片或页码"
            : saveActionLabel;
  const nextStepDetail = running
    ? `${activeTool.title}正在本机处理，完成后会显示结果路径。`
    : activeToolJobs.length === 0
      ? `支持：${activeTool.accepts}`
      : runDisabled
        ? "完成上方缺少的内容后，主按钮会自动变为可用。"
        : activeToolId === "batch-pdf"
          ? "点击主按钮后选择输出文件夹，随后开始逐个处理。"
          : "点击主按钮会打开“另存为”窗口；确认文件名和位置后立即开始处理。";

  const railMode = sidebarCollapsed || view === "reader";
  const historyTest = HISTORY_FILTERS.find((item) => item.id === historyFilter)?.test ?? (() => true);
  const visibleHistory = history.filter((entry) => historyTest(entry) && (!historyQuery.trim() || fileName(entry.source).toLowerCase().includes(historyQuery.trim().toLowerCase())));
  const selectedHistory = visibleHistory.find((entry) => entry.id === historyId) ?? visibleHistory[0] ?? null;

  return (
    <div className={`docbox-app app-shell${railMode ? " sidebar-collapsed" : ""}${uiSize === "normal" ? "" : ` db-size-${uiSize}`}${uiFont === "system" ? " db-font-system" : ""}`}>
      <TitleBar homeActive={view === "home"} tabs={docTabs} active={view === "reader" ? readerPath : null} onHome={() => setView("home")}
        onSelectTab={(path) => { setView("reader"); void switchDoc(path); }} onCloseTab={(path) => void closeDoc(path)} onOpen={chooseReaderFile} onSearch={() => setShowQuickPicker(true)}
        beforeClose={() => view === "reader" ? confirmDiscardAnnotations() : Promise.resolve(true)} />
      <aside className={railMode ? "app-sidebar collapsed" : "app-sidebar"}>
        <header className="sidebar-brandbar">
          {view === "reader" ? null : <button className="sidebar-toggle" onClick={toggleSidebar} title={sidebarCollapsed ? "展开侧栏" : "收起侧栏"} aria-label={sidebarCollapsed ? "展开侧栏" : "收起侧栏"}><Icon name="dock_to_left" size={18} /></button>}
        </header>
        <nav className="main-nav" aria-label="主要功能">
          <button title="首页" className={view === "home" ? "active" : ""} onClick={() => setView("home")}><Icon name="home" /><b>首页</b></button>
          <button title="打开的文档" className={view === "reader" ? "active" : ""} onClick={() => openReader()}><Icon name="description" /><b>打开的文档</b><i>{docTabs.length || ""}</i></button>
          <p>工具</p>
          {(Object.keys(GROUP_COPY) as Array<keyof typeof GROUP_COPY>).map((group) => {
            const open = view === group || (view === "workspace" && activeTool.group === group);
            return (
              <div key={group} className="nav-group">
                <button title={GROUP_COPY[group].title} className={view === group ? "active" : ""} onClick={() => setView(group)}><Icon name={GROUP_ICONS[group]} /><b>{GROUP_COPY[group].title}</b></button>
                {open && !railMode ? <div className="nav-sub">{TOOLS.filter((tool) => tool.group === group).map((tool) => <button key={tool.id} title={tool.title} className={view === "workspace" && activeToolId === tool.id ? "active" : ""} onClick={() => selectTool(tool.id)}><Icon name={TOOL_ICONS[tool.id]} size={16} /><b>{tool.title}</b></button>)}</div> : null}
              </div>
            );
          })}
        </nav>
        <nav className="main-nav nav-bottom" aria-label="任务与设置">
          <button title="全部任务" className={view === "batch" ? "active" : ""} onClick={() => setView("batch")}><Icon name="view_agenda" /><b>全部任务</b><i>{jobs.length || ""}</i></button>
          <button title="转换历史" className={view === "history" ? "active" : ""} onClick={() => setView("history")}><Icon name="history" /><b>转换历史</b><i>{history.length || ""}</i></button>
          <button title="设置" className={view === "settings" || view === "guide" || view === "about" ? "active" : ""} onClick={() => setView("settings")}><Icon name="settings" /><b>设置</b></button>
        </nav>
      </aside>

      <main className="main-content">


        <div className={view === "reader" ? "page-content reader-content" : "page-content"}>
          {view === "reader" ? (
            <DocShell active={readerPath} mode={docMode} onMode={changeDocMode} toolsRef={setDocToolsHost}
              status={readerPath && docMode !== "pages" && docStatus?.ready ? <><span>第 {docStatus.page} / {docStatus.pages} 页</span><span>{Math.round(docStatus.scale * 100)}%</span>{docMode === "edit" ? <span>改内容写入页面、标注写成标准注释 · 另存为新文件，原文件不变{docStatus.dirty ? " · 有未保存的修改" : ""}</span> : null}</> : <span>{readerPath ? fileName(readerPath) : "未打开文档"}</span>}>
              {docMode === "pages" && readerPath ? (
                <div className="doc-pages"><PageManager key={`doc-pages-${readerPath}`} pickPdfs={pickPdfs} save={saveComposed} registerDrop={registerDrop} initialPaths={[readerPath]} /></div>
              ) : (
                <PdfReader path={readerPath} mode={docMode === "pages" ? "read" : docMode} onOpenFile={chooseReaderFile} onStatus={setDocStatus} toolbarHost={docToolsHost}
                  onSaved={(destination, notices) => {
                    setToast({ id: Date.now(), kind: "success", title: "已另存为修改后的 PDF", detail: fileName(destination), path: destination, notices });
                    openDoc(destination);
                  }}
                  onAction={(action) => changeDocMode(action)} onBackToRead={() => void changeDocMode("read")} aside={({ password: documentPassword }) => <ConvertPanel path={readerPath} documentPassword={documentPassword} pages={docStatus?.pages} options={toolOptions} onOptionsChange={setToolOptions}
                    outputFolder={outputFolder} onChooseFolder={() => void selectOutputFolder()} onResetFolder={() => setOutputFolder("")} onHandOff={convertCurrentDoc} onRecord={recordDocConversion}
                    onOpenResult={(path) => void openPath(path)} onRevealResult={(path) => IS_TAURI ? void invoke("reveal_path", { path }) : undefined} onOpenInDoc={openDoc} presentationReady={presentationReady} />} />
              )}
            </DocShell>
          ) : null}

          {view === "home" ? (
            <div className="home-page">
              <header className="list-head"><div><h1>{greeting()}</h1><p>所有处理都在这台电脑上完成</p></div><span className="workspace-head-grow" /><button className="button ghost small" onClick={() => setShowQuickPicker(true)}><Icon name="search" size={16} />查找工具</button></header>
              <div className="home-top">
                <section className="home-drop">
                  <Icon name="upload_file" size={28} />
                  <h2>把文件拖到这里</h2>
                  <p>PDF 打开阅读；Word / Excel / PPT / 图片可直接转 PDF</p>
                  <div className="hero-actions"><button className="button primary" onClick={() => void openAnyFile()}><Icon name="folder_open" size={16} />打开文件</button><button className="button ghost" onClick={addFolderFromHome}><Icon name="create_new_folder" size={16} />添加文件夹</button></div>
                </section>
                <EngineCard engineStatus={engineStatus} engineError={engineError} detecting={engineDetecting} presentationReady={presentationReady} onRedetect={() => detectEngines(true)} onOpenSettings={() => setView("settings")} onAbout={() => setView("about")} />
              </div>
              <RecentFiles files={recentFiles} onOpen={(path) => openReader(path)} onClear={clearRecent} />
              <HomeToolBoard engineStatus={engineStatus} presentationReady={presentationReady} onSelect={selectTool} />
            </div>
          ) : null}

          {(["convert", "export", "ocr", "pdf"] as ViewId[]).includes(view) ? (
            <div className="tools-page">
              <section className={`page-intro intro-${view}`}>
                <p className="eyebrow">工具分类</p>
                <h1>{GROUP_COPY[view as keyof typeof GROUP_COPY].title}</h1>
                <p>{GROUP_COPY[view as keyof typeof GROUP_COPY].subtitle}</p>
              </section>
              <div className="section-heading"><div><h2>选择一个工具</h2><p>进入后添加文件、确认设置，再选择保存位置并开始。</p></div><span>{TOOLS.filter((tool) => tool.group === view).length} 个可用工具</span></div>
              <ToolGrid tools={TOOLS.filter((tool) => tool.group === view)} onSelect={selectTool} />
            </div>
          ) : null}

          {view === "workspace" ? (
            <div className="workspace-page">
              <header className="workspace-head">
                <span className="tool-icon"><Icon name={TOOL_ICONS[activeTool.id]} size={20} /></span>
                <div><h1>{activeTool.title}</h1><p>{activeTool.description}</p></div>
                <span className="workspace-head-grow" />
                {activeToolId === "organize-pdf" ? null : <div className="workspace-head-actions"><button className="button ghost small" onClick={chooseFolder}><Icon name="create_new_folder" size={16} />添加文件夹</button><button className="button ghost small" onClick={chooseFiles}><Icon name="add" size={16} />添加文件</button></div>}
              </header>

              {activeToolId === "organize-pdf" ? <PageManager key="page-manager" pickPdfs={pickPdfs} save={saveComposed} registerDrop={registerDrop} initialPaths={activeInputJobs.filter((job) => isPdf(job.path) && job.status !== "completed").map((job) => job.path)} /> : <>
              <div className={activeToolId === "stamp-pdf" ? "workspace-grid stamp-workspace" : "workspace-grid"}>
                <section className="panel queue-panel">
                  <BatchQueue jobs={activeToolJobs} selectedId={selectedId} accepts={activeTool.accepts} reorder={Boolean(activeTool.multi)} ignoreLock={activeToolId === "decrypt-pdf"}
                    matches={(job) => toolMatchesPath(activeToolId, job.path)} onSelect={setSelectedId} onPreview={(id) => { setSelectedId(id); setPreviewOpen(true); }} onAdd={chooseFiles}
                    onOpen={(path) => void openPath(path)} onReveal={(path) => IS_TAURI ? void invoke("reveal_path", { path }) : undefined} onCancel={cancelBatch}
                    onRemove={removeJob} onRetry={retryJob} onUnlock={(job) => void unlockJob(job as Job)} onMove={moveJob} />
                </section>

                <aside className="panel settings-panel">
                  <h2 className="settings-title">{activeTool.group === "pdf" ? "处理设置" : "转换设置"}</h2>
                  <ToolSettings toolId={activeToolId} options={toolOptions} onChange={setToolOptions} stampSource={selectedJob ? { path: isPdf(selectedJob.path) ? selectedJob.path : null, name: selectedJob.name } : null}
                    engineNote={needsEngineNote ? <section className={engineNoteRows.some((row) => row.plan && (!row.plan.supported || row.plan.simplified)) ? "setting-note warning engine-note" : "setting-note success engine-note"}><b>转换引擎</b>{engineStatus === undefined || (engineDetecting && !engineStatus) ? <p>正在检测本机 Office / WPS…</p> : engineStatus === null ? <p>无法检测转换引擎，转换时会自动选择。</p> : <ul>{engineNoteRows.map((row) => <li key={row.extension}><span>{row.title}</span><em className={row.plan && !row.plan.supported ? "bad" : row.plan?.supported && row.plan.simplified ? "warn" : "ok"}>{!row.plan ? "—" : row.plan.supported ? row.plan.label : "不支持"}</em></li>)}</ul>}{engineNoteRows.some((row) => row.plan && !row.plan.supported) ? <p>没有 Office / WPS 时，PPT 和旧格式 DOC、XLS 无法转换。装一个免费的 WPS 或 LibreOffice 就能完整转换。</p> : engineNoteRows.some((row) => row.plan?.supported && row.plan.simplified) ? <p>正在使用内置简易版式，效果可能和原文件有偏差。</p> : null}{engineNoteRows.some((row) => row.plan && (!row.plan.supported || row.plan.simplified)) ? <button className="engine-note-install" onClick={() => openEngineWizard("tool")}>安装转换引擎 →</button> : null}<button onClick={() => setView("settings")}>引擎设置 →</button></section> : undefined} />
                </aside>
              </div>

              <footer className="run-dock">
                <div className="run-save">
                  <Icon name="folder" size={16} />
                  {isPerFile ? <>
                    <span>保存到：<b title={outputFolder || "与原文件相同位置"}>{outputFolder || "与原文件相同位置"}</b></span>
                    <button className="text-link" onClick={() => void selectOutputFolder()}>更改</button>
                    {outputFolder ? <button className="text-link muted" onClick={() => setOutputFolder("")} title="改回与原文件相同位置">还原</button> : null}
                  </> : <span>保存到：<b>开始时选择位置（生成一个文件）</b></span>}
                </div>
                <div className="run-status">
                  {running ? <div className="overall-progress"><i><em style={{ width: `${activeProgress}%` }} /></i><strong>{activeProgress}%</strong></div> : null}
                  <p className="run-hint" title={nextStepDetail}>{activeInputJobs.length === 0 ? `支持：${activeTool.accepts}` : `${activeInputJobs.filter((job) => job.status === "completed").length} / ${activeInputJobs.length} 完成${needsAttention > 0 ? ` · ${needsAttention} 个需要处理` : ""}`}{runDisabled && !running && activeInputJobs.length > 0 && (missingPassword || missingStamp) ? ` · ${nextStepTitle}` : ""}</p>
                  {runningStage ? <p className="run-hint stage-hint" title={runningStage.hint ?? runningStage.detail}>{runningStage.detail}{runningStage.hint ? ` · ${runningStage.hint}` : ""}</p> : null}
                </div>
                <div className="run-actions">
                  {batchStatus === "running" || batchStatus === "paused" ? <><button className="button ghost" onClick={togglePause}>{batchStatus === "paused" ? "继续" : "暂停"}</button><button className="button danger" onClick={cancelBatch}>取消</button></> : null}
                  <button className="button run-button" onClick={runActiveTool} disabled={runDisabled}><Icon name="play_arrow" size={18} />{running ? `正在处理 ${activeProgress}%` : `开始（${isPerFile ? runnableJobs.length : activeInputJobs.length} 个文件）`}</button>
                </div>
              </footer>
              </>}
            </div>
          ) : null}

          {view === "batch" ? (
            <div className="batch-page">
              <section className="page-intro batch-intro">
                <p className="eyebrow">任务中心</p>
                <h1>全部任务</h1>
                <p>转换、文字识别和 PDF 工具产生的任务，都集中在这里。</p>
              </section>

              <section className="batch-summary" aria-label="任务概览">
                <article><span>全部任务</span><b>{jobs.length}</b></article>
                <article><span>等待处理</span><b>{waitingCount}</b></article>
                <article className="processing"><span>正在处理</span><b>{processingCount}</b></article>
                <article className="success"><span>处理完成</span><b>{completedCount}</b></article>
                <article className={failedCount > 0 ? "danger" : ""}><span>处理失败</span><b>{failedCount}</b></article>
              </section>

              <section className="batch-center">
                <header>
                  <div><h2>任务队列</h2><p>{jobs.length === 0 ? "还没有任务。先选择要处理的功能。" : `当前共 ${jobs.length} 个任务，整体进度 ${queueProgress}%。`}</p></div>
                  <div className="batch-actions">
                    <button className="button primary small" onClick={quickStart}>＋ 新建任务</button>
                    <button className="button ghost small" disabled={failedCount === 0} onClick={() => jobs.filter((job) => job.status === "failed" || job.status === "cancelled").forEach((job) => retryJob(job.id))}>重试失败任务</button>
                    <button className="button ghost small" disabled={completedCount === 0} onClick={() => setJobs((current) => current.filter((job) => job.status !== "completed"))}>清除已完成</button>
                  </div>
                </header>

                {jobs.length === 0 ? (
                  <div className="batch-empty"><Icon name="view_agenda" size={28} /><h2>还没有任务</h2><p>点击“新建任务”，选择转换、OCR 或 PDF 工具，再添加文件。</p><button className="button primary" onClick={quickStart}>选择功能</button></div>
                ) : (
                  <div className="global-task-list">
                    {jobs.map((job) => {
                      const tool = job.toolId ? TOOLS.find((item) => item.id === job.toolId) : undefined;
                      return (
                        <article className={`global-task-row status-${job.status}`} key={job.id}>
                          <button className="global-task-type" onClick={() => openQueuedJob(job)} aria-label={`查看 ${job.name}`}>{isImage(job.path) ? "IMG" : isPdf(job.path) ? "PDF" : extension(job.path).toUpperCase()}</button>
                          <div className="global-task-info">
                            <div><b title={job.name}>{job.name}</b><span>{tool?.title ?? job.kind}</span></div>
                            <small title={job.path}>{job.path}</small>
                            <p className={job.status === "failed" ? "error-text" : job.status === "skipped" ? "skip-text" : ""}>{job.detail}</p>
                            <QualityNotices notices={job.notices} />
                            {job.output ? <p className="global-output" title={job.output}>结果：{job.output}</p> : null}
                          </div>
                          <div className="global-task-state">
                            <b>{jobStatusText(job)}</b>
                            <div><i style={{ width: `${job.progress}%` }} /></div>
                            <small>{job.progress}%</small>
                          </div>
                          <div className="global-task-actions">
                            <button onClick={() => openQueuedJob(job)}>{job.status === "waiting" || job.status === "paused" ? "继续任务" : "查看任务"}</button>
                            <button onClick={() => { setSelectedId(job.id); setPreviewOpen(true); }}>预览</button>
                            {job.status === "failed" || job.status === "cancelled" ? <button onClick={() => retryJob(job.id)}>重试</button> : null}
                            {job.output ? <button onClick={() => openPath(job.output!)}>打开结果</button> : null}
                            <button className="delete" disabled={job.status === "running"} onClick={() => removeJob(job.id)}>删除</button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          ) : null}

          {view === "history" ? (
            <div className="history-page">
              <header className="list-head">
                <div><h1>转换历史</h1><p>{keepHistory ? "只保存在这台电脑上，最多 500 条" : <>已关闭“保留转换历史”，新的转换不会记录 · <button className="link-button" onClick={() => setView("settings")}>去设置</button></>}</p></div>
                <span className="workspace-head-grow" />
                <label className="list-search"><Icon name="search" size={16} /><input value={historyQuery} onChange={(event) => setHistoryQuery(event.currentTarget.value)} placeholder="搜索文件名" aria-label="搜索文件名" /></label>
                {outputFolder ? <button className="button ghost small" onClick={() => openPath(outputFolder)}>打开输出文件夹</button> : null}
                <button className="button ghost small" disabled={history.length === 0} onClick={() => setHistory([])}>清空</button>
              </header>
              <div className="chips" role="tablist" aria-label="筛选">
                {HISTORY_FILTERS.map((item) => <button key={item.id} role="tab" aria-selected={historyFilter === item.id} className={historyFilter === item.id ? "chip active" : "chip"} onClick={() => setHistoryFilter(item.id)}>{item.label} {history.filter(item.test).length}</button>)}
              </div>
              {history.length === 0 ? <div className="empty-state tall"><Icon name="history" size={28} /><b>暂无转换记录</b><p>完成转换后，结果路径与失败原因会显示在这里。</p></div> : (
                <div className="history-layout">
                  <div className="history-table" role="table">
                    <div className="history-row head" role="row"><span>时间</span><span>文件</span><span className="history-tool">工具</span><span>结果</span><span className="history-notice">质量提示</span></div>
                    {visibleHistory.length === 0 ? <p className="home-empty history-none">没有符合条件的记录。</p> : visibleHistory.map((entry) => (
                      <button key={entry.id} role="row" className={entry.id === selectedHistory?.id ? "history-row selected" : "history-row"} onClick={() => setHistoryId(entry.id)}>
                        <span>{historyTime(entry.time)}</span>
                        <span className="history-file"><Icon name="description" size={16} /><b title={entry.source}>{fileName(entry.source)}</b></span>
                        <span className="history-tool">{entry.tool ?? "—"}</span>
                        <span><em className={entry.skipped ? "tag skipped" : entry.error ? "tag bad" : "tag ok"}>{entry.skipped ? "已跳过" : entry.error ? "失败" : "完成"}</em></span>
                        <span className="history-notice">{entry.notices?.length ? <em className="tag warn">{entry.notices[0].label}{entry.notices.length > 1 ? ` +${entry.notices.length - 1}` : ""}</em> : null}</span>
                      </button>
                    ))}
                  </div>
                  {selectedHistory ? (
                    <aside className="history-detail">
                      <h3 title={selectedHistory.source}>{fileName(selectedHistory.output ?? selectedHistory.source)}</h3>
                      <dl className="kv">
                        <dt>输入</dt><dd title={selectedHistory.source}>{selectedHistory.source}</dd>
                        {selectedHistory.output ? <><dt>输出</dt><dd title={selectedHistory.output}>{selectedHistory.output}</dd></> : null}
                        <dt>时间</dt><dd>{new Date(selectedHistory.time).toLocaleString()}</dd>
                        <dt>工具</dt><dd>{selectedHistory.tool ?? "—"}</dd>
                        <dt>引擎</dt><dd>{selectedHistory.engine ?? "—"}</dd>
                        <dt>页数</dt><dd>{selectedHistory.pages ? `${selectedHistory.pages} 页` : "—"}</dd>
                        <dt>耗时</dt><dd>{typeof selectedHistory.duration === "number" ? formatDuration(selectedHistory.duration) : "—"}</dd>
                        <dt>结果</dt><dd className={selectedHistory.skipped ? "skip-text" : selectedHistory.error ? "error-text" : ""}>{selectedHistory.error ?? (selectedHistory.skipped ? "已跳过" : "完成")}</dd>
                      </dl>
                      <QualityNotices notices={selectedHistory.notices} />
                      <div className="history-detail-actions">
                        {selectedHistory.output ? <button className="button ghost" onClick={() => IS_TAURI ? invoke("reveal_path", { path: selectedHistory.output }) : undefined}><Icon name="folder_open" size={16} />定位</button> : null}
                        {selectedHistory.output ? <button className="button primary" onClick={() => openPath(selectedHistory.output!)}>打开</button> : null}
                      </div>
                    </aside>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}

          {view === "guide" ? <GuideContent onPickTool={selectTool} engineStatus={engineStatus} engineError={engineError} detecting={engineDetecting} enginePreferences={enginePreferences} onDetect={() => detectEngines(true)} onOpenSettings={() => setView("settings")} /> : null}
          {view === "settings" ? <SettingsContent outputFolder={outputFolder} libreOfficeOverride={libreOfficeOverride} engineStatus={engineStatus} engineError={engineError} engineDetecting={engineDetecting} enginePreferences={enginePreferences} onEnginePreferencesChange={setEnginePreferences} onRedetectEngines={() => detectEngines(true)} tempDirectory={tempDirectory} namingRule={namingRule} conflictPolicy={conflictPolicy} ocrConfidence={ocrConfidence} imageDpi={imageDpi} autoOpenResult={autoOpenResult} historyCount={history.length} onChooseOutputFolder={selectOutputFolder} onChooseLibreOffice={selectLibreOfficePath} onClearLibreOffice={() => setLibreOfficeOverride("")} onChooseTempDirectory={selectTempDirectory} onClearTempDirectory={() => setTempDirectory("")} onNamingRuleChange={setNamingRule} onConflictPolicyChange={setConflictPolicy} onOcrConfidenceChange={setOcrConfidence} onImageDpiChange={setImageDpi} onAutoOpenResultChange={setAutoOpenResult} onShowWelcome={() => { localStorage.removeItem(GUIDE_KEY); setShowWelcome(true); }} onClearHistory={() => setHistory([])} keepHistory={keepHistory} onKeepHistoryChange={setKeepHistory} uiSize={uiSize} onUiSizeChange={setUiSize} uiFont={uiFont} onUiFontChange={setUiFont} extraSection={<DefaultAppSetting available={IS_TAURI} />} onOpenGuide={() => setView("guide")} onOpenAbout={() => setView("about")} /> : null}
          {view === "about" ? <AboutContent onOpenWebsite={() => openUrl("https://www.fornowtoday.com")} onOpenSource={() => openUrl(BRAND.repository)} onContact={() => openUrl(`mailto:${BRAND.email}`)} /> : null}
        </div>
      </main>

      {previewOpen ? <div className="drawer-layer" onMouseDown={(event) => { if (event.currentTarget === event.target) setPreviewOpen(false); }}><aside className="preview-drawer" aria-label="文件预览"><header><div><span>结果预览</span><b>{selectedJob?.name ?? "未选择文件"}</b></div><button className="icon-button" onClick={() => setPreviewOpen(false)} aria-label="关闭预览">×</button></header><FilePreview path={selectedJob?.output ?? selectedJob?.path} onOpenInReader={openReader} /><section className="preview-meta"><span>状态</span><b>{selectedJob ? STATUS_LABEL[selectedJob.status] : "无"}</b><p>{selectedJob?.detail}</p><QualityNotices notices={selectedJob?.notices} /><small>{selectedJob?.output ?? selectedJob?.path}</small></section><footer>{selectedJob?.output ? <button className="button primary" onClick={() => openPath(selectedJob.output!)}>打开结果</button> : null}{outputFolder ? <button className="button ghost" onClick={() => openPath(outputFolder)}>打开文件夹</button> : null}</footer></aside></div> : null}
      {showQuickPicker ? <QuickStartPicker presentationReady={presentationReady || engineStatus === undefined} onClose={() => setShowQuickPicker(false)} onSelect={(id) => { setShowQuickPicker(false); selectTool(id); }} /> : null}
      {toast ? <aside className={`result-toast ${toast.kind}`} role="status" aria-live="polite"><span className="toast-mark">{toast.kind === "success" ? "✓" : "!"}</span><div><b>{toast.title}</b><p>{toast.detail}</p><QualityNotices notices={toast.notices} compact /><small title={toast.path}>{toast.path}</small><div className="toast-actions"><button onClick={() => IS_TAURI ? invoke("reveal_path", { path: toast.path }) : undefined}>打开所在位置</button>{toast.kind === "success" ? <button onClick={() => openPath(toast.path)}>打开结果</button> : null}{toast.engineHelp ? <button onClick={() => { setToast(null); openEngineWizard("toast"); }}>安装转换引擎</button> : null}</div></div><button className="toast-close" onClick={() => setToast(null)} aria-label="关闭提示">×</button></aside> : null}
      {batchPasswordDialog}
      <ConfirmHost />
      {showEngineWizard ? <InstallWizard status={engineStatus} preferences={enginePreferences} detect={() => detectEngines(true)} onClose={() => setShowEngineWizard(false)}
        onResetPreferences={() => setEnginePreferences({ ...enginePreferences, documents: enginePreferences.documents === "builtin" ? "auto" : enginePreferences.documents, spreadsheets: enginePreferences.spreadsheets === "builtin" ? "auto" : enginePreferences.spreadsheets })}
        onChooseLibreOffice={() => selectLibreOfficePath()} onOpenSettings={() => { setShowEngineWizard(false); setView("settings"); }} /> : null}
      {showWelcome ? <WelcomeGuide onClose={() => closeWelcome()} onNeverShow={neverShowWelcome} onGuide={() => closeWelcome("guide")} /> : null}
    </div>
  );
}
