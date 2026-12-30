import { useEffect } from "react";
import type { ToolId } from "../product";
import { GROUP_COPY, TOOLS } from "../product";
import { BRAND } from "../brand";
import { GROUP_ICONS, Icon, TOOL_ICONS } from "../icons/Icon";
import { engineAdvice, groupState, planFor, type EnginePreferences, type EngineStatus } from "../engines";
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

export function QuickStartPicker({ presentationReady, onClose, onSelect }: { presentationReady: boolean; onClose: () => void; onSelect: (id: ToolId) => void }) {
  const groups = Object.keys(GROUP_COPY) as Array<keyof typeof GROUP_COPY>;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-layer" role="dialog" aria-modal="true" aria-labelledby="quick-picker-title" onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}>
      <section className="quick-picker-card">
        <header><div><p className="eyebrow">快速开始</p><h1 id="quick-picker-title">你想处理什么？</h1><p>选择功能后，再添加文件。</p></div><button className="icon-button" onClick={onClose} aria-label="关闭功能选择">×</button></header>
        {!presentationReady ? <aside className="quick-engine-note"><span>!</span><div><b>PowerPoint 转 PDF 暂不可用</b><small>需要 Microsoft Office 或 WPS。Word、Excel 会使用内置简易版式。</small></div></aside> : null}
        <div className="quick-picker-groups">
          {groups.map((group) => <section key={group}><h2><span className="mini-tool-icon"><Icon name={GROUP_ICONS[group]} size={16} /></span>{GROUP_COPY[group].title}</h2><div>{TOOLS.filter((tool) => tool.group === group).map((tool) => {
            const locked = PRESENTATION_TOOLS.has(tool.id) && !presentationReady;
            return <button key={tool.id} className={locked ? "quick-tool locked" : "quick-tool"} disabled={locked} onClick={() => onSelect(tool.id)}><span><Icon name={TOOL_ICONS[tool.id]} size={16} /></span><b>{tool.title}</b><small>{locked ? "需要 Office 或 WPS" : "选择"}</small>{locked ? <i><Icon name="lock" size={14} /></i> : null}</button>;
          })}</div></section>)}
        </div>
      </section>
    </div>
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
          {ready ? <p className="guide-engine-ok">✓ 一切就绪：三类 Office 文件都能完整转换。</p> : null}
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
