import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { ToolId } from "../product";
import { GROUP_COPY, TOOLS } from "../product";
import { BRAND } from "../brand";
import { GROUP_ICONS, Icon } from "../icons/Icon";
import { engineAdvice, groupState, planFor, type EnginePreferences, type EngineStatus } from "../engines";
import { FIND_TEXT } from "../text/dialogs";
import { Layer } from "./Layer";
import { EngineAdviceList } from "./EngineAdvice";
import { WelcomeCards } from "../guide/WelcomeCards";
import { GuidePage } from "../guide/GuidePage";
import { openEngineWizard } from "../engine-wizard/bus";

// 只有 PPT/PPTX 在没有 Office/WPS（或 LibreOffice）时完全不可用；Word/Excel 有内置简易回退
const PRESENTATION_TOOLS = new Set<ToolId>(["ppt-pdf"]);

export function FntMark({ compact = false }: { compact?: boolean }) {
  return (
    <div className={compact ? "fnt-mark compact" : "fnt-mark"} aria-label={BRAND.fullName}>
      <span className="brand-glyph" aria-hidden="true" />
      {compact ? null : <div><b>{BRAND.name}</b><small>{BRAND.chineseName}</small></div>}
    </div>
  );
}

/** 查找工具：输入名字过滤，方向键选，回车进入。 */
export function QuickStartPicker({ presentationReady, onClose, onSelect }: { presentationReady: boolean; onClose: () => void; onSelect: (id: ToolId) => void }) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(-1);
  const word = query.trim().toLowerCase();
  const groups = (Object.keys(GROUP_COPY) as Array<keyof typeof GROUP_COPY>)
    .map((group) => ({ group, tools: TOOLS.filter((tool) => tool.group === group && (!word || `${tool.title}${GROUP_COPY[group].title}`.toLowerCase().includes(word))) }))
    .filter((item) => item.tools.length);
  const locked = (id: ToolId) => PRESENTATION_TOOLS.has(id) && !presentationReady;
  const open = groups.flatMap((item) => item.tools).filter((tool) => !locked(tool.id));
  const aim = open[at]?.id;
  function onKeyDown(event: ReactKeyboardEvent) {
    if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && aim && event.target instanceof HTMLInputElement) { event.preventDefault(); onSelect(aim); return; }
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step && open.length) { event.preventDefault(); setAt((current) => current < 0 ? (step > 0 ? 0 : open.length - 1) : (current + step + open.length) % open.length); }
  }
  return (
    <Layer className="modal-layer" role="dialog" aria-modal="true" aria-labelledby="quick-picker-title" onKeyDown={onKeyDown} onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}>
      <section className="find-card">
        <header><h1 id="quick-picker-title">{FIND_TEXT.title}</h1><button className="icon-button" onClick={onClose} aria-label={FIND_TEXT.close}><Icon name="close" /></button></header>
        <label className="find-box"><Icon name="search" size={16} /><input value={query} autoFocus placeholder={FIND_TEXT.hint} aria-label={FIND_TEXT.label} onChange={(event) => { setQuery(event.currentTarget.value); setAt(event.currentTarget.value.trim() ? 0 : -1); }} /></label>
        <div className="find-groups">
          {groups.map(({ group, tools }) => (
            <section key={group} className={`tint-${group}`}>
              <h2><Icon name={GROUP_ICONS[group]} size={16} />{GROUP_COPY[group].title}</h2>
              <div>{tools.map((tool) => <button key={tool.id} className={aim === tool.id ? "aim" : ""} disabled={locked(tool.id)} title={locked(tool.id) ? FIND_TEXT.locked : undefined} onClick={() => onSelect(tool.id)}>{tool.title}{locked(tool.id) ? <Icon name="lock" size={13} /> : null}</button>)}</div>
            </section>
          ))}
          {groups.length ? null : <p>{FIND_TEXT.none}</p>}
        </div>
      </section>
    </Layer>
  );
}

export function WelcomeGuide({ onClose, onNeverShow, onGuide }: { onClose: () => void; onNeverShow: () => void; onGuide: () => void }) {
  return <WelcomeCards mark={<FntMark />} onClose={onClose} onNeverShow={onNeverShow} onGuide={onGuide} />;
}

const GUIDE_CATEGORIES: { ext: string; title: string; formats: string }[] = [
  { ext: "docx", title: "Word 文档", formats: "DOC · DOCX" },
  { ext: "xlsx", title: "Excel 表格", formats: "XLS · XLSX · CSV" },
  { ext: "pptx", title: "PPT 演示", formats: "PPT · PPTX" },
];

const GUIDE_ENGINES = [
  { name: "Microsoft Office", tag: "效果最好", text: "版式、字体、图表与原文件一致。装了就会优先使用。" },
  { name: "WPS", tag: "效果很好", text: "没有 Office 时自动使用，绝大多数文件与原文件一致。" },
  { name: "LibreOffice", tag: "可选", text: "免费软件，复杂排版可能有偏差，作为前两者之后的备选。" },
  { name: "内置简易版式", tag: "保底", text: "不用装任何软件，但页眉页脚、文本框、图表可能丢失；PPT 无法使用。" },
];

