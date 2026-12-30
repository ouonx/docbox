// v0.7.5 “安装转换引擎”向导：这台电脑没有 Office / WPS 时，引导装一个免费引擎。
// 四步：选择 → 下载安装（教程同时出现）→ 等待安装（自动检测）→ 结果与处理办法。
// 自动检测：向导开着时每 5 秒、切回窗口时、点“检测”时各查一次，最多自动查 5 分钟；
// 新引擎要连续两次检测都可用、且程序文件存在才算装好，避免安装进行到一半时误报。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Icon } from "../icons/Icon";
import { CATEGORY_COPY, planFor, type EngineCategory, type EnginePreferences, type EngineStatus } from "../engines";
import "./wizard.css";
import { Layer } from "../components/Layer";
type Choice = "wps" | "libreoffice";
type Step = "choose" | "install" | "result";
type Outcome = "success" | "ready" | "repair" | "lo-missing" | "notfound" | "failed";

const POLL_MS = 5_000;
const POLL_LIMIT_MS = 5 * 60_000;
const DOWNLOAD: Record<Choice, string> = {
  wps: "https://www.wps.cn/",
  libreoffice: "https://zh-cn.libreoffice.org/download/",
};
const CHOICE_COPY: Record<Choice, { name: string; tag: string; points: string[]; note: string }> = {
  wps: { name: "WPS Office 个人版", tag: "推荐", points: ["免费，中文文档还原最好", "Word、Excel、PPT 都能转"], note: "个人版有广告；安装时留意附带软件的勾选项。" },
  libreoffice: { name: "LibreOffice", tag: "无广告", points: ["免费开源，没有广告", "Word、Excel、PPT 都能转"], note: "复杂排版可能有偏差；安装包约 300 多 MB。" },
};
const STEPS: Record<Choice, { title: string; text: string }[]> = {
  wps: [
    { title: "下载个人版", text: "在打开的 WPS 官网下载“WPS Office 个人版”Windows 版本。" },
    { title: "运行安装包", text: "双击下载好的安装包，阅读并同意协议后开始安装。" },
    { title: "留意勾选项", text: "安装界面如果有附带软件、“设为默认打开方式”之类的勾选项，按需取消。" },
    { title: "装完就行", text: "关掉 WPS 的欢迎页即可，不用登录。DocBox 会自动发现。" },
  ],
  libreoffice: [
    { title: "选 Windows 版", text: "在打开的下载页选择“Windows x86_64”版本下载。" },
    { title: "运行安装包", text: "双击下载好的安装包，选择“典型安装”，一路下一步。" },
    { title: "装完就行", text: "装好后不用打开 LibreOffice。DocBox 会自动发现。" },
  ],
};
const WPS_IDS = ["wps-writer", "wps-spreadsheet", "wps-presentation"];
const OFFICE_IDS = ["word", "excel", "powerpoint"];

const availableIds = (status: EngineStatus | null | undefined) => new Set(Object.entries(status?.engines ?? {}).filter(([, info]) => info.available && !info.disabled && info.path).map(([id]) => id));

type Props = {
  status: EngineStatus | null | undefined;
  preferences: EnginePreferences;
  /** 强制刷新检测并返回结果（失败时返回 null）。 */
  detect: () => Promise<EngineStatus | null>;
  onClose: () => void;
  onResetPreferences: () => void;
  onChooseLibreOffice: () => Promise<void> | void;
  onOpenSettings: () => void;
};

