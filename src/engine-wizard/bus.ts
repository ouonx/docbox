// v0.7.5 “安装转换引擎”向导的全局入口：任何组件调用 openEngineWizard() 即可打开，App 监听后显示向导。
// 用事件而不是层层传参，因为入口分散在首页、工具页、结果提示、质量提示、教程、设置里。
import { CATEGORY_COPY, planFor, type EngineCategory, type EnginePreferences, type EngineStatus } from "../engines";

export const OPEN_EVENT = "docbox:open-engine-wizard";

export function openEngineWizard(source = "") {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { source } }));
}

/** 这台电脑现在的引擎缺口：哪些类别无法转换、哪些只能用简易版式。检测中或检测失败时返回 null。 */
export function engineGap(status: EngineStatus | null | undefined, preferences: EnginePreferences) {
  if (!status) return null;
  const sample: Record<EngineCategory, string> = { documents: "docx", spreadsheets: "xlsx", presentations: "pptx" };
  const unsupported: EngineCategory[] = [];
  const simplified: EngineCategory[] = [];
  (Object.keys(sample) as EngineCategory[]).forEach((category) => {
    const plan = planFor(sample[category], status, preferences);
    if (!plan) return;
    if (!plan.supported) unsupported.push(category);
    else if (plan.simplified) simplified.push(category);
  });
  return { unsupported, simplified, any: unsupported.length + simplified.length > 0, titles: (list: EngineCategory[]) => list.map((item) => CATEGORY_COPY[item].title).join("、") };
}

/** 仅开发版：用 localStorage["docbox.debug.fakeEngines"] 模拟各种引擎状态，测试向导各分支。 */
export function fakeEngineStatus(kind: string): EngineStatus | null {
  if (kind === "failed") return null;
  const base = (label: string) => ({ label, available: false, path: null, problem: "not-installed" as const });
  const engines: EngineStatus["engines"] = {
    word: base("Microsoft Word"), excel: base("Microsoft Excel"), powerpoint: base("Microsoft PowerPoint"),
    "wps-writer": base("WPS 文字"), "wps-spreadsheet": base("WPS 表格"), "wps-presentation": base("WPS 演示"),
    libreoffice: base("LibreOffice"),
  };
  const ok = (id: string, path: string) => { engines[id] = { ...engines[id], available: true, path, problem: null }; };
  if (kind === "wps") { ok("wps-writer", "C:\\WPS\\wps.exe"); ok("wps-spreadsheet", "C:\\WPS\\et.exe"); ok("wps-presentation", "C:\\WPS\\wpp.exe"); }
  if (kind === "libreoffice") ok("libreoffice", "C:\\LibreOffice\\program\\soffice.exe");
  if (kind === "wps-broken") ["wps-writer", "wps-spreadsheet", "wps-presentation"].forEach((id) => { engines[id] = { ...engines[id], problem: "com-missing", installedAt: "C:\\WPS" }; });
  const chain = (ids: string[]) => ids.filter((id) => engines[id].available);
  return {
    engines,
    categories: {
      documents: { engines: chain(["word", "wps-writer", "libreoffice"]), builtin: true },
      spreadsheets: { engines: chain(["excel", "wps-spreadsheet", "libreoffice"]), builtin: true },
      presentations: { engines: chain(["powerpoint", "wps-presentation", "libreoffice"]), builtin: false },
    },
    libreoffice: engines.libreoffice.available ? engines.libreoffice.path : null,
    detectedAt: new Date().toISOString().slice(0, 19),
  };
}
