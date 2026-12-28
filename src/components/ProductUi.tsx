import { useEffect, useState, type ReactNode } from "react";
import { openLocalPdf, renderThumbnail, RenderQueue } from "../reader/pdfjs";
import type { ToolDefinition, ToolId } from "../product";
import { GROUP_COPY, TOOLS } from "../product";
import { BRAND } from "../brand";
import { GROUP_ICONS, Icon, TOOL_ICONS } from "../icons/Icon";
import { CATEGORY_COPY, ENGINE_ORDER, engineAdvice, groupState, planFor, type EngineAdvice, type EngineCategory, type EnginePreference, type EnginePreferences, type EngineStatus } from "../engines";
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

export function ToolGrid({ tools, onSelect }: { tools: ToolDefinition[]; onSelect: (id: ToolId) => void }) {
  return (
    <div className="tool-grid">
      {tools.map((tool) => (
        <button className="tool-card" key={tool.id} onClick={() => onSelect(tool.id)}>
          <span className="tool-icon"><Icon name={TOOL_ICONS[tool.id]} /></span>
          <span className="tool-copy">
            <span className="tool-title">{tool.title}{tool.badge ? <em>{tool.badge}</em> : null}</span>
            <span className="tool-description">{tool.description}</span>
            <span className="tool-formats">{tool.accepts}</span>
          </span>
          <span className="tool-arrow" aria-hidden="true"><Icon name="keyboard_arrow_down" size={16} className="rot-270" /></span>
        </button>
      ))}
    </div>
  );
}

