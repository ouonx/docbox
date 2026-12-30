// 设置：左边分类随滚动高亮，右边每行左说明、右控件。
import { useRef, useState, type ReactNode } from "react";
import { EngineAdviceList } from "../components/EngineAdvice";
import { Slider } from "../components/Slider";
import { CATEGORY_COPY, ENGINE_ORDER, engineAdvice, type EngineCategory, type EnginePreferences, type EngineStatus } from "../engines";
import { openEngineWizard } from "../engine-wizard/bus";
import { DefaultAppSetting } from "../reader/DefaultAppSetting";
import { reducedMotion } from "../paper/motion";
import { SETTINGS_TEXT as T } from "../text/pages";
import { EngineSelect } from "../tools/EngineField";
import type { ToolOptions } from "../tools/perFile";

export type UiSize = "small" | "normal" | "large";
export type UiFont = "round" | "system";

type Props = {
  desktop: boolean;
  outputFolder: string;
  onChooseOutputFolder: () => void;
  onClearOutputFolder: () => void;
  options: Pick<ToolOptions, "namingRule" | "conflictPolicy" | "ocrConfidence" | "imageDpi">;
  onOptions: (patch: Partial<ToolOptions>) => void;
  autoOpenResult: boolean;
  onAutoOpenResult: (value: boolean) => void;
  engineStatus: EngineStatus | null | undefined;
  /** 检测失败（转换组件没能运行）时的原始错误，用于说明原因 */
  engineError?: string | null;
  engineDetecting: boolean;
  enginePreferences: EnginePreferences;
  onEnginePreferences: (value: EnginePreferences) => void;
  onRedetect: () => void;
  libreOfficeOverride: string;
  onChooseLibreOffice: () => void;
  onClearLibreOffice: () => void;
  tempDirectory: string;
  onChooseTempDirectory: () => void;
  onClearTempDirectory: () => void;
  onShowWelcome: () => void;
  keepHistory: boolean;
  onKeepHistory: (value: boolean) => void;
  historyCount: number;
  onClearHistory: () => void;
  uiSize: UiSize;
  onUiSize: (value: UiSize) => void;
  uiFont: UiFont;
  onUiFont: (value: UiFont) => void;
  onOpenGuide: () => void;
  onOpenAbout: () => void;
};

/** label：控件在右边时，点左边的文字也能操作它 */
export function SettingRow({ title, note, children, label = false }: { title: string; note?: ReactNode; children?: ReactNode; label?: boolean }) {
  const Tag = label ? "label" : "div";
  return <Tag className="setting-row"><span className="setting-name"><b>{title}</b>{note ? <small>{note}</small> : null}</span><span className="setting-control">{children}</span></Tag>;
}

export function Segments<V extends string>({ label, value, options, onChange }: { label: string; value: V; options: { id: V; label: string }[]; onChange: (value: V) => void }) {
  return <span className="segments" role="group" aria-label={label}>{options.map((item) => <button key={item.id} aria-pressed={value === item.id} className={value === item.id ? "active" : ""} onClick={() => onChange(item.id)}>{item.label}</button>)}</span>;
}

function FolderPick({ value, empty, action, onChoose, onClear }: { value: string; empty: string; action: string; onChoose: () => void; onClear: () => void }) {
  return <><span className="setting-value" title={value}>{value || empty}</span>{value ? <button className="button" onClick={onClear}>{T.reset}</button> : null}<button className="button" onClick={onChoose}>{action}</button></>;
}

function engineState(status: EngineStatus | null | undefined, id: string) {
  const info = status?.engines[id];
  if (status === undefined) return { text: T.checking, tone: "" };
  if (status === null) return { text: T.checkFailed, tone: "warn" };
  if (info?.disabled) return { text: T.off, tone: "" };
  if (info?.available) return { text: T.ok, tone: "ok" };
  return info?.problem === "com-other" ? { text: T.taken, tone: "warn" } : info?.problem === "com-missing" ? { text: T.broken, tone: "warn" } : { text: T.missing, tone: "" };
}

const NAMES: Record<(typeof ENGINE_ORDER)[number], string> = { word: "Microsoft Word", excel: "Microsoft Excel", powerpoint: "Microsoft PowerPoint", "wps-writer": "WPS 文字", "wps-spreadsheet": "WPS 表格", "wps-presentation": "WPS 演示", libreoffice: "LibreOffice" };

