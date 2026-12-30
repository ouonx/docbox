// 工具页：左边放文件，右边是这个工具的设置，底下是保存位置和开始。水印页的设置在左、实时预览在右。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BatchQueue, type QueueActions } from "../components/BatchQueue";
import type { HomeDrop } from "../home/HomePage";
import { Icon } from "../icons/Icon";
import { ToolArt } from "../icons/ToolArt";
import type { ToolDefinition } from "../product";
import { stampIsEmpty, StampSettings } from "../stamp/StampSettings";
import { TOOL_LINE, TOOL_TEXT as T } from "../text/tools";
import { EngineField, usesEngine, type EngineInfo } from "./EngineField";
import { extension, isPdf, toolMatchesPath } from "./formats";
import type { Job } from "./jobs";
import { PER_FILE, type ToolOptions } from "./perFile";
import { ToolDrop, type ToolDropHandle } from "./ToolDrop";
import { ConflictField, needsToolPassword, ToolSettings } from "./ToolSettings";

type Props = {
  tool: ToolDefinition;
  jobs: Job[];
  selectedId: number | null;
  options: ToolOptions;
  onOptions: (patch: Partial<ToolOptions>) => void;
  engine: EngineInfo;
  outputFolder: string;
  onChooseFolder: () => void;
  onResetFolder: () => void;
  onAddFiles: () => void;
  onAddFolder: () => void;
  /** 拖进来的文件 */
  onDropFiles: (paths: string[]) => void;
  registerDrop: (drop: HomeDrop | null) => void;
  queue: QueueActions;
  /** 这次会处理几个文件；0 表示还不能开始 */
  ready: number;
  running: boolean;
  batch: "idle" | "running" | "paused" | "cancelled";
  onRun: () => void;
  onPause: () => void;
  onCancel: () => void;
};

export function ToolHead({ tool, children }: { tool: ToolDefinition; children?: ReactNode }) {
  return (
    <header className={`page-head tool-head tint-${tool.group}`}>
      <span className="tool-head-art"><ToolArt id={tool.id} size={26} /></span>
      <h1>{tool.title}</h1><p>{TOOL_LINE[tool.id]}</p>
      {children}
    </header>
  );
}

const looksLikeFile = (path: string) => /\.[^.\\/]+$/.test(path);

export function ToolPage(props: Props) {
  const { tool, jobs, options, onOptions } = props;
  const drop = useRef<ToolDropHandle>(null);
  const [landing, setLanding] = useState(false);
  const isStamp = tool.id === "stamp-pdf";
  const perFile = Boolean(PER_FILE[tool.id]);
  const fits = (path: string) => toolMatchesPath(tool.id, path);
  const usable = jobs.filter((job) => fits(job.path));
  // 从空页放进来时，等纸落进盒子再换成列表
  const empty = jobs.length === 0;
  const wasEmpty = useRef(empty);
  const big = !isStamp && (empty || (landing && wasEmpty.current));
  useEffect(() => { if (!landing) wasEmpty.current = empty; }, [empty, landing]);

  const { registerDrop, onDropFiles } = props;
  const receive = useRef(onDropFiles);
  receive.current = onDropFiles;
  useEffect(() => {
    let last: "yes" | "no" = "yes";
    registerDrop({
      over(paths) {
        // 只有刚进窗口时才知道拖的是什么；文件夹先当成能用
        if (paths.length) last = paths.some((path) => !looksLikeFile(path) || fits(path)) ? "yes" : "no";
        drop.current?.over(last);
      },
      leave() { drop.current?.over(""); },
      drop(paths) {
        const good = paths.filter(fits);
        if (good.length === 0) { drop.current?.refuse(T.rejected(paths.length ? extension(paths[0]).toUpperCase() : "")); return; }
        setLanding(true);
        receive.current(good);
        void drop.current?.land().then(() => {
          setLanding(false);
          if (good.length < paths.length) drop.current?.refuse(T.partly(paths.length - good.length));
        });
      },
    });
    return () => registerDrop(null);
  }, [tool.id, registerDrop]);

  const stage = usable.find((job) => job.status === "running");
  const progress = usable.length ? Math.round(usable.reduce((sum, job) => sum + job.progress, 0) / usable.length) : 0;
  const missing = usable.length === 0 ? T.needFile
    : needsToolPassword(tool.id) && !options.password ? T.needPassword
    : isStamp && stampIsEmpty(options.stampOptions) ? T.needStamp : "";
  const attention = usable.filter((job) => job.status === "failed" || (job.locked && !job.password && tool.id !== "decrypt-pdf" && job.status === "waiting")).length;
  const hint = stage ? [stage.detail, stage.hint].filter(Boolean).join("，")
    : missing || `${T.done(usable.filter((job) => job.status === "completed").length, usable.length)}${attention ? T.attention(attention) : ""}`;

  const list = jobs.length ? <BatchQueue {...props.queue} jobs={jobs} selectedId={isStamp ? props.selectedId : null} narrow={isStamp} reorder={!perFile} ignoreLock={tool.id === "decrypt-pdf"} matches={(job) => fits(job.path)} /> : null;
  const dropZone = <ToolDrop key={tool.id} ref={drop} tool={tool} big={big} first={!jobs.length} onPick={props.onAddFiles} />;
  const source = usable.find((job) => job.id === props.selectedId) ?? usable[0];

  return (
    <div className="tool-page">
      <ToolHead tool={tool}>
        <button className="button" onClick={props.onAddFolder}><Icon name="create_new_folder" size={16} />{T.addFolder}</button>
        <button className="button" onClick={props.onAddFiles}><Icon name="add" size={16} />{T.addFile}</button>
      </ToolHead>

      {isStamp ? (
        <StampSettings options={options.stampOptions} onChange={(stampOptions) => onOptions({ stampOptions })} sourcePath={source && isPdf(source.path) ? source.path : null} password={source?.password ?? ""}
          before={<section className="stamp-files">{list}{dropZone}</section>} after={<section className="stamp-block"><ConflictField options={options} onChange={onOptions} /></section>} />
      ) : (
        <div className="tool-grid">
          <section className="tool-files">{big ? null : list}{dropZone}</section>
          <aside className="tool-settings">
            <h2>{tool.group === "pdf" ? T.settings : T.convertSettings}</h2>
            <ToolSettings toolId={tool.id} options={options} onChange={onOptions} stampSource={null} engineField={usesEngine(tool.id) ? <EngineField toolId={tool.id} {...props.engine} /> : undefined} />
          </aside>
        </div>
      )}

      <footer className="run-dock">
        <Icon name="folder" size={16} />
        <span className="run-save">{T.saveTo}<b title={perFile ? props.outputFolder : ""}>{!perFile ? T.askWhenStart : props.outputFolder || T.sameFolder}</b></span>
        {perFile ? <button className="text-link" onClick={props.onChooseFolder}>{T.change}</button> : null}
        {perFile && props.outputFolder ? <button className="text-link muted" onClick={props.onResetFolder} title={T.restoreHint}>{T.restore}</button> : null}
        <span className="run-hint" role="status" title={hint}>{hint}</span>
        {props.batch === "running" || props.batch === "paused" ? <><button className="button" onClick={props.onPause}>{props.batch === "paused" ? T.resume : T.pause}</button><button className="button danger" onClick={props.onCancel}>{T.cancel}</button></> : null}
        <button className="button run-button" onClick={props.onRun} disabled={props.running || !props.ready || Boolean(missing)}><Icon name="play_arrow" size={18} />{props.running ? T.running(progress) : props.ready ? T.startCount(props.ready) : T.start}</button>
      </footer>
    </div>
  );
}
