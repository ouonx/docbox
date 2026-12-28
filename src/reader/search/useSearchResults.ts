// v0.7.1 第 13 项：逐条列出搜索结果。
// 不另做一遍全文提取：直接读 PDF.js PDFFindController 已提取的逐页文字（它在后台按页依次提取，不阻塞界面），
// 用它自己的 match() 算出每页命中，所以条数、顺序与搜索框里的“x / 总数”和页面高亮完全一致。
// 跳转到某一条：把查找控制器的偏移设到该条前面，再发一次 “again”，由 PDF.js 负责选中、滚动和高亮。
import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { EventBus, PDFFindController } from "pdfjs-dist/web/pdf_viewer.mjs";

export type SearchHit = { key: string; page: number; matchIdx: number; before: string; text: string; after: string };

/** PDFFindController 的内部字段（pdfjs-dist 6.x；均为下划线属性，非 # 私有）。 */
type FindInternals = {
  _pageContents: (string | undefined)[];
  _pageMatches: number[][];
  _rawQuery?: string;
  _normalizedQuery?: string;
  _selected: { pageIdx: number; matchIdx: number };
  _offset: { pageIdx: number | null; matchIdx: number | null; wrapped: boolean };
  _resumePageIdx: number | null;
  match(query: string, pageContent: string, pageIndex: number): { index: number; length: number }[] | undefined;
};

const CONTEXT = 28;
const TICK_MS = 200;
/** 每个时间片最多处理的页数，避免几千页的文件一次算完卡住界面。 */
const PAGES_PER_TICK = 80;
const clean = (text: string) => text.replace(/\s+/g, " ");

export type SearchResults = {
  hits: SearchHit[];
  /** 已提取文字的页数 / 总页数 */
  scanned: number;
  pages: number;
  done: boolean;
  select: (hit: SearchHit) => void;
};

export function useSearchResults({ find, bus, doc, query, enabled }: { find: PDFFindController | null; bus: EventBus | null; doc: PDFDocumentProxy | null; query: string; enabled: boolean }): SearchResults {
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [scanned, setScanned] = useState(0);
  const [done, setDone] = useState(false);
  const cache = useRef<{ key: string; next: number; hits: SearchHit[] }>({ key: "", next: 0, hits: [] });
  const pages = doc?.numPages ?? 0;

  useEffect(() => {
    const trimmed = query.trim();
    setHits([]); setScanned(0); setDone(false);
    cache.current = { key: "", next: 0, hits: [] };
    if (!enabled || !find || !doc || !trimmed) return;
    const internals = find as unknown as FindInternals;
    const key = `${doc.fingerprints?.[0] ?? ""}|${query}`;
    cache.current = { key, next: 0, hits: [] };
    let stopped = false;
    let timer = 0;
    const step = () => {
      if (stopped) return;
      const state = cache.current;
      // 等查找控制器接收到本次搜索词（搜索框有 250 ms 防抖）
      const normalized = internals._rawQuery === query ? internals._normalizedQuery : undefined;
      if (normalized) {
        let budget = PAGES_PER_TICK;
        // 按页顺序收集：前一页的文字没提取完就等下一个时间片，保证列表顺序与“上一个/下一个”一致
        while (state.next < pages && budget > 0) {
          const content = internals._pageContents[state.next];
          if (content === undefined) break;
          const found = content ? internals.match(normalized, content, state.next) ?? [] : [];
          found.forEach((item, matchIdx) => {
            if (!item.length) return;
            const start = Math.max(0, item.index - CONTEXT);
            const end = Math.min(content.length, item.index + item.length + CONTEXT);
            state.hits.push({
              key: `${state.next}:${matchIdx}`,
              page: state.next + 1,
              matchIdx,
              before: (start > 0 ? "…" : "") + clean(content.slice(start, item.index)).trimStart(),
              text: clean(content.slice(item.index, item.index + item.length)),
              after: clean(content.slice(item.index + item.length, end)).trimEnd() + (end < content.length ? "…" : ""),
            });
          });
          state.next += 1;
          budget -= 1;
        }
        setHits(state.hits.slice());
        setScanned(state.next);
        if (state.next >= pages) { setDone(true); return; }
      }
      timer = window.setTimeout(step, TICK_MS);
    };
    timer = window.setTimeout(step, TICK_MS);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [enabled, find, doc, query, pages]);

  const select = useCallback((hit: SearchHit) => {
    if (!find || !bus) return;
    const internals = find as unknown as FindInternals;
    const pageIdx = hit.page - 1;
    if (!internals._pageMatches[pageIdx]) return;
    const previous = internals._selected.pageIdx;
    // _selected 设为 -1：避免 PDF.js 因“选中页不可见”把这次查找当成新搜索、从当前页重新开始
    internals._selected = { pageIdx: -1, matchIdx: -1 };
    internals._offset = { pageIdx, matchIdx: hit.matchIdx === 0 ? null : hit.matchIdx - 1, wrapped: false };
    internals._resumePageIdx = null;
    bus.dispatch("find", { source: null, type: "again", query, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: false, matchDiacritics: false });
    // 原选中页的“当前命中”样式需要刷新
    if (previous >= 0 && previous !== pageIdx) window.setTimeout(() => bus.dispatch("updatetextlayermatches", { source: find, pageIndex: previous }), 0);
  }, [find, bus, query]);

  return { hits, scanned, pages, done, select };
}
