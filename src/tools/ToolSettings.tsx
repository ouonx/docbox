// 各工具的设置栏（v0.7.1 第 14 项从 App.tsx 抽出）：工具页右侧“转换设置”和文档界面“转换”右栏共用。
import type { ReactNode } from "react";
import { TOOLS, type ToolId } from "../product";
import { Icon } from "../icons/Icon";
import { StampSettings } from "../stamp/StampSettings";
import { COMPRESS_LEVELS, PER_FILE, TOOL_NOTES, type CompressLevel, type ToolOptions } from "./perFile";

type Props = {
  toolId: ToolId;
  options: ToolOptions;
  onChange: (patch: Partial<ToolOptions>) => void;
  /** 水印页码预览用的 PDF（工具页为左侧选中的文件，文档右栏为当前文档）。 */
  stampSource: { path: string | null; name: string; password?: string | null } | null;
  /** 工具页“转成 PDF”类工具的引擎说明（由 App 提供，右栏不用）。 */
  engineNote?: ReactNode;
  /** 文档右栏：只处理当前这一个文件，省去“左侧列表”相关的提示。 */
  inDocument?: boolean;
};

export function needsDpi(toolId: ToolId) {
  return toolId === "pdf-images" || toolId === "pdf-ppt";
}
export function needsOcrThreshold(toolId: ToolId) {
  return TOOLS.find((tool) => tool.id === toolId)?.group === "ocr" || toolId === "pdf-excel";
}
export function needsToolPassword(toolId: ToolId) {
  return toolId === "encrypt-pdf" || toolId === "decrypt-pdf";
}

