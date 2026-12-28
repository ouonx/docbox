// 转换引擎检测结果与选择逻辑（v0.7 P0-3）。
// 与 src-tauri/scripts/office_engines.py 的 engine_chain 保持一致：前端用它在选择文件时提前提示，真正转换仍以后端为准。

export type EngineCategory = "documents" | "spreadsheets" | "presentations";
export type EnginePreference = "auto" | "office" | "wps" | "libreoffice" | "builtin";
export type EnginePreferences = Record<EngineCategory, EnginePreference>;

/** problem：null 可用；"com-other" 调用接口被别的程序占用（常见 WPS 占用 Word）；"com-missing" 装了但调用接口没登记；"not-installed" 没装。 */
export type EngineProblem = "com-other" | "com-missing" | "not-installed" | null;
export type EngineInfo = { label: string; available: boolean; path: string | null; disabled?: boolean; problem?: EngineProblem; registeredTo?: string | null; installedAt?: string | null };
export type EngineStatus = {
  engines: Record<string, EngineInfo>;
  categories: Record<EngineCategory, { engines: string[]; builtin: boolean }>;
  libreoffice: string | null;
  detectedAt?: string;
};

export const DEFAULT_ENGINE_PREFERENCES: EnginePreferences = { documents: "auto", spreadsheets: "auto", presentations: "auto" };

export const CATEGORY_COPY: Record<EngineCategory, { title: string; formats: string; office: string; wps: string }> = {
  documents: { title: "文档", formats: "DOC · DOCX", office: "word", wps: "wps-writer" },
  spreadsheets: { title: "表格", formats: "XLS · XLSX · CSV", office: "excel", wps: "wps-spreadsheet" },
  presentations: { title: "演示", formats: "PPT · PPTX", office: "powerpoint", wps: "wps-presentation" },
};

export const ENGINE_ORDER = ["word", "excel", "powerpoint", "wps-writer", "wps-spreadsheet", "wps-presentation", "libreoffice"] as const;

const CATEGORY_BY_EXTENSION: Record<string, EngineCategory> = {
  doc: "documents", docx: "documents",
  xls: "spreadsheets", xlsx: "spreadsheets", csv: "spreadsheets",
  ppt: "presentations", pptx: "presentations",
};
const BUILTIN_EXTENSIONS = new Set(["docx", "xlsx", "csv"]);

export function engineCategory(extension: string): EngineCategory | undefined {
  return CATEGORY_BY_EXTENSION[extension.toLowerCase()];
}

export type EnginePlan =
  | { supported: true; engine: string; label: string; simplified: boolean }
  | { supported: false; code: "ppt-no-engine" | "legacy-no-engine"; reason: string };

export const UNSUPPORTED_REASON = {
  "ppt-no-engine": "需要 Microsoft Office 或 WPS：PPT/PPTX 无法用内置引擎转换。",
  "legacy-no-engine": "旧格式需要 Office、WPS 或 LibreOffice：DOC/XLS/PPT 无法用内置引擎转换。",
} as const;

/** 预测某个文件会用哪个引擎转换；非 Office 格式返回 undefined。 */
export function planFor(extension: string, status: EngineStatus | null | undefined, preferences: EnginePreferences): EnginePlan | undefined {
  const ext = extension.toLowerCase();
  const category = engineCategory(ext);
  if (!category || !status) return undefined;
  let chain = [...(status.categories[category]?.engines ?? [])];
  const preferred = preferences[category] ?? "auto";
  if (preferred === "builtin") {
    chain = [];
  } else if (preferred !== "auto") {
    const engine = preferred === "office" ? CATEGORY_COPY[category].office : preferred === "wps" ? CATEGORY_COPY[category].wps : "libreoffice";
    if (chain.includes(engine)) chain = [engine, ...chain.filter((item) => item !== engine)];
  }
  if (chain.length > 0) return { supported: true, engine: chain[0], label: status.engines[chain[0]]?.label ?? chain[0], simplified: false };
  if (BUILTIN_EXTENSIONS.has(ext)) return { supported: true, engine: "builtin", label: category === "documents" ? "内置简易版式" : "内置简易表格", simplified: true };
  const code = category === "presentations" ? "ppt-no-engine" : "legacy-no-engine";
  return { supported: false, code, reason: UNSUPPORTED_REASON[code] };
}

/** 后端在没有可用引擎时返回 `UNSUPPORTED:<code>:<说明>`（可能带有异常类名前缀）。 */
export function parseUnsupported(error: string): string | undefined {
  const match = error.match(/UNSUPPORTED:[a-z-]+:(.*)$/s);
  return match ? match[1].trim() : undefined;
}