export function InstallWizard({ status, preferences, detect, onClose, onResetPreferences, onChooseLibreOffice, onOpenSettings }: Props) {
  const baseline = useRef(availableIds(status));
  const [step, setStep] = useState<Step>("choose");
  const [choice, setChoice] = useState<Choice>("wps");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [deadline, setDeadline] = useState(() => Date.now() + POLL_LIMIT_MS);
  const [checking, setChecking] = useState(false);
  const [now, setNow] = useState(Date.now());
  const inFlight = useRef(false);
  const pending = useRef<string>("");
  const polling = outcome === null || outcome === "repair";

  /** 处理一次检测结果；返回 true 表示已有结论。 */
  const evaluate = useCallback((next: EngineStatus | null, manual: boolean) => {
    if (next === null) { setOutcome("failed"); return true; }
    const fresh = [...availableIds(next)].filter((id) => !baseline.current.has(id)).sort();
    if (fresh.length) {
      const key = fresh.join(",");
      if (pending.current === key || manual) { setAdded(fresh); setOutcome("success"); return true; }
      pending.current = key;
      return false;
    }
    pending.current = "";
    const wpsBroken = WPS_IDS.some((id) => next.engines[id]?.problem === "com-missing") && !WPS_IDS.some((id) => next.engines[id]?.available);
    const officeBroken = OFFICE_IDS.some((id) => next.engines[id]?.problem === "com-missing" || next.engines[id]?.problem === "com-other") && !OFFICE_IDS.some((id) => next.engines[id]?.available);
    if (wpsBroken || officeBroken) { setOutcome("repair"); return false; }
    // 之前提示过“需要修复”，现在不再是这种状态：清掉提示，按“还没检测到”处理
    setOutcome((current) => (current === "repair" ? null : current));
    if (manual && choice === "libreoffice") { setOutcome("lo-missing"); return true; }
    return false;
  }, [choice]);

  const check = useCallback(async (manual = false) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setChecking(true);
    try {
      const next = await detect();
      if (!evaluate(next, manual) && manual) {
        // 手动检测仍没找到：LibreOffice 给“手动选择”，WPS 给排查建议
        setOutcome((current) => current ?? (choice === "libreoffice" ? "lo-missing" : "notfound"));
      }
    } finally {
      inFlight.current = false;
      setChecking(false);
    }
  }, [detect, evaluate, choice]);

  // 打开时：如果三类文件都已能完整转换（例如上次关掉向导后装好了），直接显示结果
  useEffect(() => {
    if (!status) return;
    const ready = (["docx", "xlsx", "pptx"]).every((ext) => { const plan = planFor(ext, status, preferences); return plan?.supported && !plan.simplified; });
    if (ready && step === "choose") { setOutcome("ready"); setStep("result"); }
    // 只在打开时判断一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 定时检测（向导开着时每 5 秒，最多 5 分钟）与切回窗口时检测
  useEffect(() => {
    if (!polling) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
      if (Date.now() > deadline) {
        window.clearInterval(timer);
        setOutcome((current) => current ?? "notfound");
        if (step !== "result") setStep("result");
        return;
      }
      void check(false);
    }, POLL_MS);
    const onFocus = () => { if (Date.now() <= deadline) void check(false); };
    window.addEventListener("focus", onFocus);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", onFocus); };
  }, [polling, deadline, check, step]);

  // 有结论就进入结果页
  useEffect(() => { if (outcome && outcome !== "repair" && step !== "result") setStep("result"); }, [outcome, step]);

  const restart = () => { setOutcome(null); pending.current = ""; setDeadline(Date.now() + POLL_LIMIT_MS); setNow(Date.now()); };
  const startInstall = (next: Choice) => {
    setChoice(next);
    restart();
    setStep("install");
    void openUrl(DOWNLOAD[next]).catch(() => undefined);
  };
  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000));
  const forcedBuiltin = (["documents", "spreadsheets"] as EngineCategory[]).filter((category) => preferences[category] === "builtin");
  const rows = useMemo(() => (Object.keys(CATEGORY_COPY) as EngineCategory[]).map((category) => {
    const ext = category === "documents" ? "docx" : category === "spreadsheets" ? "xlsx" : "pptx";
    return { category, plan: status ? planFor(ext, status, preferences) : undefined };
  }), [status, preferences]);
  const addedLabel = added.length ? (added.some((id) => WPS_IDS.includes(id)) ? "WPS" : added.includes("libreoffice") ? "LibreOffice" : status?.engines[added[0]]?.label ?? "转换引擎") : "";

  return (
    <Layer className="modal-layer" role="dialog" aria-modal="true" aria-labelledby="ew-title">
      <section className="ew-card">
        <button className="icon-button modal-close" onClick={onClose} aria-label="关闭安装向导"><Icon name="close" /></button>
        <ol className="ew-steps" aria-label="步骤">
          {["选择", "下载安装", "等待安装", "结果"].map((label, index) => {
            // 下载安装与等待安装同时进行：安装页同时点亮第 2、3 步
            const active = step === "choose" ? index === 0 : step === "install" ? index === 1 || index === 2 : index === 3;
            const done = step === "install" ? index === 0 : step === "result" ? index < 3 : false;
            return <li key={label} className={active ? "active" : done ? "done" : ""}><i>{done ? <Icon name="check" size={12} /> : index + 1}</i>{label}</li>;
          })}
        </ol>

        {step === "choose" ? (
          <div className="ew-body">
            <h2 id="ew-title">这台电脑还没有转换引擎</h2>
            <p className="ew-lead">装一个免费软件，Word、Excel、PPT 就能和原文件一样转成 PDF。PDF 处理、OCR、图片和文本转 PDF 不受影响。</p>
            <div className="ew-choices">
              {(["wps", "libreoffice"] as Choice[]).map((key) => (
                <article key={key} className={`ew-choice${key === "wps" ? " primary" : ""}`}>
                  <header><b>{CHOICE_COPY[key].name}</b><em>{CHOICE_COPY[key].tag}</em></header>
                  <ul>{CHOICE_COPY[key].points.map((point) => <li key={point}><Icon name="check" size={14} />{point}</li>)}</ul>
                  <p>{CHOICE_COPY[key].note}</p>
                  <button className={key === "wps" ? "button primary" : "button ghost"} onClick={() => startInstall(key)}>去官网下载</button>
                </article>
              ))}
              <article className="ew-choice muted">
                <header><b>暂不安装</b></header>
                <p>Word、Excel 用内置简易版式（页眉页脚、文本框、图表可能丢失）；PPT 和旧格式 DOC、XLS 无法转换。</p>
                <button className="button ghost" onClick={onClose}>知道了</button>
              </article>
            </div>
            <p className="ew-foot">身边有装了 Office 的电脑？也可以在 Word / PPT 里“另存为 PDF”，再用 DocBox 处理。需要联网下载安装包，装好后 DocBox 不需要联网。</p>
          </div>
        ) : null}

        {step === "install" ? (
          <div className="ew-body">
            <h2 id="ew-title">安装 {CHOICE_COPY[choice].name}</h2>
            <p className="ew-lead">官网已在浏览器中打开。照下面做，装好后 DocBox 会自动发现，不用回来点检测。<button className="text-link" onClick={() => void openUrl(DOWNLOAD[choice]).catch(() => undefined)}>没打开？再打开一次</button></p>
            <ol className="ew-guide">
              {STEPS[choice].map((item, index) => (
                <li key={item.title}><StepArt index={index} choice={choice} /><div><b>{index + 1}. {item.title}</b><p>{item.text}</p></div></li>
              ))}
            </ol>
            {outcome === "repair" ? <RepairNote onOpenSettings={onOpenSettings} /> : null}
            <footer className="ew-wait">
              <span className={`ew-pulse${checking ? " busy" : ""}`} aria-hidden="true" />
              <span><b>正在等待安装完成…</b><small>每 5 秒自动检测一次，还剩 {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}</small></span>
              <span className="ew-grow" />
              <button className="button ghost small" onClick={() => setStep("choose")}>换一个</button>
              <button className="button primary small" onClick={() => void check(true)} disabled={checking}>{checking ? "检测中…" : "我装好了，检测"}</button>
            </footer>
          </div>
        ) : null}

        {step === "result" ? (
          <div className="ew-body">
            {outcome === "success" || outcome === "ready" ? <>
              <h2 id="ew-title" className="ew-ok"><Icon name="check" size={22} />{outcome === "success" ? `已检测到 ${addedLabel}，现在可以完整转换了` : "这台电脑已经可以完整转换了"}</h2>
              <EngineRows rows={rows} />
              {forcedBuiltin.length ? <p className="ew-warn"><Icon name="info" size={14} />你在设置里让{forcedBuiltin.map((item) => CATEGORY_COPY[item].title).join("、")}只用内置简易版式。<button className="text-link" onClick={onResetPreferences}>改回自动选择</button></p> : null}
              <p className="ew-note">{outcome === "success" ? `PPT 和旧格式 DOC、XLS 现在也能转了。首次转换要先启动 ${addedLabel}，可能需要 15–50 秒，属于正常。` : "转换时会自动使用上面的引擎；首次启动 Office / WPS 可能需要 15–50 秒，属于正常。"}</p>
              <footer className="ew-actions"><button className="button ghost" onClick={onOpenSettings}>引擎设置</button><span className="ew-grow" /><button className="button primary" onClick={onClose}>回到刚才的页面</button></footer>
            </> : outcome === "repair" ? <>
              <h2 id="ew-title">装好了，但还不能调用</h2>
              <RepairNote onOpenSettings={onOpenSettings} />
              <footer className="ew-actions"><span className="ew-grow" /><button className="button primary" onClick={() => { restart(); setStep("install"); }}>修好了，继续检测</button></footer>
            </> : outcome === "lo-missing" ? <>
              <h2 id="ew-title">没找到 LibreOffice</h2>
              <p className="ew-lead">如果已经装好，可能装在了别的位置。请手动选择它的 <code>program\soffice.exe</code>，选好后会立即检测。</p>
              <footer className="ew-actions"><button className="button ghost" onClick={() => { restart(); setStep("install"); }}>继续等待</button><span className="ew-grow" /><button className="button primary" onClick={async () => { await onChooseLibreOffice(); restart(); void check(true); }}>手动选择 soffice.exe</button></footer>
            </> : outcome === "failed" ? <>
              <h2 id="ew-title">转换组件没能运行</h2>
              <p className="ew-lead">DocBox 的检测组件被拦截了，装了引擎也用不上。常见原因是杀毒软件：请在 360、火绒或 Windows 安全中心的信任区添加 DocBox 的安装文件夹，然后再检测。仍不行请重新安装 DocBox。</p>
              <footer className="ew-actions"><span className="ew-grow" /><button className="button primary" onClick={() => { restart(); void check(true); }}>再检测一次</button></footer>
            </> : <>
              <h2 id="ew-title">还没检测到 {CHOICE_COPY[choice].name.replace(" Office 个人版", "")}</h2>
              <p className="ew-lead">如果还在安装，装好后点“再检测一次”。已经装好仍检测不到，可以依次试试：</p>
              <ol className="ew-tips">
                <li>先打开一次 {choice === "wps" ? "WPS，关掉登录、激活之类的弹窗" : "LibreOffice"}，再回来检测。</li>
                <li>重启电脑后再检测。</li>
                <li>可能被杀毒软件拦截：在杀毒软件的信任区添加 DocBox 的安装文件夹。</li>
              </ol>
              <footer className="ew-actions">
                <button className="button ghost" onClick={() => { setChoice(choice === "wps" ? "libreoffice" : "wps"); setStep("choose"); }}>改用 {choice === "wps" ? "LibreOffice" : "WPS"}</button>
                <span className="ew-grow" />
                <button className="button primary" onClick={() => { restart(); setStep("install"); void check(true); }} disabled={checking}>再检测一次</button>
              </footer>
            </>}
          </div>
        ) : null}
      </section>
    </Layer>
  );
}

