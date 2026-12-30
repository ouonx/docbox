// 工具页的拖放区。空着时占满左边，一张纸反复演示这个工具会做什么；有文件后缩成列表下面的一条。
// 文件拖到上面时盒子打开，放下时纸落进去、盖子合上。
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { LidBox, type LidBoxHandle } from "../box/LidBox";
import { Icon } from "../icons/Icon";
import { DemoPaper } from "../paper/DemoPaper";
import { reducedMotion } from "../paper/motion";
import type { ToolDefinition, ToolId } from "../product";
import { TOOL_TEXT as T } from "../text/tools";

export type ToolDropHandle = {
  over: (state: "" | "yes" | "no") => void;
  /** 放进来了：演完落纸才结束 */
  land: () => Promise<void>;
  refuse: (message: string) => void;
};

const SAMPLE: Partial<Record<ToolId, string>> = {
  "mixed-pdf": "报价单.docx", "batch-pdf": "报价单.docx", "word-pdf": "报价单.docx", "ppt-pdf": "产品介绍.pptx", "sheet-pdf": "销售明细.xlsx",
  "text-pdf": "会议记录.md", "html-pdf": "活动页面.html", "images-pdf": "扫描件.jpg", "scan-pdf": "扫描件.jpg",
};
const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

/** 演两遍后停在结果上，鼠标指到纸上再演一遍。 */
function Demo({ tool }: { tool: ToolDefinition }) {
  // 解密要先锁着，再打开
  const rest: ToolId | null = tool.id === "decrypt-pdf" ? "encrypt-pdf" : null;
  const [act, setAct] = useState<ToolId | null>(rest);
  const turn = useRef(0);
  async function play(times: number) {
    const mine = ++turn.current;
    if (reducedMotion()) { setAct(tool.id); return; }
    for (let i = 0; i < times; i++) {
      setAct(rest);
      await wait(i ? 700 : 450);
      if (mine !== turn.current) return;
      setAct(tool.id);
      await wait(1500);
      if (mine !== turn.current) return;
    }
  }
  useEffect(() => { void play(2); return () => { turn.current++; }; }, []);
  const name = SAMPLE[tool.id] ?? (tool.group === "ocr" ? "扫描件.jpg" : "合同.pdf");
  return <div className="tool-demo-paper" onPointerEnter={() => void play(1)}><DemoPaper path={name} tool={act} sample /></div>;
}

export const ToolDrop = forwardRef<ToolDropHandle, { tool: ToolDefinition; big: boolean; first?: boolean; onPick: () => void }>(function ToolDrop({ tool, big, first = big, onPick }, ref) {
  const [state, setState] = useState<"" | "yes" | "no" | "landing">("");
  const [message, setMessage] = useState("");
  const box = useRef<LidBoxHandle>(null);
  const zone = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const accepts = tool.accepts.replace(/ · /g, "、");

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 3200);
    return () => window.clearTimeout(timer);
  }, [message]);

  useImperativeHandle(ref, () => ({
    over(next) {
      if (busy.current) return;
      setState((current) => {
        if (current === next) return current;
        if ((current === "yes") !== (next === "yes")) void box.current?.lid(next === "yes" ? 1 : 0, next === "yes" ? 260 : 160);
        return next;
      });
    },
    async land() {
      busy.current = true;
      setState("landing");
      await box.current?.lid(1, 60);
      await box.current?.fall();
      if (!reducedMotion()) zone.current?.querySelector(".lid-box")?.animate([{ transform: "none" }, { transform: "scale(1.05, .94)" }, { transform: "none" }], { duration: 200 });
      await box.current?.lid(0, 200);
      busy.current = false;
      setState("");
    },
    refuse(text) {
      busy.current = false;
      setState("");
      void box.current?.lid(0, 160);
      setMessage(text);
    },
  }), []);

  const boxy = state === "yes" || state === "landing";
  return (
    <div ref={zone} className={`tool-drop ${big ? "big" : "small"}${boxy ? " boxy" : ""}${state === "no" ? " no" : ""}`}>
      <div className="tool-demo">
        {big ? <Demo tool={tool} /> : <Icon name="upload_file" size={22} className="drop-mark" />}
        <LidBox ref={box} />
      </div>
      <div className="drop-words" role="status">
        <b key={message || state}>{message || (state === "no" ? T.rejected("") : boxy ? T.letGo : first ? T.dropHere : T.dropMore)}</b>
        {big || message || state === "no" ? <small>{T.accepts(accepts)}</small> : null}
      </div>
      <div className="drop-pick">{T.or} <button className="text-link" onClick={onPick}>{T.pick}</button></div>
    </div>
  );
});