export function HomeToolBoard({ engineStatus, presentationReady, onSelect }: { engineStatus: EngineStatus | null | undefined; presentationReady: boolean; onSelect: (id: ToolId) => void }) {
  const groups = Object.keys(GROUP_COPY) as Array<keyof typeof GROUP_COPY>;
  const lockedTool = (id: ToolId) => PRESENTATION_TOOLS.has(id) && engineStatus !== undefined && !presentationReady;
  return (
    <section className="home-section home-tool-board">
      <header className="home-section-head"><h2>工具</h2><span>{TOOLS.length} 个</span></header>
      <div className="function-groups">
        {groups.map((group) => {
          const tools = TOOLS.filter((tool) => tool.group === group);
          return (
            <article className="function-group" key={group}>
              <header><span className="function-group-icon"><Icon name={GROUP_ICONS[group]} size={18} /></span><h3>{GROUP_COPY[group].title}</h3></header>
              <div className="function-chips">
                {tools.map((tool) => {
                  const locked = lockedTool(tool.id);
                  return <button key={tool.id} className={locked ? "function-chip locked" : "function-chip"} onClick={() => (locked ? openEngineWizard("home-tool") : onSelect(tool.id))} title={locked ? "需要 WPS 或 LibreOffice，点击打开安装向导" : tool.description}>{locked ? <Icon name="lock" size={12} /> : null}{tool.title.replace(/^PDF 转 /, "转 ").replace(/ 转 PDF$/, "")}</button>;
                })}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

/** 首页“转换引擎”卡片：保留 P0-3 的引擎状态与“PPT 需要 Office/WPS”提示。 */
export function EngineCard({ engineStatus, engineError, detecting, presentationReady, onRedetect, onOpenSettings, onAbout }: { engineStatus: EngineStatus | null | undefined; engineError?: string | null; detecting: boolean; presentationReady: boolean; onRedetect: () => void; onOpenSettings: () => void; onAbout: () => void }) {
  const has = (...ids: string[]) => ids.some((id) => engineStatus?.engines[id]?.available);
  const state = (ok: boolean, okText = "已安装", missing = "未检测到") => engineStatus === undefined ? { text: "检测中", tone: "pending" } : engineStatus === null ? { text: "未知", tone: "missing" } : ok ? { text: okText, tone: "ok" } : { text: missing, tone: "missing" };
  const advice = engineAdvice(engineStatus, engineError)[0];
  const rows = [
    { label: "Microsoft Office", ...groupState(engineStatus, "office") },
    { label: "WPS", ...groupState(engineStatus, "wps") },
    { label: "内置 PDF / OCR", text: "可用", tone: "ok" },
    { label: "LibreOffice（可选）", ...state(has("libreoffice"), "已安装", "未使用") },
  ];
  return (
    <section className="engine-card">
      <header><h2>转换引擎</h2><button className="text-link" onClick={onRedetect} disabled={detecting}>{detecting ? "检测中…" : "检测"}</button></header>
      <ul>{rows.map((row) => <li key={row.label}><span>{row.label}</span><b className={`tone-${row.tone}`}>{row.text}</b></li>)}</ul>
      {advice ? <p className="engine-card-warn"><Icon name="info" size={14} /><span><b>{advice.title}</b>{advice.tone === "warn" ? "，到设置里看怎么处理。" : "：PPT 转不了，Word、Excel 只能用简易版式。装一个免费的 WPS 或 LibreOffice 就能完整转换。"}</span>{advice.tone === "warn" ? <button className="text-link" onClick={onOpenSettings}>查看</button> : <button className="text-link" onClick={() => openEngineWizard("home")}>安装转换引擎</button>}</p>
        : engineStatus !== undefined && !presentationReady ? <p className="engine-card-warn"><Icon name="info" size={14} />PPT 需要 Office、WPS 或 LibreOffice；Word、Excel 会使用内置简易版式。<button className="text-link" onClick={() => openEngineWizard("home")}>安装转换引擎</button></p> : null}
      <footer><span>{BRAND.name} {BRAND.version}</span><button className="text-link" onClick={onAbout}>关于</button></footer>
    </section>
  );
}

export type RecentFile = { path: string; time: number };

function recentTime(time: number) {
  const date = new Date(time);
  const now = new Date();
  const hm = date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return `今天 ${hm}`;
  const yesterday = new Date(now.getTime() - 86_400_000);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${hm}`;
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

// 首页缩略图：首页显示后才渲染，只渲染第 1 页、小尺寸，一次一个；文件不存在或加密时显示占位，不弹密码框。
const recentThumbs = new Map<string, string | null>();
const recentQueue = new RenderQueue(1);
function useRecentThumb(path: string) {
  const [url, setUrl] = useState<string | null | undefined>(() => recentThumbs.get(path));
  useEffect(() => {
    if (recentThumbs.has(path)) { setUrl(recentThumbs.get(path)); return; }
    let alive = true;
    const timer = window.setTimeout(() => {
      recentQueue.run(async () => {
        if (recentThumbs.has(path)) return recentThumbs.get(path) ?? null;
        let opened: Awaited<ReturnType<typeof openLocalPdf>> | null = null;
        try {
          opened = await openLocalPdf(path, () => Promise.resolve(null));
          const { url: rendered } = await renderThumbnail(opened.doc, 1, 62);
          recentThumbs.set(path, rendered);
          return rendered;
        } catch {
          recentThumbs.set(path, null);
          return null;
        } finally {
          void opened?.task.destroy();
        }
      }).then((value) => { if (alive) setUrl(value); }).catch(() => { if (alive) setUrl(null); });
    }, 300);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [path]);
  return url;
}

function RecentCard({ file, onOpen }: { file: RecentFile; onOpen: (path: string) => void }) {
  const thumb = useRecentThumb(file.path);
  const name = file.path.split(/[\\/]/).pop() || file.path;
  return (
    <button className="recent-file" onClick={() => onOpen(file.path)} title={file.path}>
      {thumb ? <span className="recent-paper has-thumb" aria-hidden="true"><img src={thumb} alt="" /></span> : <span className="recent-paper" aria-hidden="true"><i /><i /><i /><i /></span>}
      <b>{name}</b>
      <small>{recentTime(file.time)}</small>
    </button>
  );
}

export function RecentFiles({ files, onOpen, onClear }: { files: RecentFile[]; onOpen: (path: string) => void; onClear: () => void }) {
  return (
    <section className="home-section">
      <header className="home-section-head"><h2>最近文件</h2>{files.length ? <button className="text-link" onClick={onClear}>清除最近文件</button> : null}</header>
      {files.length === 0 ? <p className="home-empty">在阅读器里打开过的 PDF 会显示在这里。</p> : (
        <div className="recent-files">
          {files.map((file) => <RecentCard key={file.path} file={file} onOpen={onOpen} />)}
        </div>
      )}
    </section>
  );
}

export function QuickStartPicker({ presentationReady, onClose, onSelect }: { presentationReady: boolean; onClose: () => void; onSelect: (id: ToolId) => void }) {
  const groups = Object.keys(GROUP_COPY) as Array<keyof typeof GROUP_COPY>;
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

type SettingsContentProps = {
  outputFolder: string;
  libreOfficeOverride: string;
  engineStatus: EngineStatus | null | undefined;
  engineDetecting: boolean;
  /** 检测失败（转换组件没能运行）时的原始错误，用于说明原因 */
  engineError?: string | null;
  enginePreferences: EnginePreferences;
  onEnginePreferencesChange: (value: EnginePreferences) => void;
  onRedetectEngines: () => void;
  tempDirectory: string;
  namingRule: string;
  conflictPolicy: "rename" | "overwrite" | "skip";
  ocrConfidence: number;
  imageDpi: number;
  autoOpenResult: boolean;
  historyCount: number;
  onChooseOutputFolder: () => void;
  onChooseLibreOffice: () => void;
  onClearLibreOffice: () => void;
  onChooseTempDirectory: () => void;
  onClearTempDirectory: () => void;
  onNamingRuleChange: (value: string) => void;
  onConflictPolicyChange: (value: "rename" | "overwrite" | "skip") => void;
  onOcrConfidenceChange: (value: number) => void;
  onImageDpiChange: (value: number) => void;
  onAutoOpenResultChange: (value: boolean) => void;
  onShowWelcome: () => void;
  onClearHistory: () => void;
  /** v0.7.1 #11：关闭后不再记录转换历史（已有记录保留，可手动清空） */
  keepHistory: boolean;
  onKeepHistoryChange: (value: boolean) => void;
  /** v0.7.1 #10：界面字号 */
  uiSize: UiSize;
  onUiSizeChange: (value: UiSize) => void;
  /** v0.7.6：界面中文字体 */
  uiFont: UiFont;
  onUiFontChange: (value: UiFont) => void;
};

export type UiSize = "small" | "normal" | "large";
export type UiFont = "round" | "system";

/** 检测不到 / 检测失败时的原因与下一步（设置 → 转换引擎）。 */
function EngineAdviceList({ items }: { items: EngineAdvice[] }) {
  if (items.length === 0) return null;
  return (
    <div className="engine-advice">
      {items.map((item) => <div key={item.title} className={`engine-advice-item tone-${item.tone}`}><b>{item.title}</b><p>{item.text}</p>{item.detail ? <small title={item.detail}>{item.detail}</small> : null}</div>)}
    </div>
  );
}
const UI_SIZES: { id: UiSize; label: string }[] = [{ id: "small", label: "小" }, { id: "normal", label: "标准" }, { id: "large", label: "大" }];
const UI_FONTS: { id: UiFont; label: string }[] = [{ id: "round", label: "字写圆黑" }, { id: "system", label: "微软雅黑" }];

const SETTINGS_NAV = [
  { id: "settings-save", label: "保存与命名" },
  { id: "settings-engines", label: "转换引擎" },
  { id: "settings-defaults", label: "默认处理参数" },
  { id: "settings-data", label: "帮助与本机数据" },
  { id: "settings-look", label: "字号与字体" },
  { id: "settings-open", label: "默认 PDF 打开程序" },
];

export function SettingsContent(props: SettingsContentProps & { extraSection?: ReactNode; onOpenGuide?: () => void; onOpenAbout?: () => void }) {
  const status = props.engineStatus;
  const libreOffice = status?.engines.libreoffice;
  const engineState = (id: string) => {
    const info = status?.engines[id];
    if (status === undefined) return { text: "检测中", tone: "pending" };
    if (status === null) return { text: "检测失败", tone: "warn" };
    if (!info) return { text: "未检测到", tone: "missing" };
    if (info.disabled) return { text: "已停用", tone: "missing" };
    if (info.available) return { text: "可用", tone: "ok" };
    return info.problem === "com-other" ? { text: "被占用", tone: "warn" } : info.problem === "com-missing" ? { text: "需要修复", tone: "warn" } : { text: "未检测到", tone: "missing" };
  };
  const setPreference = (category: EngineCategory, value: EnginePreference) => props.onEnginePreferencesChange({ ...props.enginePreferences, [category]: value });

  return (
    <div className="settings-page">
      <header className="list-head"><div><h1>设置</h1><p>以后转换文件会自动使用这些设置</p></div></header>
      <div className="settings-layout">
      <nav className="settings-nav" aria-label="设置分类">
        {SETTINGS_NAV.map((item) => <button key={item.id} onClick={() => document.getElementById(item.id)?.scrollIntoView({ behavior: "smooth", block: "start" })}>{item.label}</button>)}
        <span className="settings-nav-sep" />
        {props.onOpenGuide ? <button onClick={props.onOpenGuide}>使用教程</button> : null}
        {props.onOpenAbout ? <button onClick={props.onOpenAbout}>许可与关于</button> : null}
      </nav>
      <div className="settings-grid">
        <section className="settings-section" id="settings-save">
          <header><span>01</span><div><h2>保存与命名</h2><p>设置批量任务默认保存到哪里，以及同名文件怎么处理。</p></div></header>
          <label className="field"><span>默认输出文件夹</span><div className="field-with-button"><input value={props.outputFolder} readOnly placeholder="每次转换时再选择" /><button onClick={props.onChooseOutputFolder}>选择</button></div><small>留空时，每次运行都会询问保存位置。</small></label>
          <label className="field"><span>批量文件命名</span><input value={props.namingRule} onChange={(event) => props.onNamingRuleChange(event.currentTarget.value)} placeholder="{name}" /><small>可用变量：&#123;name&#125; 是原文件名，&#123;index&#125; 是队列序号。</small></label>
          <label className="field"><span>遇到同名文件</span><select value={props.conflictPolicy} onChange={(event) => props.onConflictPolicyChange(event.currentTarget.value as "rename" | "overwrite" | "skip")}><option value="rename">自动重命名（推荐）</option><option value="overwrite">覆盖已有文件</option><option value="skip">跳过，不生成</option></select></label>
          <label className="check-field"><input type="checkbox" checked={props.autoOpenResult} onChange={(event) => props.onAutoOpenResultChange(event.currentTarget.checked)} /><span><b>转换完成后打开结果位置</b><small>默认开启。关闭后只显示成功提示，不再自动跳转到文件夹。</small></span></label>
        </section>

        <section className="settings-section" id="settings-engines">
          <header><span>02</span><div><h2>转换引擎</h2><p>Office 文件转 PDF 按“Microsoft Office → WPS → LibreOffice → 内置简易版式”自动选择，也可以手动指定。没有 Office？<button className="text-link" onClick={() => openEngineWizard("settings")}>打开安装向导</button></p></div></header>
          <div className="engine-list">
            {ENGINE_ORDER.map((id) => { const state = engineState(id); return <div key={id} className={`engine-row tone-${state.tone}`}><span>{status?.engines[id]?.label ?? id}</span><b>{state.text}</b></div>; })}
          </div>
          <EngineAdviceList items={engineAdvice(status, props.engineError)} />
          <div className="settings-action-row"><div><b>重新检测</b><small>{props.engineDetecting ? "正在检测…" : status?.detectedAt ? `上次检测：${status.detectedAt.replace("T", " ")}。安装或卸载 Office / WPS 后请重新检测。` : "安装或卸载 Office / WPS 后请重新检测。"}</small></div><button className="button ghost" disabled={props.engineDetecting} onClick={props.onRedetectEngines}>{props.engineDetecting ? "检测中…" : "重新检测"}</button></div>
          {(Object.keys(CATEGORY_COPY) as EngineCategory[]).map((category) => <label className="field" key={category}><span>{CATEGORY_COPY[category].title}引擎（{CATEGORY_COPY[category].formats}）</span><select value={props.enginePreferences[category]} onChange={(event) => setPreference(category, event.currentTarget.value as EnginePreference)}><option value="auto">自动选择（推荐）</option><option value="office">优先 Microsoft Office</option><option value="wps">优先 WPS</option><option value="libreoffice">优先 LibreOffice</option>{category !== "presentations" ? <option value="builtin">只用内置简易{category === "documents" ? "版式" : "表格"}</option> : null}</select>{category === "presentations" ? <small>没有 Office / WPS / LibreOffice 时，PPT/PPTX 无法转换。</small> : null}</label>)}
          <div className="resource-setting"><div><span>高级引擎（可选）· LibreOffice</span><b>{status === undefined ? "检测中" : libreOffice?.available ? "已检测到" : "未使用"}</b><small>{props.libreOfficeOverride || libreOffice?.path || "不是必需的。已安装时作为 Office / WPS 之后的备选引擎。"}</small></div><div><button className="button ghost small" onClick={props.onChooseLibreOffice}>选择 soffice.exe</button>{props.libreOfficeOverride ? <button className="button text-button small" onClick={props.onClearLibreOffice}>恢复自动检测</button> : null}</div></div>
          <div className="resource-setting"><div><span>临时文件夹</span><b>{props.tempDirectory ? "已自定义" : "跟随系统"}</b><small>{props.tempDirectory || "默认使用 Windows 临时目录，通常无需修改"}</small></div><div><button className="button ghost small" onClick={props.onChooseTempDirectory}>选择文件夹</button>{props.tempDirectory ? <button className="button text-button small" onClick={props.onClearTempDirectory}>恢复默认</button> : null}</div></div>
          <div className="built-in-note"><b>已经内置，无需设置</b><p>PDF 处理、OCR 引擎和中英文识别模型随安装包提供；HTML、Markdown、TXT 转 PDF 使用系统自带的 WebView2。无需安装 Python、Tesseract、FFmpeg 或 LibreOffice。</p></div>
        </section>

        <section className="settings-section" id="settings-defaults">
          <header><span>03</span><div><h2>默认处理参数</h2><p>这些值会出现在对应工具里，也可以在运行前临时修改。</p></div></header>
          <label className="field"><span>OCR 人工核对提醒线</span><div className="range-row"><input type="range" min="50" max="99" value={props.ocrConfidence} onChange={(event) => props.onOcrConfidenceChange(Number(event.currentTarget.value))} /><b>{props.ocrConfidence}%</b></div><small>识别把握低于这个数时，结果会提醒你检查。推荐 80%。</small></label>
          <label className="field"><span>PDF 导出图片清晰度</span><input type="number" min="96" max="600" value={props.imageDpi} onChange={(event) => props.onImageDpiChange(Math.min(600, Math.max(96, Number(event.currentTarget.value) || 150)))} /><small>推荐 150 DPI；打印可选 300 DPI。数值越高，文件越大。</small></label>
        </section>

        <section className="settings-section" id="settings-data">
          <header><span>04</span><div><h2>帮助与本机数据</h2><p>新手教程、队列和历史记录都只保存在这台电脑。</p></div></header>
          <div className="settings-action-row"><div><b>重新显示新手引导</b><small>下次打开软件时，也会再次显示三步引导。</small></div><button className="button ghost" onClick={props.onShowWelcome}>立即查看</button></div>
          <label className="check-field"><input type="checkbox" checked={props.keepHistory} onChange={(event) => props.onKeepHistoryChange(event.currentTarget.checked)} /><span><b>保留转换历史</b><small>默认开启。关闭后不再记录新的转换；已有记录不会自动删除，可以在下方清空。</small></span></label>
          <div className="settings-action-row"><div><b>清空转换历史</b><small>当前共有 {props.historyCount} 条。只删除记录，不删除原文件和转换结果。</small></div><button className="button ghost" onClick={props.onClearHistory} disabled={props.historyCount === 0}>清空历史</button></div>
        </section>

        <section className="settings-section" id="settings-look">
          <header><span>05</span><div><h2>字号与字体</h2><p>只改变软件界面，PDF 页面和转换结果不受影响。</p></div></header>
          <div className="settings-action-row"><div><b>字号</b><small>立即生效，下次打开软件时保持。</small></div>
            <div className="size-choice" role="radiogroup" aria-label="界面字号">{UI_SIZES.map((item) => <button key={item.id} role="radio" aria-checked={props.uiSize === item.id} className={props.uiSize === item.id ? "chip active" : "chip"} onClick={() => props.onUiSizeChange(item.id)}>{item.label}</button>)}</div>
          </div>
          <div className="settings-action-row"><div><b>中文字体</b><small>立即生效。字写圆黑没有的生僻字会用微软雅黑显示。</small></div>
            <div className="size-choice" role="radiogroup" aria-label="界面中文字体">{UI_FONTS.map((item) => <button key={item.id} role="radio" aria-checked={props.uiFont === item.id} className={props.uiFont === item.id ? "chip active" : "chip"} onClick={() => props.onUiFontChange(item.id)}>{item.label}</button>)}</div>
          </div>
        </section>
        <div id="settings-open">{props.extraSection}</div>
      </div>
      </div>
    </div>
  );
}

export function AboutContent({ onOpenWebsite, onContact, onOpenSource }: { onOpenWebsite: () => void; onContact: () => void; onOpenSource: () => void }) {
  return (
    <div className="about-page">
      <section className="about-hero">
        <FntMark />
        <p className="eyebrow">关于软件</p>
        <h1>{BRAND.fullName}</h1>
        <p>一套专注文档转换、OCR 与 PDF 整理的 Windows 桌面工具。</p>
        <div className="about-meta"><span>版本 {BRAND.version}</span><span>构建标识 {BRAND.buildId}</span><button onClick={onOpenWebsite}>{BRAND.website}</button><button onClick={onOpenSource}>源代码</button><button onClick={onContact}>联系我：{BRAND.email}</button></div>
      </section>
      <section className="legal-card">
        <h2>开源许可证</h2>
        <p>DocBox 是自由软件，按 GNU 通用公共许可证第 3 版（{BRAND.license}）发布。个人和单位都可以免费使用，包括商业用途。</p>
        <p>你可以查看、修改和再发布它的代码。发布原版或修改版时，要沿用同一许可证，并提供对应的源代码。</p>
        <p>“DocBox”“纸间文档盒”名称和盒子标志不随代码授权。发布修改版时请换用自己的名称和图标，具体见源代码仓库里的 TRADEMARKS.md。</p>
        <p>本软件不附带任何担保，转换结果请自行核对。许可证全文见源代码仓库里的 LICENSE。</p>
      </section>
      <section className="legal-card quiet">
        <h2>第三方组件</h2>
        <p>软件使用的第三方组件分别遵循各自的许可证，清单和全文在安装目录的 fnt-converter\licenses 文件夹里。</p>
        <p>{BRAND.copyright} · {BRAND.website}</p>
      </section>
    </div>
  );
}
