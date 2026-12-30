import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { SettingRow } from "../pages/SettingsPage";
import { DEFAULT_APP_TEXT as T } from "../text/pages";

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
  const note = !available ? T.desktopOnly : status?.stale ? T.stale : status?.isDefault ? T.isDefault : enabled ? T.pending : T.idle;
  return <>
    <SettingRow label title={T.title} note={note}><input type="checkbox" className="switch" checked={enabled} disabled={!available || busy} onChange={(event) => void toggle(event.currentTarget.checked)} /></SettingRow>
    {enabled && !status?.isDefault ? <p className="setting-foot"><button className="text-link" onClick={() => invoke("open_default_apps_settings").catch((reason) => setError(String(reason)))}>{T.goWindows}</button></p> : null}
    {available && !status?.isDefault ? <details className="default-app-guide" open={enabled}><summary>{T.how}</summary><DefaultAppGuide /></details> : null}
    {error ? <p className="error-text">{error}</p> : null}
  </>;
}

/** Windows 11“默认应用”里的三步示意图（示意，不是系统截图）。 */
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
