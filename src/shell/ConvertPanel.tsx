// 文档外壳“转换”模式右栏：选一个工具 → 直接在右栏改设置 → “开始”转换当前文档，进度与结果显示在右栏。
// 设置栏与工具页共用 tools/ToolSettings，调用与工具页共用 tools/perFile.runPerFileTool；仍保留“交给工具页”入口。
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { TOOLS, type ToolId } from "../product";
import { Icon, TOOL_ICONS } from "../icons/Icon";
import { QualityNotices, type QualityNoticeItem } from "../components/QualityNotice";
import { parseUnsupported } from "../engines";
import { stampIsEmpty } from "../stamp/StampSettings";
import { cancelConversion, isCancelled, listenConvertProgress, type ConvertProgress } from "../components/convertProgress";
import { PER_FILE, runPerFileTool, type PerFileOutput, type ToolOptions } from "../tools/perFile";
import { needsToolPassword, ToolSettings } from "../tools/ToolSettings";
import { TOOL_LINE } from "../text/tools";
import "../styles/doc-panel.css";

const SECTIONS: { title: string; tint: string; ids: ToolId[] }[] = [
  { title: "转为其他格式", tint: "tint-export", ids: ["pdf-word", "pdf-excel", "pdf-ppt", "pdf-images", "pdf-text", "pdf-markdown"] },
  { title: "文字识别", tint: "tint-ocr", ids: ["ocr-searchable", "ocr-word", "ocr-text"] },
  { title: "处理这个 PDF", tint: "tint-pdf", ids: ["compress-pdf", "stamp-pdf", "split-pdf", "encrypt-pdf", "decrypt-pdf"] },
];

export type DocConversionRecord = { source: string; output?: string; error?: string; skipped?: boolean; notices?: QualityNoticeItem[]; tool: string; engine?: string; pages?: number; duration: number };

type Props = {
  /** 当前文档路径。 */
  path: string | null;
  /** 当前文档的打开密码（阅读器解锁时输入的），没有则为 null。 */
  documentPassword?: string | null;
  pages?: number;
  options: ToolOptions;
  onOptionsChange: (patch: Partial<ToolOptions>) => void;
  /** “保存到”文件夹，空字符串表示与原文件相同位置（与工具页共用）。 */
  outputFolder: string;
  onChooseFolder: () => void;
  onResetFolder: () => void;
  /** 交给工具页（旧入口）：把当前文档加入该工具的队列。 */
  onHandOff: (id: ToolId) => void;
  /** 记一条转换历史；panelVisible = false 时右栏已关闭，由外层提示结果。 */
  onRecord: (record: DocConversionRecord, panelVisible: boolean) => void;
  onOpenResult: (path: string) => void;
  onRevealResult: (path: string) => void;
  presentationReady?: boolean;
};

type RunState =
  | { status: "idle" }
  | { status: "running"; toolId: ToolId; source: string; pages?: number; destination?: string; startedAt: number; jobId: string }
  | { status: "done"; toolId: ToolId; source: string; pages?: number; result: PerFileOutput; duration: number }
  | { status: "failed"; toolId: ToolId; source: string; pages?: number; error: string; skipped: boolean; cancelled?: boolean; duration: number };