export function SettingsPage(props: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const lock = useRef(0);
  const advice = engineAdvice(props.engineStatus, props.engineError);

  const sections: { title: string; body: ReactNode }[] = [
    { title: T.save, body: <>
      <SettingRow title={T.folder} note={T.folderNote}><FolderPick value={props.outputFolder} empty={T.folderEmpty} action={T.choose} onChoose={props.onChooseOutputFolder} onClear={props.onClearOutputFolder} /></SettingRow>
      <SettingRow label title={T.naming} note={T.namingNote}><input className="control" value={props.options.namingRule} onChange={(event) => props.onOptions({ namingRule: event.currentTarget.value })} placeholder="{name}" /></SettingRow>
      <SettingRow label title={T.conflict}><select value={props.options.conflictPolicy} onChange={(event) => props.onOptions({ conflictPolicy: event.currentTarget.value as ToolOptions["conflictPolicy"] })}><option value="rename">{T.rename}</option><option value="overwrite">{T.overwrite}</option><option value="skip">{T.skip}</option></select></SettingRow>
      <SettingRow label title={T.reveal} note={T.revealNote}><input type="checkbox" className="switch" checked={props.autoOpenResult} onChange={(event) => props.onAutoOpenResult(event.currentTarget.checked)} /></SettingRow>
    </> },
    { title: T.engines, body: <>
      <ul className="engine-grid">{ENGINE_ORDER.map((id) => { const state = engineState(props.engineStatus, id); return <li key={id}>{props.engineStatus?.engines[id]?.label ?? NAMES[id]}<b className={state.tone}>{state.text}</b></li>; })}</ul>
      <EngineAdviceList items={advice} />
      <SettingRow title={T.redetect} note={<>{T.redetectNote}{props.engineStatus?.detectedAt ? <><br />{T.lastCheck(props.engineStatus.detectedAt.replace("T", " "))}</> : null}</>}><button className="button" disabled={props.engineDetecting} onClick={props.onRedetect}>{props.engineDetecting ? T.checking : T.redetect}</button></SettingRow>
      <SettingRow title={T.wizard} note={T.wizardNote}><button className="button" onClick={() => openEngineWizard("settings")}>{T.wizardOpen}</button></SettingRow>
      {(Object.keys(CATEGORY_COPY) as EngineCategory[]).map((category) => <SettingRow key={category} label title={T.engineFor(CATEGORY_COPY[category].title)} note={category === "presentations" ? T.slidesNote : CATEGORY_COPY[category].formats.replace(/ · /g, "、")}><EngineSelect category={category} preferences={props.enginePreferences} onPreferences={props.onEnginePreferences} /></SettingRow>)}
      <SettingRow title={T.libre} note={props.libreOfficeOverride || props.engineStatus?.engines.libreoffice?.path || T.libreNote}>{props.libreOfficeOverride ? <button className="button" onClick={props.onClearLibreOffice}>{T.reset}</button> : null}<button className="button" onClick={props.onChooseLibreOffice}>{T.libreChoose}</button></SettingRow>
      <SettingRow title={T.temp} note={props.tempDirectory || T.tempNote}>{props.tempDirectory ? <button className="button" onClick={props.onClearTempDirectory}>{T.reset}</button> : null}<button className="button" onClick={props.onChooseTempDirectory}>{T.choose}</button></SettingRow>
      <p className="setting-foot">{T.builtin}</p>
    </> },
    { title: T.defaults, body: <>
      <SettingRow title={T.ocr} note={T.ocrNote}><Slider bare label={T.ocr} unit="%" min={50} max={99} value={props.options.ocrConfidence} onChange={(ocrConfidence) => props.onOptions({ ocrConfidence })} /></SettingRow>
      <SettingRow title={T.dpi} note={T.dpiNote}><Slider bare label={T.dpi} unit=" DPI" min={96} max={600} step={6} value={props.options.imageDpi} onChange={(imageDpi) => props.onOptions({ imageDpi })} /></SettingRow>
    </> },
    { title: T.data, body: <>
      <SettingRow title={T.welcome} note={T.welcomeNote}><button className="button" onClick={props.onShowWelcome}>{T.view}</button></SettingRow>
      <SettingRow label title={T.keep} note={T.keepNote}><input type="checkbox" className="switch" checked={props.keepHistory} onChange={(event) => props.onKeepHistory(event.currentTarget.checked)} /></SettingRow>
      <SettingRow title={T.clear} note={T.clearNote(props.historyCount)}><button className="button" disabled={props.historyCount === 0} onClick={props.onClearHistory}>{T.clearButton}</button></SettingRow>
    </> },
    { title: T.look, body: <>
      <SettingRow title={T.size} note={T.sizeNote}><Segments label={T.size} value={props.uiSize} onChange={props.onUiSize} options={[{ id: "small", label: T.small }, { id: "normal", label: T.normal }, { id: "large", label: T.large }]} /></SettingRow>
      <SettingRow title={T.font} note={T.fontNote}><Segments label={T.font} value={props.uiFont} onChange={props.onUiFont} options={[{ id: "round", label: T.round }, { id: "system", label: T.system }]} /></SettingRow>
    </> },
    { title: T.open, body: <DefaultAppSetting available={props.desktop} /> },
  ];

  const blocks = () => Array.from(scroller.current?.querySelectorAll<HTMLElement>(".setting-block") ?? []);
  function go(index: number) {
    // 平滑滚动途中不让沿路的分类依次亮起
    lock.current = Date.now() + 700;
    setActive(index);
    blocks()[index]?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
  }
  function follow() {
    const area = scroller.current;
    if (!area || Date.now() < lock.current) return;
    const top = area.getBoundingClientRect().top + 60;
    let index = 0;
    blocks().forEach((block, i) => { if (block.getBoundingClientRect().top <= top) index = i; });
    if (area.scrollTop + area.clientHeight >= area.scrollHeight - 2) index = sections.length - 1;
    setActive(index);
  }

  return (
    <div className="settings-page">
      <header className="page-head"><h1>{T.title}</h1><p>{T.note}</p></header>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label={T.title}>
          {sections.map((section, index) => <button key={section.title} className={index === active ? "active" : ""} aria-current={index === active ? "true" : undefined} onClick={() => go(index)}>{section.title}</button>)}
          <hr />
          <button onClick={props.onOpenGuide}>{T.guide}</button>
          <button onClick={props.onOpenAbout}>{T.about}</button>
        </nav>
        <div className="settings-scroll" ref={scroller} onScroll={follow}>
          {sections.map((section) => <section key={section.title} className="setting-block"><h2>{section.title}</h2>{section.body}</section>)}
        </div>
      </div>
    </div>
  );
}
