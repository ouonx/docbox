// 批量工具共用的文件表格：文件 / 页数 / 状态 / 操作。
// 只负责显示和触发回调，处理逻辑仍在 App。
import type { QualityNoticeItem } from "./QualityNotice";
import { Icon } from "../icons/Icon";

export type QueueJob = {
  id: number;
  name: string;
  path: string;
  status: "waiting" | "running" | "paused" | "completed" | "failed" | "cancelled" | "skipped";
  progress: number;
  detail: string;
  output?: string;
  notices?: QualityNoticeItem[];
  pages?: number | null;
  locked?: boolean;
  password?: string;
  /** 阶段补充说明（悬停显示） */
  hint?: string;
};

type Props = {
  jobs: QueueJob[];
  selectedId: number | null;
  accepts: string;
  /** 可调整顺序（合并类工具） */
  reorder: boolean;
  /** 解密工具用设置里的密码，加密文件不显示“需要密码” */
  ignoreLock: boolean;
  matches: (job: QueueJob) => boolean;
  onSelect: (id: number) => void;
  onPreview: (id: number) => void;
  onAdd: () => void;
  onOpen: (path: string) => void;
  onReveal: (path: string) => void;
  onCancel: () => void;
  onRemove: (id: number) => void;
  onRetry: (id: number) => void;
  onUnlock: (job: QueueJob) => void;
  onMove: (id: number, offset: -1 | 1) => void;
};

function fileIcon(path: string) {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return "picture_as_pdf";
  if (["doc", "docx"].includes(ext)) return "description";
  if (["xls", "xlsx", "csv"].includes(ext)) return "table";
  if (["ppt", "pptx"].includes(ext)) return "slideshow";
  if (["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"].includes(ext)) return "image";
  return "notes";
}

function StatusCell({ job, fits, needsPassword }: { job: QueueJob; fits: boolean; needsPassword: boolean }) {
  if (!fits) return <span className="q-tag muted" title="当前工具不支持这个格式">格式不符</span>;
  if (needsPassword) return <span className="q-tag bad"><Icon name="lock" size={12} />需要密码</span>;
  switch (job.status) {
    case "running":
      // 阶段文字来自后端 convert-progress 事件（如“正在启动 Word…”“正在识别 3/200 页”），过长时省略，悬停看全文与补充说明
      return <span className="q-progress" title={[job.detail, job.hint].filter(Boolean).join(" · ")}><i><em style={{ width: `${job.progress}%` }} /></i><b>{job.progress}% · {job.detail.replace(/^正在/, "") || "处理中"}</b></span>;
    case "completed": {
      const ocr = job.notices?.some((notice) => notice.code === "ocr" || notice.code === "ocr-low-confidence");
      const tip = job.notices?.map((notice) => `${notice.label}：${notice.text}`).join("\n") || job.detail;
      return ocr ? <span className="q-tag warn" title={tip}><Icon name="check" size={12} />完成 · 含 OCR 页</span> : <span className="q-tag ok" title={tip}><Icon name="check" size={12} />完成</span>;
    }
    case "failed": return <span className="q-tag bad" title={job.detail}>失败</span>;
    case "cancelled": return <span className="q-tag bad" title={job.detail}>已取消</span>;
    case "skipped": return <span className="q-tag muted" title={job.detail}>已跳过</span>;
    case "paused": return <span className="q-tag muted">已暂停</span>;
    default: return <span className="q-tag muted">等待中</span>;
  }
}

export function BatchQueue(props: Props) {
  const { jobs, selectedId } = props;
  return (
    <div className="q-table" role="table" aria-label="待处理文件">
      <div className="q-row q-head" role="row"><span>文件（{jobs.length}）</span><span>页数</span><span>状态</span><span>操作</span></div>
      {jobs.map((job, index) => {
        const fits = props.matches(job);
        const needsPassword = Boolean(job.locked && !job.password && !props.ignoreLock && (job.status === "waiting" || job.status === "paused"));
        const link = (label: string, onClick: () => void, className = "") => <button className={`q-link ${className}`} onClick={(event) => { event.stopPropagation(); onClick(); }}>{label}</button>;
        let actions;
        if (needsPassword) actions = <>{link("输入密码", () => props.onUnlock(job))}<span className="q-dot">·</span>{link("移除", () => props.onRemove(job.id), "muted")}</>;
        else if (job.status === "completed" && job.output) actions = <>{link("打开", () => props.onOpen(job.output!))}<span className="q-dot">·</span>{link("定位", () => props.onReveal(job.output!))}</>;
        else if (job.status === "running") actions = link("取消", props.onCancel, "muted");
        else if (job.status === "failed" || job.status === "cancelled") actions = <>{link("重试", () => props.onRetry(job.id))}<span className="q-dot">·</span>{link("移除", () => props.onRemove(job.id), "muted")}</>;
        else actions = link("移除", () => props.onRemove(job.id), "muted");
        return (
          <div key={job.id} role="row" className={`q-row${job.id === selectedId ? " selected" : ""}${fits ? "" : " unfit"}`} onClick={() => props.onSelect(job.id)} onDoubleClick={() => props.onPreview(job.id)} title={job.path}>
            <span className="q-file"><Icon name={fileIcon(job.path)} size={16} /><b>{job.name}</b></span>
            <span className="q-pages">{typeof job.pages === "number" ? job.pages : "—"}</span>
            <span className="q-status"><StatusCell job={job} fits={fits} needsPassword={needsPassword} /></span>
            <span className="q-actions">
              {props.reorder && job.status !== "running" ? <span className="q-move">
                <button onClick={(event) => { event.stopPropagation(); props.onMove(job.id, -1); }} disabled={index === 0} title="上移" aria-label="上移"><Icon name="keyboard_arrow_down" size={16} className="rot-180" /></button>
                <button onClick={(event) => { event.stopPropagation(); props.onMove(job.id, 1); }} disabled={index === jobs.length - 1} title="下移" aria-label="下移"><Icon name="keyboard_arrow_down" size={16} /></button>
              </span> : null}
              {actions}
            </span>
          </div>
        );
      })}
      <button className={jobs.length === 0 ? "q-drop empty" : "q-drop"} onClick={props.onAdd}>
        <Icon name={jobs.length === 0 ? "upload_file" : "add"} size={jobs.length === 0 ? 22 : 16} />
        <span><b>{jobs.length === 0 ? "点击选择，或将文件、文件夹拖到这里" : "拖入更多文件或文件夹"}</b>{jobs.length === 0 ? <small>支持：{props.accepts}</small> : null}</span>
      </button>
    </div>
  );
}