export function ToolSettings({ toolId, options, onChange, stampSource, engineNote, inDocument = false }: Props) {
  const isPerFile = Boolean(PER_FILE[toolId]);
  const dpi = needsDpi(toolId);
  const ocr = needsOcrThreshold(toolId);
  const needsPassword = needsToolPassword(toolId);
  const minDpi = toolId === "pdf-ppt" ? 96 : 72;
  return <>
    {toolId === "batch-pdf" ? <>
      <label className="field"><span>文件命名规则</span><input value={options.namingRule} onChange={(event) => onChange({ namingRule: event.currentTarget.value })} placeholder="{name}_{index}" /><small>可用变量：&#123;name&#125;、&#123;index&#125;</small></label>
    </> : null}
    {toolId === "split-pdf" ? <label className="field"><span>每个文件包含页数</span><input type="number" min="1" value={options.pagesPerFile} onChange={(event) => onChange({ pagesPerFile: Math.max(1, Number(event.currentTarget.value) || 1) })} /><small>填 1 表示逐页拆分，结果打包为 ZIP。</small></label> : null}
    {dpi ? <label className="field"><span>导出清晰度（DPI）</span><input type="number" min={minDpi} max="600" value={options.imageDpi} onChange={(event) => onChange({ imageDpi: Math.min(600, Math.max(minDpi, Number(event.currentTarget.value) || 150)) })} /><small>推荐 150；数值越高，文件越大。</small></label> : null}
    {ocr ? <label className="field"><span>低置信度阈值 <em className="plain-note">识别把握不足的提醒线</em></span><div className="range-row"><input type="range" min="50" max="99" value={options.ocrConfidence} onChange={(event) => onChange({ ocrConfidence: Number(event.currentTarget.value) })} /><b>{options.ocrConfidence}%</b></div><small>文字识别的把握低于这个数时，结果会标记为“请人工核对”，不会删除文字。推荐保持 80%；图片模糊时可调到 65%–75%。</small></label> : null}
    {toolId === "ocr-text" || toolId === "ocr-markdown" ? <label className="check-field"><input type="checkbox" checked={options.ocrMergeLines} onChange={(event) => onChange({ ocrMergeLines: event.currentTarget.checked })} /><span><b>合并成段落</b><small>把同一段的几行连成一段，方便复制和编辑。不勾选时按扫描件原来的行输出。</small></span></label> : null}
    {toolId === "compress-pdf" ? <>
      <label className="field"><span>压缩档位</span><select value={options.compressLevel} onChange={(event) => onChange({ compressLevel: event.currentTarget.value as CompressLevel })}>{COMPRESS_LEVELS.map((level) => <option key={level.id} value={level.id}>{level.label}</option>)}</select><small>{COMPRESS_LEVELS.find((level) => level.id === options.compressLevel)?.hint}</small></label>
      <label className="check-field"><input type="checkbox" checked={options.compressGrayscale} onChange={(event) => onChange({ compressGrayscale: event.currentTarget.checked })} /><span><b>图片转为灰度</b><small>只处理页面中的图片，文字和线条颜色不变；适合扫描件。</small></span></label>
    </> : null}
    {toolId === "stamp-pdf" ? <StampSettings options={options.stampOptions} onChange={(stampOptions) => onChange({ stampOptions })} sourcePath={stampSource?.path ?? null} password={stampSource?.password ?? options.password} /> : null}
    {needsPassword ? <label className="field"><span>{toolId === "decrypt-pdf" ? "原 PDF 密码" : "设置 PDF 密码"}</span><input type="password" value={options.password} onChange={(event) => onChange({ password: event.currentTarget.value })} placeholder="请输入密码" /></label> : null}
    {engineNote}
    {!isPerFile && !TOOL_NOTES[toolId] && !dpi && !ocr && !needsPassword && toolId !== "batch-pdf" && toolId !== "split-pdf" && toolId !== "stamp-pdf" && toolId !== "compress-pdf" && !engineNote ? <section className="setting-note neutral"><b>无需额外设置</b><p>确认左侧文件和顺序后，在底部选择保存位置并开始。</p></section> : null}
    {isPerFile ? <label className="field"><span>同名文件处理</span><select value={options.conflictPolicy} onChange={(event) => onChange({ conflictPolicy: event.currentTarget.value as ToolOptions["conflictPolicy"] })}><option value="rename">自动重命名</option><option value="overwrite">覆盖原文件</option><option value="skip">跳过该文件</option></select></label> : null}
    {TOOL_NOTES[toolId]?.ocr ? <div className="field readonly-field"><span>OCR 语言</span><b>中文 + 英文</b></div> : null}
    {toolId === "pdf-word" ? <>
      <div className="field"><span>还原方式</span>
        <label className="radio-line"><input type="radio" name={inDocument ? "doc-word-mode" : "word-mode"} checked={options.wordMode === "layout"} onChange={() => onChange({ wordMode: "layout" })} /> 保留版式（推荐）</label>
        <label className="radio-line"><input type="radio" name={inDocument ? "doc-word-mode" : "word-mode"} checked={options.wordMode === "text"} onChange={() => onChange({ wordMode: "text" })} /> 只要文字，方便编辑</label>
      </div>
      <label className="check-field"><input type="checkbox" checked={options.wordOcr} onChange={(event) => onChange({ wordOcr: event.currentTarget.checked })} /><span><b>扫描页自动识别并 OCR</b><small>关闭后跳过扫描页，转换更快，扫描页位置只留一行提示。</small></span></label>
    </> : TOOL_NOTES[toolId]?.scan ? <div className="field readonly-field"><span>扫描页</span><b>自动识别并 OCR</b></div> : null}
    {TOOL_NOTES[toolId]?.notice ? <p className="tool-notice"><Icon name="info" size={16} /><span>{toolId === "pdf-word" && options.wordMode === "text" ? "只保留文字，图片、表格框线和版式会省略；表格按行输出，单元格用制表符分隔。" : TOOL_NOTES[toolId]!.notice}</span></p> : null}
    {toolId === "stamp-pdf" && !inDocument ? <p className="plain-note stamp-hint">预览所选文件：{stampSource?.name ?? "在左侧列表中点一个文件"}</p> : null}
  </>;
}
