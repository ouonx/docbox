import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ToolId } from "../product";
import { Icon } from "../icons/Icon";
import { CHAPTERS, PRIVACY_POINTS, SHORTCUTS } from "./chapters";
import { PrivacyDiagram } from "./diagrams";
import { GUIDE_FAQ_GROUPS } from "./faq";
import "./guide.css";

/** 目录里除了图文章节，还有快捷键、常见问题、隐私三章；转换章节后面插入引擎检测。 */
const TOC: { id: string; short: string; icon: string }[] = [
  ...CHAPTERS.map(({ id, short, icon }) => ({ id, short, icon })),
  { id: "keys", short: "快捷键", icon: "edit_note" },
  { id: "faq", short: "常见问题", icon: "info" },
  { id: "privacy", short: "隐私与本地处理", icon: "lock" },
];

export function GuidePage({ onPickTool, engineSection }: { onPickTool: (id: ToolId) => void; engineSection: ReactNode }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(TOC[0].id);

  // 滚动时高亮当前章：滚动容器是外层 .page-content
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const scroller: HTMLElement | null = root.closest(".page-content");
    const target: HTMLElement | Window = scroller ?? window;
    let frame = 0;
    const update = () => {
      frame = 0;
      const top = (scroller ? scroller.getBoundingClientRect().top : 0) + 90;
      let current = TOC[0].id;
      for (const item of TOC) {
        const el = root.querySelector<HTMLElement>(`[data-chapter="${item.id}"]`);
        if (el && el.getBoundingClientRect().top <= top) current = item.id;
      }
      // 滚到底时最后一章直接算当前章
      if (scroller && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4) current = TOC[TOC.length - 1].id;
      setActive(current);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    target.addEventListener("scroll", onScroll, { passive: true });
    update();
    return () => { target.removeEventListener("scroll", onScroll); if (frame) cancelAnimationFrame(frame); };
  }, []);

  // 窄窗口下目录是横向滚动条：让当前章按钮始终可见（只改横向滚动，不动页面）
  useEffect(() => {
    const list = rootRef.current?.querySelector<HTMLElement>(".gd-toc ol");
    const button = list?.querySelector<HTMLElement>("button.on");
    if (!list || !button || list.scrollWidth <= list.clientWidth) return;
    list.scrollTo({ left: button.offsetLeft - (list.clientWidth - button.offsetWidth) / 2, behavior: "smooth" });
  }, [active]);

  function jump(id: string) {
    setActive(id);
    rootRef.current?.querySelector(`[data-chapter="${id}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="gd-page" ref={rootRef}>
      <nav className="gd-toc" aria-label="教程目录">
        <p className="eyebrow gd-toc-title">使用教程</p>
        <ol>
          {TOC.map((item, index) => (
            <li key={item.id}>
              <button className={active === item.id ? "on" : ""} aria-current={active === item.id ? "true" : undefined} onClick={() => jump(item.id)}><i>{index + 1}</i><span>{item.short}</span></button>
            </li>
          ))}
        </ol>
      </nav>

      <div className="gd-body">
        <header className="gd-intro">
          <p className="eyebrow">使用教程</p>
          <h1>DocBox 怎么用</h1>
          <p>阅读、整理、编辑、标注、转换，全部在这台电脑上完成。每一章都有一张示意图和一个“去试试”按钮。</p>
        </header>

        {CHAPTERS.map((chapter, index) => (
          <section className="gd-chapter" key={chapter.id} id={`gd-${chapter.id}`} data-chapter={chapter.id} aria-labelledby={`gd-h-${chapter.id}`}>
            <header>
              <span className="gd-num">{index + 1}</span>
              <h2 id={`gd-h-${chapter.id}`}>{chapter.title}</h2>
            </header>
            <p className="gd-lead">{chapter.lead}</p>
            <div className="gd-cols">
              <div className="gd-text">
                {chapter.steps ? <ol className="gd-steps">{chapter.steps.map((step, i) => <li key={i}><i>{i + 1}</i><p>{step}</p></li>)}</ol> : null}
                {chapter.go ? (
                  <div className="gd-go">
                    {chapter.go.map((item, i) => (
                      <button key={item.label} className={i === 0 ? "button primary" : "button ghost"} onClick={() => onPickTool(item.tool)}>
                        <Icon name="play_arrow" size={16} />{item.label}
                      </button>
                    ))}
                  </div>
                ) : null}
                {chapter.note ? <p className="gd-note"><Icon name="info" size={14} /><span>{chapter.note}</span></p> : null}
              </div>
              {chapter.diagram ? <figure className="gd-figure">{chapter.diagram}</figure> : null}
            </div>
            {chapter.id === "topdf" ? <div className="gd-engine">{engineSection}</div> : null}
          </section>
        ))}

        <section className="gd-chapter" id="gd-keys" data-chapter="keys" aria-labelledby="gd-h-keys">
          <header><span className="gd-num">{CHAPTERS.length + 1}</span><h2 id="gd-h-keys">快捷键</h2></header>
          <p className="gd-lead">常用操作都有快捷键，下面的按键在显示 PDF 的界面里通用。</p>
          <div className="gd-keys">
            {SHORTCUTS.map((group) => (
              <article key={group.title}>
                <h3>{group.title}</h3>
                <dl>
                  {group.rows.map((row) => (
                    <div key={row.keys.join("+")}>
                      <dt>{row.keys.map((key) => <kbd key={key}>{key}</kbd>)}</dt>
                      <dd>{row.text}</dd>
                    </div>
                  ))}
                </dl>
              </article>
            ))}
          </div>
        </section>

        <FaqSection />

        <section className="gd-chapter" id="gd-privacy" data-chapter="privacy" aria-labelledby="gd-h-privacy">
          <header><span className="gd-num">{CHAPTERS.length + 3}</span><h2 id="gd-h-privacy">隐私与本地处理</h2></header>
          <p className="gd-lead">DocBox 不需要账号，也不会把你的文件发到任何地方。</p>
          <div className="gd-cols">
            <ul className="gd-points">
              {PRIVACY_POINTS.map((point) => <li key={point.title}><Icon name="check" size={16} /><p><b>{point.title}</b>{point.text}</p></li>)}
            </ul>
            <figure className="gd-figure"><PrivacyDiagram /></figure>
          </div>
        </section>
      </div>
    </div>
  );
}

function FaqSection() {
  const [query, setQuery] = useState("");
  const keyword = query.trim().toLowerCase();
  const groups = useMemo(() => GUIDE_FAQ_GROUPS
    .map((group) => ({ ...group, items: group.items.filter((item) => !keyword || `${item.q} ${item.a}`.toLowerCase().includes(keyword)) }))
    .filter((group) => group.items.length > 0), [keyword]);
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  return (
    <section className="gd-chapter" id="gd-faq" data-chapter="faq" aria-labelledby="gd-h-faq">
      <header><span className="gd-num">{CHAPTERS.length + 2}</span><h2 id="gd-h-faq">常见问题</h2></header>
      <p className="gd-lead">按类别整理，也可以直接搜索关键词。</p>
      <label className="gd-search">
        <Icon name="search" size={16} />
        <input type="search" value={query} placeholder="搜索问题，例如：保存、遮盖、检测" aria-label="搜索常见问题" onChange={(event) => setQuery(event.target.value)} />
        {query ? <button className="icon-button" aria-label="清除搜索" onClick={() => setQuery("")}><Icon name="close" size={16} /></button> : null}
      </label>
      {keyword ? <p className="gd-search-count">找到 {total} 个问题</p> : null}
      {groups.length === 0 ? <p className="gd-empty">没有找到相关问题，换个关键词试试。</p> : null}
      {groups.map((group) => (
        <div className="gd-faq-group" key={group.id}>
          <h3>{group.title}</h3>
          <div className="gd-faq">
            {group.items.map((item) => <details key={`${keyword ? "s" : "n"}-${item.q}`} open={keyword ? true : undefined}><summary>{item.q}</summary><p>{item.a}</p></details>)}
          </div>
        </div>
      ))}
    </section>
  );
}