/** 教程“转换为 PDF”一章里的引擎检测小节：检测结果、转换方案、引擎优先顺序。 */
function GuideEngineSection({ onDetect, onOpenSettings, engineStatus, engineError, detecting, enginePreferences }: {
  engineStatus: EngineStatus | null | undefined;
  engineError?: string | null;
  detecting: boolean;
  enginePreferences: EnginePreferences;
  onDetect: () => void;
  onOpenSettings: () => void;
}) {
  const advice = engineAdvice(engineStatus, engineError);
  const ready = Boolean(engineStatus) && !advice.some((item) => item.tone === "warn") && GUIDE_CATEGORIES.every(({ ext }) => { const plan = planFor(ext, engineStatus, enginePreferences); return plan?.supported && !plan.simplified; });
  const libre = engineStatus === undefined ? { text: "检测中", tone: "pending" } : engineStatus?.engines.libreoffice?.available ? { text: "已安装", tone: "ok" } : { text: "未安装（可选）", tone: "missing" };
  const groups = [
    { label: "Microsoft Office", ...groupState(engineStatus, "office") },
    { label: "WPS", ...groupState(engineStatus, "wps") },
    { label: "LibreOffice", ...libre },
  ];
  return (
    <>
      <h3>先确认 Office 文件能转好</h3>
      <p className="gd-lead">Word、Excel、PPT 转 PDF 时，DocBox 会借用这台电脑上的 Office 或 WPS 来排版，效果和原文件一致。没找到时只能用内置简易版式，PPT 无法转换。</p>
      <section className="guide-engine-hero">
        <div className="guide-engine-intro">
          <p className="eyebrow">转换引擎检测</p>
          <div className="guide-engine-actions">
            <button className="button primary" disabled={detecting} onClick={onDetect}>{detecting ? "正在检测…" : "一键检测"}</button>
            <span>{detecting ? "只读取系统登记信息，几秒内完成" : engineStatus?.detectedAt ? `上次检测：${engineStatus.detectedAt.replace("T", " ")}` : "安装或卸载 Office / WPS 后请重新检测"}</span>
          </div>
        </div>
        <div className="guide-engine-result">
          <div className="guide-engine-groups">
            {groups.map((group) => <div key={group.label}><span>{group.label}</span><b className={`tone-${group.tone}`}>{group.text}</b></div>)}
          </div>
          <div className="guide-engine-plan">
            {GUIDE_CATEGORIES.map(({ ext, title, formats }) => {
              const plan = engineStatus ? planFor(ext, engineStatus, enginePreferences) : undefined;
              const [text, tone] = engineStatus === undefined ? ["检测中…", "pending"]
                : engineStatus === null ? ["无法确定", "warn"]
                : !plan || !plan.supported ? ["无法转换", "warn"]
                : plan.simplified ? [`${plan.label}（效果有偏差）`, "warn"]
                : [`用 ${plan.label} 转换`, "ok"];
              return <div key={ext}><span><b>{title}</b><small>{formats}</small></span><em className={`tone-${tone}`}>{text}</em></div>;
            })}
          </div>
          {ready ? <p className="guide-engine-ok">一切就绪：三类 Office 文件都能完整转换。</p> : null}
        </div>
      </section>

      <section className="guide-block guide-no-engine">
        <h4>没有 Office 怎么办</h4>
        <p className="guide-block-lead">装一个免费软件就能完整转换。打开安装向导后，照着做，装好时 DocBox 会自动发现。</p>
        <ul className="guide-no-engine-list">
          <li><b>WPS 个人版<em>推荐</em></b><span>免费，中文文档还原最好，三类都能转；个人版有广告。</span></li>
          <li><b>LibreOffice<em>无广告</em></b><span>免费开源，三类都能转；复杂排版可能有偏差。</span></li>
          <li><b>什么都不装</b><span>Word、Excel 用简易版式（页眉页脚、文本框、图表可能丢失）；PPT 和旧格式 DOC、XLS 转不了。</span></li>
          <li><b>在别的电脑上转</b><span>在装了 Office 的电脑上用 Word / PPT“另存为 PDF”，再用 DocBox 处理。</span></li>
        </ul>
        <button className="button primary small" onClick={() => openEngineWizard("guide")}>打开安装向导</button>
      </section>

      {advice.length > 0 ? <section className="guide-block"><h4>建议</h4><EngineAdviceList items={advice} /><button className="text-link" onClick={onOpenSettings}>去设置里手动指定引擎</button></section> : null}

      <section className="guide-block">
        <h4>会用哪个引擎</h4>
        <p className="guide-block-lead">按下面的顺序自动选择，用第一个可用的。也可以在“设置 → 转换引擎”里手动指定。</p>
        <ol className="guide-engine-order">
          {GUIDE_ENGINES.map((item, index) => <li key={item.name}><i>{index + 1}</i><div><b>{item.name}<em>{item.tag}</em></b><p>{item.text}</p></div></li>)}
        </ol>
        <p className="guide-block-note">PDF 处理、OCR 文字识别、图片和文本转 PDF 都已内置，不需要 Office 或 WPS。</p>
      </section>
    </>
  );
}

export function GuideContent({ onPickTool, engineStatus, engineError, detecting, enginePreferences, onDetect, onOpenSettings }: {
  onPickTool: (id: ToolId) => void;
  engineStatus: EngineStatus | null | undefined;
  engineError?: string | null;
  detecting: boolean;
  enginePreferences: EnginePreferences;
  onDetect: () => void;
  onOpenSettings: () => void;
}) {
  return (
    <div className="guide-page guide-simple">
      <GuidePage onPickTool={onPickTool} engineSection={<GuideEngineSection engineStatus={engineStatus} engineError={engineError} detecting={detecting} enginePreferences={enginePreferences} onDetect={onDetect} onOpenSettings={onOpenSettings} />} />
    </div>
  );
}