/** 右栏关闭再打开时回到上次选的工具。 */
let lastToolId: ToolId | null = null;
/** 最近一次转换：进行中的在右栏关闭、切换文档后也继续；结束后的结果保留到用户收起或开始下一次。 */
let latestRun: RunState = { status: "idle" };
const listeners = new Set<(state: RunState) => void>();
function publish(state: RunState) {
  latestRun = state;
  listeners.forEach((listener) => listener(state));
}
const baseName = (path: string) => path.split(/[\\/]/).pop() || path;
const parentFolder = (path: string) => {
  const index = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return index > 0 ? path.slice(0, index) : path;
};
function formatSeconds(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

export function ConvertPanel(props: Props) {
  const { path, documentPassword, pages, options, onOptionsChange, outputFolder, onChooseFolder, onResetFolder, onHandOff, onRecord, onOpenResult, onRevealResult } = props;
  const [toolId, setToolId] = useState<ToolId | null>(latestRun.status === "running" ? latestRun.toolId : lastToolId);
  const [run, setRun] = useState<RunState>(() => latestRun);
  const [now, setNow] = useState(() => Date.now());
  const resultRef = useRef<HTMLDivElement>(null);
  // 阶段文字 / 页进度（convert-progress 事件）；没有事件时显示不确定进度条
  const [progress, setProgress] = useState<ConvertProgress | null>(null);
  const [cancelling, setCancelling] = useState(false);
  // 只有看着它完成时才画对勾
  const lastStatus = useRef(run.status);
  const [fresh, setFresh] = useState(false);
  useEffect(() => { setFresh(lastStatus.current === "running" && run.status === "done"); lastStatus.current = run.status; }, [run.status]);
  const runningJobId = run.status === "running" ? run.jobId : null;
  useEffect(() => {
    setProgress(null); setCancelling(false);
    if (!runningJobId) return;
    let off: (() => void) | null = null; let gone = false;
    void listenConvertProgress((event) => { if (event.jobId === runningJobId) setProgress(event); }).then((unlisten) => { if (gone) unlisten(); else off = unlisten; });
    return () => { gone = true; off?.(); };
  }, [runningJobId]);
  useEffect(() => { listeners.add(setRun); return () => { listeners.delete(setRun); }; }, []);
  useEffect(() => { lastToolId = toolId; }, [toolId]);
  useEffect(() => {
    if (run.status !== "running") return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [run.status]);
  useEffect(() => { if (run.status !== "idle") resultRef.current?.scrollIntoView({ block: "nearest" }); }, [run.status]);

  const running = run.status === "running";
  const output = run.status === "done" ? run.result.output : "";
  const runTool = run.status === "idle" ? undefined : TOOLS.find((item) => item.id === run.toolId);
  // 任务卡固定显示提交时的文件、页数和保存位置；切换文档或工具不改变归属
  const runCard = run.status === "idle" ? null : (
      <div className={`convert-run ${run.status}`} ref={resultRef} role="status" aria-live="polite">
        <div className="convert-run-source" title={run.source}>
          <Icon name="picture_as_pdf" size={15} />
          <div><span>{baseName(run.source)}</span><em>{run.pages ? `${run.pages} 页 · ` : ""}{runTool?.title}</em></div>
          {running ? null : <button className="convert-run-close" onClick={() => publish({ status: "idle" })} title="收起这条结果" aria-label="收起这条结果"><Icon name="close" size={14} /></button>}
        </div>
        {run.status === "running" ? <>
          <b>{cancelling ? "正在取消…" : progress?.label || "正在处理…"}</b>
          <i className={typeof progress?.percent === "number" ? "convert-progress determinate" : "convert-progress"}><em style={typeof progress?.percent === "number" ? { width: `${Math.max(2, Math.min(100, Math.round(progress.percent)))}%` } : undefined} /></i>
          {run.destination ? <small title={run.destination}>将保存为 {run.destination}</small> : null}
          <small>{progress?.hint ? `${progress.hint}。` : ""}已用 {formatSeconds(now - run.startedAt)}。在本机处理，可继续阅读；切换模式不会中断。</small>
          <div className="convert-run-actions"><button className="button ghost small" disabled={cancelling} onClick={() => { setCancelling(true); void cancelConversion(run.jobId); }}>取消</button></div>
        </> : run.status === "done" ? <>
          <b><svg className={fresh ? "tick fresh" : "tick"} viewBox="0 0 18 18" aria-hidden="true"><path d="M3.5 9.5l4 4 7-8" pathLength="1" /></svg>{run.result.detail}</b>
          <small title={output}>{baseName(output)} · 用时 {formatSeconds(run.duration)}</small>
          <QualityNotices notices={run.result.notices} />
          <div className="convert-run-actions">
            <button className="button ghost small" onClick={() => onOpenResult(output)}>打开结果</button>
            <button className="button ghost small" onClick={() => onRevealResult(output)}>打开所在位置</button>
          </div>
        </> : <>
          <b><Icon name="info" size={16} />{run.cancelled ? "已取消" : run.skipped ? "已跳过" : "处理失败"}</b>
          <small className="convert-error">{run.error}</small>
        </>}
      </div>
  );

  const tool = toolId ? TOOLS.find((item) => item.id === toolId) : undefined;
  if (!tool || !toolId) {
    return (
      <div className="convert-panel">
        {runCard}
        {SECTIONS.map((section) => (
          <section key={section.title} className={section.tint}>
            <h3>{section.title}</h3>
            {section.ids.map((id) => {
              const item = TOOLS.find((entry) => entry.id === id);
              if (!item) return null;
              return (
                <button key={id} className="convert-item" onClick={() => setToolId(id)}>
                  <Icon name={TOOL_ICONS[id]} size={16} />
                  <span><b>{item.title}</b><small>{TOOL_LINE[id]}</small></span>
                </button>
              );
            })}
          </section>
        ))}
      </div>
    );
  }

  const spec = PER_FILE[toolId];
  const otherRunning = run.status === "running" && (run.toolId !== toolId || run.source !== path);
  const missingPassword = needsToolPassword(toolId) && !options.password;
  const missingStamp = toolId === "stamp-pdf" && stampIsEmpty(options.stampOptions);
  const blocker = !path ? "请先打开一个 PDF" : missingPassword ? (toolId === "decrypt-pdf" ? "请先输入原 PDF 密码" : "请先设置 PDF 密码") : missingStamp ? "请先添加水印文字、图片或页码" : "";

  async function start() {
    if (!path || !spec || !toolId || !tool || running || blocker) return;
    const source = path;
    const name = baseName(source);
    const startedAt = Date.now();
    const jobId = `doc-${startedAt}`;
    const state = { status: "running" as const, toolId, source, pages, startedAt, jobId };
    publish(state);
    setNow(startedAt);
    const record = { source, tool: tool.title, pages };
    try {
      const destination = await invoke<string>("resolve_output_path", { directory: outputFolder || parentFolder(source), fileName: `${name.replace(/\.[^.]+$/, "")}${spec.suffix}.${spec.extension}`, conflict: options.conflictPolicy });
      publish({ ...state, destination });
      const result = await runPerFileTool(toolId, { path: source, name, password: documentPassword ?? null }, destination, options, jobId);
      const duration = Date.now() - startedAt;
      onRecord({ ...record, output: result.output, notices: result.notices.length ? result.notices : undefined, engine: result.engine || undefined, duration }, listeners.size > 0);
      publish({ status: "done", toolId, source, pages, result, duration });
    } catch (reason) {
      const detail = String(reason);
      if (isCancelled(reason)) { publish({ status: "failed", toolId, source, pages, error: "已取消，未保留不完整的输出。", skipped: false, cancelled: true, duration: Date.now() - startedAt }); return; }
      const unsupported = parseUnsupported(detail);
      const skipped = Boolean(unsupported) || detail.includes("SKIP_EXISTS");
      const error = unsupported ? `已跳过：${unsupported}` : detail.includes("SKIP_EXISTS") ? "已跳过：输出文件已存在（“同名文件处理”为跳过）" : detail;
      const duration = Date.now() - startedAt;
      onRecord({ ...record, error, skipped: skipped || undefined, duration }, listeners.size > 0);
      publish({ status: "failed", toolId, source, pages, error, skipped, duration });
    }
  }

  return (
    <div className="convert-panel convert-detail">
      <button className="convert-back" onClick={() => setToolId(null)} disabled={running && !otherRunning}><Icon name="arrow_back" size={16} />全部转换工具</button>
      <h3 className={`convert-title tint-${tool.group}`}><Icon name={TOOL_ICONS[toolId]} size={18} />{tool.title}</h3>
      <p className="convert-desc">{TOOL_LINE[toolId]}</p>
      <div className="convert-file" title={path ?? ""}><Icon name="picture_as_pdf" size={15} /><span>{path ? baseName(path) : "未打开文档"}</span>{pages ? <em>{pages} 页</em> : null}</div>
      <fieldset className="convert-settings" disabled={running}>
        <ToolSettings toolId={toolId} options={options} onChange={onOptionsChange} stampSource={path ? { path, name: baseName(path), password: documentPassword } : null} />
      </fieldset>
      <div className="field convert-save">
        <span>保存到</span>
        <div className="convert-save-row">
          <Icon name="folder" size={15} />
          <b title={outputFolder || "与原文件相同位置"}>{outputFolder || "与原文件相同位置"}</b>
          <button className="text-link" onClick={onChooseFolder} disabled={running}>更改</button>
          {outputFolder ? <button className="text-link muted" onClick={onResetFolder} disabled={running} title="改回与原文件相同位置">还原</button> : null}
        </div>
      </div>
      {runCard}
      {otherRunning ? <p className="convert-note">上面的转换还没结束，完成后才能开始新的转换。</p> : null}
      <footer className="convert-actions">
        <button className="button ghost" onClick={() => onHandOff(toolId)} disabled={!path || running} title="把当前文档加入工具页的队列，可与其他文件一起批量处理">交给工具页</button>
        <button className="button primary" onClick={() => void start()} disabled={Boolean(blocker) || running} title={blocker || `转换 ${path ? baseName(path) : ""}`}><Icon name="play_arrow" size={16} />{otherRunning ? "等待上一个完成" : running ? "处理中…" : "开始"}</button>
      </footer>
      {blocker && path ? <p className="convert-blocker">{blocker}</p> : null}
    </div>
  );
}
