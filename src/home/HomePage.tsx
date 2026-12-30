// 首页：一个盒子，插着四个文件夹。文件放进来后盒子托出第一页，指到哪个工具，纸就先演示那个动作。
import { useEffect, useMemo, useRef, useState, type PointerEvent, type FocusEvent } from "react";
import { GROUP_COPY, TOOLS, type ToolId } from "../product";
import { ToolArt } from "../icons/ToolArt";
import { openEngineWizard } from "../engine-wizard/bus";
import { DemoPaper } from "../paper/DemoPaper";
import { rememberFolder, tossPaper } from "../paper/motion";
import { HOME_TEXT as T, SHORT_NAME } from "../text/home";
import { anyToolFits, fileName, isPdf, toolFitsFiles } from "../tools/formats";
import { EngineStrip } from "./EngineStrip";

export type HomeGroup = keyof typeof GROUP_COPY;
const GROUPS = Object.keys(GROUP_COPY) as HomeGroup[];

/** 窗口级拖放由 App 接收，再转给首页。坐标是页面坐标；拖动途中文件夹里有什么还不知道。 */
export type HomeDrop = {
  over: (paths: string[], x: number, y: number) => void;
  leave: () => void;
  drop: (files: string[], x: number, y: number) => void;
};

type Props = {
  engine: Parameters<typeof EngineStrip>[0];
  slidesReady: boolean;
  registerDrop: (drop: HomeDrop | null) => void;
  onPickFiles: () => Promise<string[]>;
  onPickFolder: () => void;
  onOpenGroup: (group: HomeGroup) => void;
  onOpenTool: (id: ToolId) => void;
  /** 用这个工具处理这些文件 */
  onUse: (id: ToolId, files: string[]) => void;
};

/** 没有扩展名的多半是文件夹，松手之前先不判断。 */
const looksLikeFile = (path: string) => /\.[^.\\/]+$/.test(path);
const toolAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-tool]")?.dataset.tool as ToolId | undefined;
const merge = (held: string[], more: string[]) => {
  const known = new Set(held.map((path) => path.toLowerCase()));
  return [...held, ...more.filter((path) => !known.has(path.toLowerCase()))];
};

function mainTool(files: string[]): { id: ToolId; label: string } | null {
  if (files.length === 0) return null;
  if (files.every(isPdf)) return files.length === 1 ? { id: "read-pdf", label: T.openPdf } : { id: "merge-pdf", label: T.mergePdf };
  return toolFitsFiles("mixed-pdf", files) ? { id: "mixed-pdf", label: files.length > 1 ? T.toOnePdf : T.toPdf } : null;
}

