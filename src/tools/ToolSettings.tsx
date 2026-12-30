// 各工具的设置栏：工具页右侧和文档界面“转换”右栏共用。
import type { ReactNode } from "react";
import { TOOLS, type ToolId } from "../product";
import { Icon } from "../icons/Icon";
import { Slider } from "../components/Slider";
import { StampSettings } from "../stamp/StampSettings";
import { SETTING_TEXT as T, TOOL_CAUTION } from "../text/tools";
import { COMPRESS_LEVELS, PER_FILE, type CompressLevel, type ToolOptions } from "./perFile";

export type StampSource = { path: string | null; name: string; password?: string | null } | null;
type Props = {
  toolId: ToolId;
  options: ToolOptions;
  onChange: (patch: Partial<ToolOptions>) => void;
  /** 水印页码预览用的 PDF。 */
  stampSource: StampSource;
  /** 工具页“转成 PDF”类工具的引擎选择，右栏不用。 */
  engineField?: ReactNode;
};

export const needsToolPassword = (toolId: ToolId) => toolId === "encrypt-pdf" || toolId === "decrypt-pdf";

type FieldProps = Pick<Props, "options" | "onChange">;

function Check({ checked, label, note, onChange }: { checked: boolean; label: string; note: string; onChange: (value: boolean) => void }) {
  return <label className="check-field"><input type="checkbox" checked={checked} onChange={(event) => onChange(event.currentTarget.checked)} /><span><b>{label}</b><small>{note}</small></span></label>;
}

export function ConflictField({ options, onChange }: FieldProps) {
  return <label className="field"><span>{T.conflict}</span><select value={options.conflictPolicy} onChange={(event) => onChange({ conflictPolicy: event.currentTarget.value as ToolOptions["conflictPolicy"] })}><option value="rename">{T.conflictRename}</option><option value="overwrite">{T.conflictOverwrite}</option><option value="skip">{T.conflictSkip}</option></select></label>;
}

export function ToolSettings({ toolId, options, onChange, stampSource, engineField }: Props) {
  const ocr = toolId === "pdf-excel" || TOOLS.find((tool) => tool.id === toolId)?.group === "ocr";
  const caution = toolId === "pdf-word" && options.wordMode === "text" ? T.wordTextNote : TOOL_CAUTION[toolId];
  return <>
    {engineField}
    {PER_FILE[toolId] ? null : <p className="setting-line">{T.order}</p>}
    {toolId === "batch-pdf" ? <label className="field"><span>{T.naming}</span><input value={options.namingRule} onChange={(event) => onChange({ namingRule: event.currentTarget.value })} placeholder="{name}" /><small>{T.namingNote}</small></label> : null}
    {toolId === "split-pdf" ? <label className="field"><span>{T.split}</span><input type="number" min="1" value={options.pagesPerFile} onChange={(event) => onChange({ pagesPerFile: Math.max(1, Number(event.currentTarget.value) || 1) })} /><small>{T.splitNote}</small></label> : null}
    {toolId === "pdf-images" || toolId === "pdf-ppt" ? <Slider label={T.dpi} unit=" DPI" min={toolId === "pdf-ppt" ? 96 : 72} max={600} step={6} value={options.imageDpi} note={T.dpiNote} onChange={(imageDpi) => onChange({ imageDpi })} /> : null}
    {toolId === "pdf-word" ? <>
      <label className="field"><span>{T.wordMode}</span><select value={options.wordMode} onChange={(event) => onChange({ wordMode: event.currentTarget.value as ToolOptions["wordMode"] })}><option value="layout">{T.wordLayout}</option><option value="text">{T.wordText}</option></select></label>
      <Check checked={options.wordOcr} label={T.wordOcr} note={T.wordOcrNote} onChange={(wordOcr) => onChange({ wordOcr })} />
    </> : null}
    {ocr ? <Slider label={T.ocr} unit="%" min={50} max={99} value={options.ocrConfidence} note={T.ocrNote} onChange={(ocrConfidence) => onChange({ ocrConfidence })} /> : null}
    {toolId === "ocr-text" || toolId === "ocr-markdown" ? <Check checked={options.ocrMergeLines} label={T.mergeLines} note={T.mergeLinesNote} onChange={(ocrMergeLines) => onChange({ ocrMergeLines })} /> : null}
    {toolId === "compress-pdf" ? <>
      <label className="field"><span>{T.compress}</span><select value={options.compressLevel} onChange={(event) => onChange({ compressLevel: event.currentTarget.value as CompressLevel })}>{COMPRESS_LEVELS.map((level) => <option key={level.id} value={level.id}>{level.label}</option>)}</select><small>{COMPRESS_LEVELS.find((level) => level.id === options.compressLevel)?.hint}</small></label>
      <Check checked={options.compressGrayscale} label={T.gray} note={T.grayNote} onChange={(compressGrayscale) => onChange({ compressGrayscale })} />
    </> : null}
    {toolId === "stamp-pdf" ? <StampSettings options={options.stampOptions} onChange={(stampOptions) => onChange({ stampOptions })} sourcePath={stampSource?.path ?? null} password={stampSource?.password ?? options.password} /> : null}
    {toolId === "encrypt-pdf" ? <label className="field"><span>{T.newPassword}</span><input type="password" autoComplete="new-password" value={options.password} onChange={(event) => onChange({ password: event.currentTarget.value })} placeholder={T.newPasswordHint} /><small>{T.newPasswordNote}</small></label> : null}
    {toolId === "decrypt-pdf" ? <label className="field"><span>{T.oldPassword}</span><input type="password" autoComplete="off" value={options.password} onChange={(event) => onChange({ password: event.currentTarget.value })} placeholder={T.oldPasswordHint} /></label> : null}
    {PER_FILE[toolId] ? <ConflictField options={options} onChange={onChange} /> : null}
    {caution ? <p className="setting-caution"><Icon name="info" size={16} /><span>{caution}</span></p> : null}
  </>;
}