export function normalizePreferences(value: unknown): EnginePreferences {
  const allowed = new Set<EnginePreference>(["auto", "office", "wps", "libreoffice", "builtin"]);
  const source = (value && typeof value === "object" ? value : {}) as Partial<Record<EngineCategory, string>>;
  const pick = (category: EngineCategory) => {
    const item = source[category] as EnginePreference | undefined;
    if (!item || !allowed.has(item) || (category === "presentations" && item === "builtin")) return "auto";
    return item;
  };
  return { documents: pick("documents"), spreadsheets: pick("spreadsheets"), presentations: pick("presentations") };
}

export type EngineAdvice = { tone: "warn" | "info"; title: string; text: string; detail?: string };

const OFFICE_IDS = ["word", "excel", "powerpoint"];
const WPS_IDS = ["wps-writer", "wps-spreadsheet", "wps-presentation"];
const OFFICE_REPAIR = "在“Windows 设置 → 应用 → 已安装的应用”里找到 Microsoft Office，点“修改 → 快速修复”（不行再选“联机修复”），完成后回到 DocBox 点“检测”。";
const fileName = (path?: string | null) => (path ? path.split(/[\\/]/).pop() ?? path : "");

/** 检测不到或检测失败时给用户的原因与下一步。按严重程度排序，首页只显示第一条。 */
export function engineAdvice(status: EngineStatus | null | undefined, error?: string | null): EngineAdvice[] {
  if (status === undefined) return [];
  if (status === null) {
    return [{
      tone: "warn",
      title: "转换组件没能运行",
      text: "常见原因是被杀毒软件拦截。请在杀毒软件（360、火绒、Windows 安全中心等）的信任区添加 DocBox 的安装文件夹，然后点“检测”。仍不行请重新安装 DocBox。",
      detail: error ?? undefined,
    }];
  }
  const advice: EngineAdvice[] = [];
  const pick = (ids: string[]) => ids.map((id) => status.engines[id]).filter((info): info is EngineInfo => Boolean(info) && !info.disabled);
  const office = pick(OFFICE_IDS);
  const wps = pick(WPS_IDS);
  const officeOk = office.some((info) => info.available);
  const wpsOk = wps.some((info) => info.available);
  const officeOther = office.find((info) => info.problem === "com-other");
  const officeBroken = office.find((info) => info.problem === "com-missing");
  if (officeOther) {
    const other = fileName(officeOther.registeredTo);
    advice.push({
      tone: "warn",
      title: "Office 的调用接口被其他程序占用",
      text: `系统把 ${officeOther.label} 的调用接口登记给了 ${other || "其他程序"}${/wps|kingsoft|kso/i.test(officeOther.registeredTo ?? "") ? "（WPS）" : ""}，DocBox 无法调用 Office${wpsOk ? "，暂时会改用 WPS" : ""}。想用 Office 转换：${OFFICE_REPAIR}`,
      detail: officeOther.registeredTo ?? undefined,
    });
  } else if (officeBroken) {
    advice.push({
      tone: "warn",
      title: "检测到 Office，但无法调用",
      text: `${officeBroken.installedAt ? "Office 程序在这台电脑上，" : "Office 留有登记信息，"}但它供其他软件调用的接口没有登记好，通常是安装不完整或被其他软件改动。${OFFICE_REPAIR}`,
      detail: officeBroken.installedAt ?? undefined,
    });
  }
  const wpsBroken = wps.find((info) => info.problem === "com-missing");
  if (wpsBroken && !wpsOk) {
    advice.push({ tone: "warn", title: "检测到 WPS，但无法调用", text: "WPS 供其他软件调用的接口没有登记好。请运行 WPS 自带的“配置工具”选择修复，或重新安装 WPS，然后点“检测”。" });
  }
  if (!officeOk && !wpsOk && advice.length === 0) {
    advice.push({
      tone: "info",
      title: "没有检测到 Office 或 WPS",
      text: "Word、Excel 会用内置简易版式转换，PPT 暂时无法转换。如果其实已经装了 Office，先点“检测”重试；仍检测不到，可以修复 Office：" + OFFICE_REPAIR,
    });
  }
  return advice;
}

/** 某个引擎组（Office 或 WPS）在界面上的状态文字。 */
export function groupState(status: EngineStatus | null | undefined, group: "office" | "wps"): { text: string; tone: "ok" | "missing" | "pending" | "warn" } {
  if (status === undefined) return { text: "检测中", tone: "pending" };
  if (status === null) return { text: "检测失败", tone: "warn" };
  const infos = (group === "office" ? OFFICE_IDS : WPS_IDS).map((id) => status.engines[id]).filter(Boolean);
  if (infos.some((info) => info.available)) return { text: "已安装", tone: "ok" };
  if (infos.some((info) => info.problem === "com-other" || info.problem === "com-missing")) return { text: "需要修复", tone: "warn" };
  return { text: "未检测到", tone: "missing" };
}