export function HomePage({ engine, slidesReady, registerDrop, onPickFiles, onPickFolder, onOpenGroup, onOpenTool, onUse }: Props) {
  const [held, setHeld] = useState<string[]>([]);
  const [dragging, setDragging] = useState<string[] | null>(null);
  const [aim, setAim] = useState<ToolId | null>(null);
  const [pointed, setPointed] = useState<ToolId | null>(null);
  const [warning, setWarning] = useState("");
  const stage = useRef<HTMLDivElement>(null);

  // 拖动时把正在拖的也算进去，能用的工具提前亮起来
  const incoming = useMemo(() => (dragging ?? []).filter(looksLikeFile), [dragging]);
  const files = useMemo(() => merge(held, incoming), [held, incoming]);
  const picking = files.length > 0;
  const lit = useMemo(() => new Set(TOOLS.filter((tool) => toolFitsFiles(tool.id, files)).map((tool) => tool.id)), [files]);

  useEffect(() => {
    if (!warning) return;
    const timer = window.setTimeout(() => setWarning(""), 3200);
    return () => window.clearTimeout(timer);
  }, [warning]);

  function choose(id: ToolId, list = held) {
    if (list.length === 0) {
      if (id === "ppt-pdf" && !slidesReady) openEngineWizard("home-tool");
      else onOpenTool(id);
      return;
    }
    if (!toolFitsFiles(id, list)) {
      const accepts = TOOLS.find((tool) => tool.id === id)?.accepts.replace(/ · /g, "、") ?? "";
      setWarning((list.length > 1 ? T.misfitMany : T.misfit)(SHORT_NAME[id], accepts));
      return;
    }
    onUse(id, list);
  }

  function put(more: string[]) {
    const usable = more.filter((path) => anyToolFits([path]));
    if (usable.length === 0) { if (more.length) setWarning(T.unknown); return; }
    setPointed(null);
    setHeld((current) => merge(current, usable));
  }

  function putBack() {
    if (stage.current) tossPaper(stage.current);
    setHeld([]);
    setPointed(null);
    setWarning("");
  }

  const handlers = useRef<HomeDrop | null>(null);
  handlers.current = {
    over: (paths, x, y) => {
      if (paths.length) setDragging((current) => current ?? paths);
      setAim(toolAt(x, y) ?? null);
    },
    leave: () => { setDragging(null); setAim(null); },
    drop: (dropped, x, y) => {
      const target = toolAt(x, y);
      setDragging(null);
      setAim(null);
      const list = merge(held, dropped);
      if (dropped.length === 0) setWarning(T.unknown);
      else if (target && toolFitsFiles(target, list)) onUse(target, list);
      else put(dropped);
    },
  };
  useEffect(() => {
    registerDrop({ over: (...args) => handlers.current?.over(...args), leave: () => handlers.current?.leave(), drop: (...args) => handlers.current?.drop(...args) });
    return () => registerDrop(null);
  }, [registerDrop]);

  const point = (event: PointerEvent | FocusEvent) => {
    const id = (event.target as HTMLElement).closest<HTMLElement>("[data-tool]")?.dataset.tool as ToolId | undefined;
    setPointed(id && lit.has(id) ? id : null);
  };

  const main = mainTool(held);
  const title = dragging ? T.letGo : held.length > 1 ? T.many(fileName(held[0]), held.length) : held.length ? fileName(held[0]) : T.ask;
  const note = warning || (held.length ? (anyToolFits(held) ? T.choose : T.noTool) : T.askNote);
  const last = held[held.length - 1];
  const state = `${held.length ? " holding" : ""}${picking ? " picking" : ""}${dragging ? " dragging" : ""}`;
  return (
    <div className={`box-page${state}`} onPointerOver={point} onFocus={point}>
      <section className="box-ask" aria-live="polite">
        <h1>{title}</h1>
        <p className={warning ? "warn" : ""}>{note}</p>
        <div className="box-actions">
          {held.length ? <>
            {main ? <button className="button primary" data-tool={main.id} onClick={() => choose(main.id)}>{main.label}</button> : null}
            <button className="button text-button" onClick={putBack}>{T.putBack}</button>
          </> : <>{T.or} <button className="text-link" onClick={() => void onPickFiles().then(put)}>{T.file}</button> {T.orWord} <button className="text-link" onClick={onPickFolder}>{T.folder}</button></>}
        </div>
      </section>
      <div className="box-paper" ref={stage}>{last ? <DemoPaper key={last} path={last} tool={pointed} /> : null}</div>
      <div className="box-back" aria-hidden="true" />
      <div className="box-folders">
        {GROUPS.map((group) => {
          const tools = TOOLS.filter((tool) => tool.group === group);
          return (
            <section key={group} className={`folder tint-${group}${tools.some((tool) => lit.has(tool.id)) ? " useful" : ""}`}>
              <h2><button className="folder-tab" onClick={(event) => { rememberFolder(event.currentTarget.closest(".folder")!.getBoundingClientRect()); onOpenGroup(group); }}>{GROUP_COPY[group].title}</button></h2>
              <div className="folder-tools">
                {tools.map((tool) => {
                  const locked = tool.id === "ppt-pdf" && !slidesReady && engine.status !== undefined;
                  return <button key={tool.id} data-tool={tool.id} className={`folder-tool${lit.has(tool.id) ? " lit" : ""}${aim === tool.id && (lit.has(tool.id) || !incoming.length) ? " aim" : ""}`}
                    title={locked ? T.pptLocked : tool.title} aria-label={tool.title} onClick={() => choose(tool.id)}><ToolArt id={tool.id} /><span>{SHORT_NAME[tool.id]}</span></button>;
                })}
              </div>
            </section>
          );
        })}
      </div>
      <div className="box-front"><EngineStrip {...engine} /></div>
    </div>
  );
}
