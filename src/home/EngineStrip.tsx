// 盒子正面的转换引擎状态。
import { Icon } from "../icons/Icon";
import { engineAdvice, groupState, planFor, type EnginePreferences, type EngineStatus } from "../engines";
import { openEngineWizard } from "../engine-wizard/bus";
import { ENGINE_TEXT as T } from "../text/home";

type Props = {
  status: EngineStatus | null | undefined;
  error?: string | null;
  preferences: EnginePreferences;
  detecting: boolean;
  onRedetect: () => void;
  onOpenSettings: () => void;
};

function Item({ ok, name, note, children }: { ok: boolean; name: string; note: string; children?: React.ReactNode }) {
  return <div className={ok ? "engine-item" : "engine-item bad"}><i className="engine-dot">{ok ? <Icon name="check" size={12} /> : "!"}</i><span><b>{name}</b><small>{note}</small></span>{children}</div>;
}

export function EngineStrip({ status, error, preferences, detecting, onRedetect, onOpenSettings }: Props) {
  const waiting = detecting || status === undefined;
  const advice = engineAdvice(status, error)[0];
  const names = [
    groupState(status, "office").tone === "ok" ? "Office" : "",
    groupState(status, "wps").tone === "ok" ? "WPS" : "",
  ].filter(Boolean);
  if (!names.length && status?.engines.libreoffice?.available) names.push("LibreOffice");
  const covers = ([["docx", T.docs], ["xlsx", T.sheets], ["pptx", T.slides]] as const)
    .filter(([ext]) => { const plan = planFor(ext, status, preferences); return plan?.supported && !plan.simplified; })
    .map(([, label]) => label).join(T.comma);
  const main = waiting ? <Item ok name={T.checking} note={T.checkingNote} />
    : status === null ? <Item ok={false} name={T.failed} note={T.failedNote}><button className="text-link" onClick={onOpenSettings}>{T.fix}</button></Item>
    : advice?.tone === "warn" ? <Item ok={false} name={advice.title} note={covers}><button className="text-link" onClick={onOpenSettings}>{T.fix}</button></Item>
    : names.length ? <Item ok name={names.join(T.and)} note={covers} />
    : <Item ok={false} name={T.missing} note={T.missingNote}><button className="text-link" onClick={() => openEngineWizard("home")}>{T.install}</button></Item>;
  return (
    <section className={waiting ? "engine-strip checking" : "engine-strip"} aria-label={T.title}>
      <h2>{T.title}</h2>
      {main}
      <Item ok name={T.builtin} note={T.builtinNote} />
      <Item ok name={T.ocr} note={T.ocrNote} />
      <span className="engine-gap" />
      <button className="icon-button" onClick={onRedetect} disabled={waiting} title={T.redetect} aria-label={T.redetect}><Icon name="rotate_right" size={16} /></button>
      <button className="icon-button" onClick={onOpenSettings} title={T.settings} aria-label={T.settings}><Icon name="settings" size={16} /></button>
    </section>
  );
}
