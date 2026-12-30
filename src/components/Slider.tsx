import type { CSSProperties } from "react";

type Props = { label: string; value: number; min: number; max: number; step?: number; unit?: string; note?: string; bare?: boolean; onChange: (value: number) => void };

/** 带数值的滑条。bare 时不显示名称（设置页左边已经写了）。 */
export function Slider({ label, value, min, max, step = 1, unit = "", note, bare = false, onChange }: Props) {
  const shown = Math.min(max, Math.max(min, value));
  const fill = { "--fill": `${((shown - min) / (max - min)) * 100}%` } as CSSProperties;
  return (
    <label className={bare ? "slider bare" : "field slider"}>
      <span>{bare ? null : label}<b>{shown}{unit}</b></span>
      <input type="range" min={min} max={max} step={step} value={shown} style={fill} aria-label={label} aria-valuetext={`${shown}${unit}`} onChange={(event) => onChange(Number(event.currentTarget.value))} />
      {note ? <small>{note}</small> : null}
    </label>
  );
}