function EngineRows({ rows }: { rows: { category: EngineCategory; plan: ReturnType<typeof planFor> }[] }) {
  return (
    <ul className="ew-rows">
      {rows.map(({ category, plan }) => (
        <li key={category}><span><b>{CATEGORY_COPY[category].title}</b><small>{CATEGORY_COPY[category].formats}</small></span>
          <em className={!plan || !plan.supported ? "bad" : plan.simplified ? "warn" : "ok"}>{!plan ? "—" : !plan.supported ? "无法转换" : plan.simplified ? `${plan.label}（效果有偏差）` : `用 ${plan.label} 转换`}</em></li>
      ))}
    </ul>
  );
}

function RepairNote({ onOpenSettings }: { onOpenSettings: () => void }) {
  return (
    <div className="ew-repair">
      <p><Icon name="info" size={14} /><b>检测到 WPS 或 Office，但它供其他软件调用的接口没登记好。</b></p>
      <ul>
        <li>WPS：打开开始菜单 → WPS Office → 配置工具 → 高级 → 修复；或重新安装 WPS。</li>
        <li>Office：Windows 设置 → 应用 → 已安装的应用 → Microsoft Office → 修改 → 快速修复。</li>
      </ul>
      <p className="ew-note">修复后 DocBox 会继续自动检测。<button className="text-link" onClick={onOpenSettings}>查看详细说明</button></p>
    </div>
  );
}

