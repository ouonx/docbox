// 分类页：打开的文件夹。四个标签都露着，点一下就换。
import { useLayoutEffect, useRef } from "react";
import { GROUP_COPY, TOOLS, type ToolId } from "../product";
import { ToolArt } from "../icons/ToolArt";
import { EASE, reducedMotion, takeFolder } from "../paper/motion";
import { GROUP_NOTE, HOME_TEXT, SHORT_NOTE } from "../text/home";
import type { HomeGroup } from "./HomePage";

const GROUPS = Object.keys(GROUP_COPY) as HomeGroup[];

export function ToolFolder({ group, onGroup, onSelect }: { group: HomeGroup; onGroup: (group: HomeGroup) => void; onSelect: (id: ToolId) => void }) {
  const body = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const box = body.current;
    if (!box) return;
    const from = takeFolder();
    if (reducedMotion()) { box.animate([{ opacity: 0 }, { opacity: 1 }], 150); return; }
    const inner = box.firstElementChild!;
    if (!from) { inner.animate([{ opacity: 0, translate: "0 6px" }, { opacity: 1, translate: "0 0" }], { duration: 150, easing: "ease-out" }); return; }
    // 从首页点开：那个文件夹从原来的位置撑开
    const to = box.getBoundingClientRect();
    const inset = [from.top - to.top, to.right - from.right, to.bottom - from.bottom, from.left - to.left].map((value) => `${Math.max(0, Math.round(value))}px`).join(" ");
    box.animate([{ clipPath: `inset(${inset} round 10px)` }, { clipPath: "inset(0 round 0)" }], { duration: 320, easing: EASE });
    tabs.current?.animate([{ opacity: 0, translate: "0 12px" }, { opacity: 1, translate: "0 0" }], { duration: 200, delay: 120, easing: "ease-out", fill: "backwards" });
    inner.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: 110, easing: "ease-out", fill: "backwards" });
  }, [group]);

  return (
    <div className={`open-folder tint-${group}`}>
      <nav className="open-folder-tabs" ref={tabs} aria-label={HOME_TEXT.tools}>
        {GROUPS.map((id) => <button key={id} className={`tint-${id}${id === group ? " active" : ""}`} aria-current={id === group ? "page" : undefined} onClick={() => onGroup(id)}>{GROUP_COPY[id].title}</button>)}
      </nav>
      <div className="open-folder-body" ref={body}>
        <div>
          <h1 className="sr-only">{GROUP_COPY[group].title}</h1>
          <p>{GROUP_NOTE[group]}</p>
          <div className="open-folder-tools">
            {TOOLS.filter((tool) => tool.group === group).map((tool) => <button key={tool.id} className="folder-tool" onClick={() => onSelect(tool.id)}><ToolArt id={tool.id} size={68} /><b>{tool.title}</b><small>{SHORT_NOTE[tool.id]}</small></button>)}
          </div>
        </div>
      </div>
    </div>
  );
}
