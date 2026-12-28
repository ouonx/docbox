// 统一“质量提示”组件：任务卡片、结果预览、结果提示、历史记录共用同一样式。
// 数据来自后端命令返回的 notices 字段：{ code, label, level, text, file? }。
import { openEngineWizard } from "../engine-wizard/bus";

export type QualityNoticeItem = {
  code: string;
  label: string;
  level: "warning" | "info";
  text: string;
  file?: string;
};

/** 兼容后端返回字符串（旧命令）或 { destination, notices } 对象。 */
export function normalizeNotices(value: unknown): QualityNoticeItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const notice = item as Partial<QualityNoticeItem>;
    if (!notice.code || !notice.text) return [];
    return [{ code: String(notice.code), label: String(notice.label || "提示"), level: notice.level === "warning" ? "warning" : "info", text: String(notice.text), file: notice.file ? String(notice.file) : undefined }];
  });
}

const HELP: Record<string, string> = {
  "simple-docx": "想要和原文件一样的效果：装一个免费的 WPS 或 LibreOffice，再转换一次。",
  "simple-sheet": "想要和原文件一样的效果：装一个免费的 WPS 或 LibreOffice，再转换一次。",
};

export function QualityNotices({ notices, compact = false }: { notices?: QualityNoticeItem[]; compact?: boolean }) {
  if (!notices || notices.length === 0) return null;
  return (
    <ul className={compact ? "quality-notices compact" : "quality-notices"} aria-label="质量提示">
      {notices.map((notice, index) => (
        <li key={`${notice.code}-${notice.file ?? ""}-${index}`} className={`quality-notice level-${notice.level}`} title={compact ? `${notice.file ? `${notice.file}：` : ""}${notice.text}` : undefined}>
          <b>{notice.level === "warning" ? "!" : "i"} {notice.label}</b>
          {compact ? null : <span>{notice.file ? <em>{notice.file}：</em> : null}{notice.text}{HELP[notice.code] ? <small>{HELP[notice.code]}<button className="text-link" onClick={() => openEngineWizard("notice")}>安装转换引擎</button></small> : null}</span>}
          {compact && HELP[notice.code] ? <button className="text-link quality-notice-action" onClick={() => openEngineWizard("notice")}>想要原样效果？安装引擎</button> : null}
        </li>
      ))}
    </ul>
  );
}
