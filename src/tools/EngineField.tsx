// 工具页设置里的“转换引擎”：只处理一类文件时可以直接换，几类一起时列出各自会用什么。
import { CATEGORY_COPY, planFor, type EngineCategory, type EnginePreference, type EnginePreferences, type EngineStatus } from "../engines";
import { openEngineWizard } from "../engine-wizard/bus";
import type { ToolId } from "../product";
import { ENGINE_CHOICE, SETTING_TEXT as T } from "../text/tools";

const SAMPLES: { extension: string; category: EngineCategory; name: string }[] = [
  { extension: "docx", category: "documents", name: "Word" },
  { extension: "xlsx", category: "spreadsheets", name: "Excel" },
  { extension: "pptx", category: "presentations", name: "PPT" },
];
const ONLY: Partial<Record<ToolId, EngineCategory>> = { "word-pdf": "documents", "sheet-pdf": "spreadsheets", "ppt-pdf": "presentations" };
export const usesEngine = (id: ToolId) => id === "mixed-pdf" || id === "batch-pdf" || Boolean(ONLY[id]);

export type EngineInfo = {
  status: EngineStatus | null | undefined;
  preferences: EnginePreferences;
  onPreferences: (value: EnginePreferences) => void;
  onOpenSettings: () => void;
};

export function EngineSelect({ category, preferences, onPreferences }: { category: EngineCategory } & Pick<EngineInfo, "preferences" | "onPreferences">) {
  return (
    <select value={preferences[category]} aria-label={`${CATEGORY_COPY[category].title}${T.engine}`} onChange={(event) => onPreferences({ ...preferences, [category]: event.currentTarget.value as EnginePreference })}>
      {(Object.keys(ENGINE_CHOICE) as EnginePreference[]).filter((key) => key !== "builtin" || category !== "presentations").map((key) => <option key={key} value={key}>{ENGINE_CHOICE[key]}</option>)}
    </select>
  );
}

export function EngineField({ toolId, status, preferences, onPreferences, onOpenSettings }: { toolId: ToolId } & EngineInfo) {
  const only = ONLY[toolId];
  const rows = SAMPLES.filter((item) => !only || item.category === only).map((item) => ({ ...item, plan: planFor(item.extension, status, preferences) }));
  const missing = rows.some((row) => row.plan && !row.plan.supported);
  const simple = rows.some((row) => row.plan?.supported && row.plan.simplified);
  const first = rows[0].plan;
  const note = status === undefined ? T.engineWait : status === null ? T.engineUnknown
    : missing ? (only ? T.engineNone : T.engineSome)
    : simple ? T.engineSimple
    : only && first?.supported ? T.engineWill(first.label) : "";
  return (
    <div className="field engine-field">
      <span>{T.engine}</span>
      {only ? <EngineSelect category={only} preferences={preferences} onPreferences={onPreferences} />
        : status ? <ul>{rows.map((row) => <li key={row.extension}><span>{row.name}</span><b className={!row.plan?.supported ? "bad" : row.plan.simplified ? "warn" : ""}>{row.plan?.supported ? row.plan.label : T.engineCannot}</b></li>)}</ul> : null}
      {note ? <small className={missing ? "warn" : ""}>{note}</small> : null}
      <div className="field-links">{missing || simple ? <button className="text-link" onClick={() => openEngineWizard("tool")}>{T.engineInstall}</button> : null}<button className="text-link muted" onClick={onOpenSettings}>{T.engineSettings}</button></div>
    </div>
  );
}
