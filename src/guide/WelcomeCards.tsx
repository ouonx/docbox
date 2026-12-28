import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "../icons/Icon";
import { EditDiagram, PrivacyDiagram, StartDiagram } from "./diagrams";
import "./guide.css";

const CARDS: { eyebrow: string; title: string; text: string; points: string[]; visual: ReactNode }[] = [
  {
    eyebrow: "文档",
    title: "打开 PDF，就能阅读、整理、编辑、标注",
    text: "打开任意 PDF 进入文档界面，顶部四个模式随时切换。",
    points: ["阅读：连续滚动、搜索、书签目录", "页面：拖动排序、旋转、删除、合并", "编辑：改文字、加图片，另存为新文件", "标注：高亮、批注、签名"],
    visual: <EditDiagram />,
  },
  {
    eyebrow: "批量处理",
    title: "用首页工具批量转换处理",
    text: "选工具、加文件、选保存位置，一次处理列表里所有文件。",
    points: ["Word、Excel、PPT、图片转 PDF", "PDF 转 Word、Excel、PPT、图片、文本", "OCR 文字识别，扫描件变可搜索", "合并、拆分、压缩、水印、加密"],
    visual: <StartDiagram />,
  },
  {
    eyebrow: "隐私",
    title: "全部在本机完成，不上传",
    text: "不需要账号，文件不会离开这台电脑。",
    points: ["转换、编辑、OCR 都在本地运行", "编辑后另存为新文件，原文件不变", "历史记录保存在本机，可随时清空"],
    visual: <PrivacyDiagram />,
  },
];

export function WelcomeCards({ mark, onClose, onNeverShow, onGuide }: { mark: ReactNode; onClose: () => void; onNeverShow: () => void; onGuide: () => void }) {
  const [index, setIndex] = useState(0);
  const last = CARDS.length - 1;
  const go = (next: number) => setIndex(Math.max(0, Math.min(last, next)));
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "ArrowLeft") go(index - 1);
    else if (event.key === "ArrowRight") go(index + 1);
  }
  return (
    <div className="modal-layer" role="dialog" aria-modal="true" aria-labelledby="welcome-title" onKeyDown={onKeyDown}>
      <section className="gd-welcome">
        <header className="gd-w-head">
          {mark}
          <button className="icon-button" onClick={onClose} aria-label="关闭新手引导">×</button>
        </header>
        <p className="eyebrow">欢迎使用 · {index + 1} / {CARDS.length}</p>
        <div className="gd-w-track" aria-live="polite">
          {CARDS.map((card, i) => (
            <article key={card.title} className={i === index ? "gd-w-card on" : "gd-w-card"} aria-hidden={i === index ? undefined : true}>
              <div className="gd-w-visual">{card.visual}</div>
              <div className="gd-w-copy">
                <h1 id={i === index ? "welcome-title" : undefined}>{card.title}</h1>
                <p>{card.text}</p>
                <ul>{card.points.map((point) => <li key={point}><Icon name="check" size={14} />{point}</li>)}</ul>
              </div>
            </article>
          ))}
        </div>
        <div className="gd-w-nav">
          <button className="icon-button gd-w-prev" disabled={index === 0} onClick={() => go(index - 1)} aria-label="上一张"><Icon name="arrow_back" /></button>
          <div className="gd-dots" role="tablist" aria-label="欢迎页">
            {CARDS.map((card, i) => <button key={card.title} role="tab" aria-selected={i === index} aria-label={`第 ${i + 1} 张`} className={i === index ? "on" : ""} onClick={() => go(i)} />)}
          </div>
          <button className="icon-button gd-w-next" disabled={index === last} onClick={() => go(index + 1)} aria-label="下一张"><Icon name="arrow_back" /></button>
        </div>
        <div className="gd-w-actions">
          <button className="button text-button" onClick={onNeverShow}>不再自动显示</button>
          <span />
          <button className="button ghost" onClick={onGuide}>完整教程</button>
          <button className="button primary" onClick={onClose} autoFocus>开始使用</button>
        </div>
      </section>
    </div>
  );
}