/** 安装步骤示意图：只画通用流程（浏览器、安装包、勾选项、DocBox），不画第三方安装界面的具体样子。 */
function StepArt({ index, choice }: { index: number; choice: Choice }) {
  const last = index === STEPS[choice].length - 1;
  const kind = index === 0 ? "browser" : index === 1 ? "installer" : last ? "docbox" : "options";
  return (
    <svg className="ew-art" viewBox="0 0 96 64" aria-hidden="true">
      <rect x="4" y="6" width="88" height="52" rx="6" className="ew-art-frame" />
      {kind === "browser" ? <>
        <rect x="4" y="6" width="88" height="11" rx="6" className="ew-art-bar" />
        <circle cx="12" cy="11.5" r="1.8" className="ew-art-dim" /><circle cx="18" cy="11.5" r="1.8" className="ew-art-dim" />
        <rect x="16" y="26" width="40" height="5" rx="2" className="ew-art-dim" />
        <rect x="16" y="35" width="28" height="4" rx="2" className="ew-art-dim" />
        <rect x="60" y="40" width="22" height="9" rx="3" className="ew-art-acc" />
        <path d="M71 28 v8 m-3 -3 l3 3 l3 -3" className="ew-art-line" />
      </> : kind === "installer" ? <>
        <rect x="14" y="16" width="20" height="24" rx="3" className="ew-art-acc" />
        <path d="M20 26 h8 M20 31 h8" className="ew-art-on" />
        <rect x="42" y="20" width="40" height="5" rx="2" className="ew-art-dim" />
        <rect x="42" y="30" width="40" height="6" rx="3" className="ew-art-dim" />
        <rect x="42" y="30" width="26" height="6" rx="3" className="ew-art-acc" />
        <rect x="60" y="44" width="22" height="8" rx="3" className="ew-art-acc" />
      </> : kind === "options" ? <>
        {[18, 30, 42].map((y, row) => <g key={y}><rect x="16" y={y} width="9" height="9" rx="2" className={row === 0 ? "ew-art-acc" : "ew-art-box"} />{row === 0 ? <path d={`M18 ${y + 4.5} l2 2 l4 -4`} className="ew-art-on" /> : null}<rect x="30" y={y + 2} width={row === 0 ? 44 : 36} height="5" rx="2" className="ew-art-dim" /></g>)}
      </> : <>
        <rect x="14" y="16" width="30" height="34" rx="4" className="ew-art-box" />
        <path d="M22 25 h14 M22 31 h14 M22 37 h9" className="ew-art-line" />
        <circle cx="66" cy="33" r="13" className="ew-art-acc" />
        <path d="M60 33 l4 4 l8 -8" className="ew-art-on" />
      </>}
    </svg>
  );
}
