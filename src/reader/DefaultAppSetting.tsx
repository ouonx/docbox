import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type AssociationStatus = { registered: boolean; stale: boolean; isDefault: boolean; currentProgId: string | null };

/** 设置页：“设为默认 PDF 打开程序”（默认关闭）。状态以注册表为准，不存本地。 */
export function DefaultAppSetting({ available }: { available: boolean }) {
  const [status, setStatus] = useState<AssociationStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = () => invoke<AssociationStatus>("pdf_association_status").then(setStatus).catch(() => setStatus(null));
  useEffect(() => {
    if (!available) return;
    void refresh();
    // 用户在 Windows 设置里选完后回到 DocBox，刷新“当前默认”状态
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [available]);

  async function toggle(enabled: boolean) {
    setBusy(true);
    setError("");
    try {
      setStatus(await invoke<AssociationStatus>("set_pdf_association", { enabled, openSettings: enabled }));
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  const enabled = Boolean(status?.registered);
  return (
    <section className="settings-section">
      <header><span>06</span><div><h2>PDF 打开方式</h2><p>可以让双击 PDF 时直接用 DocBox 阅读器打开。默认关闭。</p></div></header>
      <label className="check-field">
        <input type="checkbox" checked={enabled} disabled={!available || busy} onChange={(event) => void toggle(event.currentTarget.checked)} />
        <span><b>设为默认 PDF 打开程序</b><small>开启后 DocBox 会出现在“打开方式”中，并打开 Windows“默认应用”页面，请在其中把 .pdf 选为 DocBox（Windows 规定必须由你亲自选择）。关闭后撤销 DocBox 的注册。</small></span>
      </label>
      {!available ? <p className="setting-note neutral"><b>仅桌面版可用</b></p> : null}
      {available && status ? (
        <div className="settings-action-row">
          <div><b>{status.isDefault ? "DocBox 已是默认 PDF 程序" : enabled ? "已注册，尚未设为默认" : "未注册"}</b><small>{status.stale ? "注册的程序位置已变化，请关闭后重新开启。" : status.isDefault ? "双击 PDF 会在 DocBox 阅读器中打开。" : enabled ? "在 Windows“默认应用”中选择 DocBox 后生效。" : "双击 PDF 时使用你原来的默认程序。"}</small></div>
          {enabled && !status.isDefault ? <button className="button ghost" onClick={() => invoke("open_default_apps_settings").catch((reason) => setError(String(reason)))}>打开 Windows 设置</button> : null}
        </div>
      ) : null}
      {available && !status?.isDefault ? (
        <details className="default-app-guide" open={enabled && !status?.isDefault}>
          <summary>在 Windows 中怎么选 DocBox？</summary>
          <DefaultAppGuide />
        </details>
      ) : null}
      {error ? <p className="error-text">{error}</p> : null}
    </section>
  );
}

/** v0.7.1 #8：Windows 11“默认应用”里的三步示意图（示意，不是系统截图）。 */
function DefaultAppGuide() {
  return (
    <ol className="default-app-steps">
      <li>
        <div className="dag-shot" aria-hidden="true">
          <div className="dag-crumb">应用 › 默认应用 › <b>DocBox 纸间文档盒</b></div>
          <div className="dag-row"><span>.pdf</span></div>
          <div className="dag-row hot"><i className="dag-app" /><span>Microsoft Edge</span><em>›</em></div>
          <div className="dag-row dim"><span>.xxx</span></div>
        </div>
        <p><b>1</b>开启上面的开关后，Windows 会打开“默认应用 › DocBox”页面。找到 <code>.pdf</code>，点它下方当前的程序。</p>
      </li>
      <li>
        <div className="dag-shot" aria-hidden="true">
          <div className="dag-crumb">选择 .pdf 文件的默认应用</div>
          <div className="dag-row hot"><i className="dag-app docbox" /><span>DocBox 纸间文档盒</span><em>✓</em></div>
          <div className="dag-row dim"><i className="dag-app" /><span>Microsoft Edge</span></div>
          <div className="dag-row dim"><i className="dag-app" /><span>其他程序</span></div>
        </div>
        <p><b>2</b>在弹出的列表里选中 <strong>DocBox 纸间文档盒</strong>。</p>
      </li>
      <li>
        <div className="dag-shot" aria-hidden="true">
          <div className="dag-crumb">选择 .pdf 文件的默认应用</div>
          <div className="dag-row dim"><i className="dag-app docbox" /><span>DocBox 纸间文档盒</span></div>
          <div className="dag-buttons"><span className="dag-btn hot">设置默认值</span><span className="dag-btn">取消</span></div>
        </div>
        <p><b>3</b>点“设置默认值”。回到 DocBox，这里会显示“已是默认 PDF 程序”。</p>
      </li>
    </ol>
  );
}
