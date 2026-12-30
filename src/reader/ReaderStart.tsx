// 还没打开文件时的阅读器：最近看过的 PDF 立在盒子里，拖文件进来时纸向两边让开。
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { HomeDrop } from "../home/HomePage";
import { Icon } from "../icons/Icon";
import { EASE, reducedMotion } from "../paper/motion";
import { START_TEXT as T } from "../text/reader";
import { extension, fileName, isPdf } from "../tools/formats";
import { openLocalPdf, PasswordCancelled, renderThumbnail, RenderQueue } from "./pdfjs";

export type RecentFile = { path: string; time: number };
type Cover = { url: string; ratio: number } | "locked" | "none";

// 封面只渲染第 1 页，一次一个；打不开或加密的显示示意纸，不弹密码框
const COVER_WIDTH = 300;
const covers = new Map<string, Cover>();
const queue = new RenderQueue(1);

function useCover({ path, time }: RecentFile) {
  const key = `${path}|${time}`;
  const [cover, setCover] = useState<Cover | undefined>(() => covers.get(key));
  useEffect(() => {
    let alive = true;
    const known = covers.get(key);
    setCover(known);
    if (known) return;
    const timer = window.setTimeout(() => void queue.run(async () => {
      if (!alive || covers.has(key)) return;
      let opened: Awaited<ReturnType<typeof openLocalPdf>> | null = null;
      let next: Cover = "none";
      try {
        opened = await openLocalPdf(path, () => Promise.resolve(null));
        const page = await renderThumbnail(opened.doc, 1, COVER_WIDTH);
        next = { url: page.url, ratio: page.width / page.height };
      } catch (error) {
        if (error instanceof PasswordCancelled) next = "locked";
      } finally {
        void opened?.task.destroy();
      }
      // 同一个文件重新打开过，旧封面不再需要
      for (const [old, value] of covers) if (old.startsWith(`${path}|`)) { if (typeof value === "object") URL.revokeObjectURL(value.url); covers.delete(old); }
      covers.set(key, next);
    }).then(() => { if (alive) setCover(covers.get(key)); }), 120);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [key]);
  return cover;
}

function opened(time: number) {
  const date = new Date(time), now = new Date();
  const clock = date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return `今天 ${clock}`;
  if (date.toDateString() === new Date(now.getTime() - 86_400_000).toDateString()) return `昨天 ${clock}`;
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

// 每张纸歪一点、高低错开
const TILT = [-1.4, 1, -0.7, 1.5, -1];
const RISE = [242, 222, 236, 216, 232];

type SlotProps = { file: RecentFile; index: number; x: number; scale: number; pitch: number; push: number; hot: boolean; onHot: (hot: boolean) => void; onOpen: (paper: HTMLElement | null) => void };

function Slot({ file, index, x, scale, pitch, push, hot, onHot, onOpen }: SlotProps) {
  const cover = useCover(file);
  const paper = useRef<HTMLDivElement>(null);
  const ratio = typeof cover === "object" ? cover.ratio : 210 / 297;
  const wide = ratio > 1;
  const width = (wide ? 230 : 216) * scale;
  const name = fileName(file.path);
  const events = { onPointerEnter: () => onHot(true), onPointerLeave: () => onHot(false), onClick: () => onOpen(paper.current) };
  const style = { left: x - width / 2, width, height: width / ratio, bottom: `calc(100% + ${(wide ? 76 : RISE[index]) * scale - width / ratio}px)`, "--tilt": `${TILT[index]}deg`, "--push": `${push}px`, zIndex: index + 1 } as CSSProperties;
  return <>
    <div ref={paper} className={`start-paper${hot ? " hot" : ""}`} style={style} aria-hidden="true" {...events}>
      {typeof cover === "object" ? <img src={cover.url} alt="" draggable={false} /> : <><i /><i /><i /><i /><i /><i />{cover === "locked" ? <span><Icon name="lock" size={20} /></span> : null}</>}
    </div>
    <button className={`start-label${hot ? " hot" : ""}`} style={{ left: x - pitch / 2 + 8, width: pitch - 16 }} title={file.path} onFocus={() => onHot(true)} onBlur={() => onHot(false)} {...events}>
      <b>{name}</b>
      <small><span>{opened(file.time)}</span><span aria-hidden="true">{cover === "locked" ? T.locked : T.open}</span></small>
    </button>
  </>;
}

type Props = { files: RecentFile[]; registerDrop: (drop: HomeDrop | null) => void; onOpen: (path: string) => void; onPick: () => void; onClear: () => void };

export function ReaderStart({ files, registerDrop, onOpen, onPick, onClear }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1060, height: 700 });
  const [hot, setHot] = useState("");
  const [drag, setDrag] = useState<{ x: number; fits: boolean } | null>(null);
  const [warning, setWarning] = useState("");
  const fits = useRef(true);

  useLayoutEffect(() => {
    const element = root.current!;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!warning) return;
    const timer = window.setTimeout(() => setWarning(""), 2400);
    return () => window.clearTimeout(timer);
  }, [warning]);

  // 窗口越高纸越大；放不下时少摆几张
  const scale = Math.min(1.45, Math.max(0.72, size.height / 720));
  const width = Math.min(size.width - 48, 1060 * scale);
  const count = Math.min(files.length, Math.max(1, Math.floor((width - 30) / (186 * scale))));
  const pitch = Math.min(206 * scale, (width - 30) / Math.max(count, 1));
  const at = (index: number) => width / 2 + (index - (count - 1) / 2) * pitch;
  const push = (index: number) => {
    if (!drag?.fits) return 0;
    const middle = at(index), edge = 112 * scale;
    const wanted = middle + Math.sign(middle - drag.x || 1) * 46 * Math.exp(-Math.abs(middle - drag.x) / 320);
    return Math.max(edge, Math.min(width - edge, wanted)) - middle;
  };

  /** 纸从盒子里飞到页面中间，阅读器在它下面打开。 */
  const open = useCallback((path: string, paper: HTMLElement | null) => {
    const page = root.current;
    if (paper && page && !reducedMotion()) {
      const from = paper.getBoundingClientRect(), stage = page.getBoundingClientRect();
      const copy = paper.cloneNode(true) as HTMLElement;
      copy.classList.remove("hot");
      copy.classList.add("flying");
      Object.assign(copy.style, { left: `${from.left + (from.width - paper.offsetWidth) / 2}px`, top: `${from.top + (from.height - paper.offsetHeight) / 2}px`, bottom: "auto" });
      (page.closest(".docbox-app") ?? document.body).append(copy);
      const grow = Math.min(720, stage.width * 0.6) / paper.offsetWidth;
      const x = stage.left + stage.width / 2 - from.left - from.width / 2;
      const y = stage.top + 60 + (paper.offsetHeight * grow) / 2 - from.top - from.height / 2;
      const done = () => copy.remove();
      copy.animate([
        { transform: `rotate(${getComputedStyle(paper).getPropertyValue("--tilt")})`, opacity: 1 },
        { transform: `translate(${x}px, ${y}px) scale(${grow})`, opacity: 1, offset: 0.72 },
        { transform: `translate(${x}px, ${y}px) scale(${grow})`, opacity: 0 },
      ], { duration: 460, easing: EASE, fill: "both" }).finished.then(done, done);
    }
    onOpen(path);
  }, [onOpen]);

  const handlers = useRef<HomeDrop | null>(null);
  handlers.current = {
    over: (paths, x) => {
      // 文件夹没有扩展名，先当作可以放
      if (paths.length) fits.current = paths.some((path) => isPdf(path) || !extension(path));
      const left = box.current?.getBoundingClientRect().left ?? 0;
      setHot("");
      setWarning("");
      setDrag({ x: x - left, fits: fits.current });
    },
    leave: () => { fits.current = true; setDrag(null); },
    drop: (paths) => {
      fits.current = true;
      setDrag(null);
      const pdf = paths.find(isPdf);
      if (pdf) onOpen(pdf);
      else setWarning(T.onlyPdf);
    },
  };
  useEffect(() => {
    registerDrop({ over: (...args) => handlers.current?.over(...args), leave: () => handlers.current?.leave(), drop: (...args) => handlers.current?.drop(...args) });
    return () => registerDrop(null);
  }, [registerDrop]);

  const refused = warning || (drag && !drag.fits ? T.onlyPdf : "");
  return (
    <div ref={root} className={`reader-start${drag?.fits ? " over" : ""}`}>
      {files.length ? <button className="text-link start-clear" onClick={onClear}>{T.clear}</button> : null}
      <section className="start-ask" style={{ paddingBottom: files.length ? (RISE[0] - 14) * scale : 40 }}>
        <h1 className={refused ? "warn" : ""} role="status">{refused || (drag ? T.letGo : T.ask)}</h1>
        <p>{T.or} <button className="text-link" onClick={onPick}>{T.pick}</button></p>
      </section>
      <div ref={box} className="start-box" style={{ width, height: 78 + 14 * scale }} role="group" aria-label={T.recent}>
        <div className="start-back" />
        <div className="start-front" />
        {files.length ? files.slice(0, count).map((file, index) => (
          <Slot key={file.path} file={file} index={index} x={at(index)} scale={scale} pitch={pitch} push={push(index)} hot={hot === file.path}
            onHot={(on) => setHot((current) => (on ? file.path : current === file.path ? "" : current))} onOpen={(paper) => open(file.path, paper)} />
        )) : <p className="start-none">{T.empty}</p>}
      </div>
    </div>
  );
}
