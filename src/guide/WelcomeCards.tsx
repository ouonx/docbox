import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "../icons/Icon";
import { EditDiagram, PrivacyDiagram, StartDiagram } from "./diagrams";
import "./guide.css";
import { Layer } from "../components/Layer";
const CARDS: { title: string; text: string; points: string[]; visual: ReactNode }[] = [
  {
    title: "把文件拖进盒子，再选要做什么",
    text: "能用的工具会亮起来，点一个就开始。",
    points: ["Word、Excel、PPT、图片转成 PDF", "PDF 转成 Word、Excel、PPT、图片", "扫描件识别成能复制的文字", "合并、拆分、压缩、水印、加密"],
    visual: <StartDiagram />,
  },
  {
    title: "打开 PDF，可以看，也可以改",
    text: "上面四个按钮随时切换。",
    points: ["阅读：翻页、搜索、打印", "页面：拖动换顺序，旋转，删除", "编辑：改字、加图片、批注、签名", "转换：直接转成别的格式"],
    visual: <EditDiagram />,
  },
  {
    title: "文件不离开这台电脑",
    text: "不用账号，也不上传。",
    points: ["转换、编辑、识别都在本机完成", "改完另存为新文件，原文件不变", "转换历史只在本机，可以随时清空"],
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
    <Layer className="modal-layer" role="dialog" aria-modal="true" aria-labelledby="welcome-title" onKeyDown={onKeyDown}>
      <section className="gd-welcome">
        <header className="gd-w-head">
          {mark}
          <button className="icon-button" onClick={onClose} aria-label="关闭新手引导"><Icon name="close" /></button>
        </header>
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
    </Layer>
  );
}
