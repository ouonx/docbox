// v0.7.1 第 13 项：阅读模式右栏的搜索结果列表（页码 + 前后文，命中词高亮；点击跳转）。
import { Fragment, useEffect, useRef, useState } from "react";
import type { SearchResults } from "./useSearchResults";
import "../../styles/doc-panel.css";

const PAGE_SIZE = 200;

/** current：搜索框里的“第几个”（从 1 开始），与列表顺序一致。 */
export function SearchResultList({ results, current, query }: { results: SearchResults; current: number; query: string }) {
  const { hits, scanned, pages, done, select } = results;
  const [limit, setLimit] = useState(PAGE_SIZE);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setLimit(PAGE_SIZE); }, [query]);
  // 用“上一个/下一个”或点击切换时，让当前条目留在可见范围内
  useEffect(() => {
    if (current > limit) setLimit(Math.ceil(current / PAGE_SIZE) * PAGE_SIZE);
    listRef.current?.querySelector(".search-hit.active")?.scrollIntoView({ block: "nearest" });
  }, [current, limit]);

  if (!query.trim()) return null;
  const shown = hits.slice(0, limit);
  return (
    <div className="search-results" ref={listRef}>
      <div className="search-results-head">
        <span>{done ? (hits.length ? `共 ${hits.length} 处，分布在 ${new Set(hits.map((hit) => hit.page)).size} 页` : "没有找到") : `已搜索 ${scanned} / ${pages} 页 · 找到 ${hits.length} 处`}</span>
      </div>
      {!done ? <i className="search-scan"><em style={{ width: `${Math.round((scanned / Math.max(1, pages)) * 100)}%` }} /></i> : null}
      {shown.map((hit, index) => (
        <Fragment key={hit.key}>
          {index === 0 || shown[index - 1].page !== hit.page ? <div className="search-page">第 {hit.page} 页</div> : null}
          <button className={index + 1 === current ? "search-hit active" : "search-hit"} onClick={() => select(hit)} title={`跳到第 ${hit.page} 页的这一处`}>
            {hit.before}<mark>{hit.text}</mark>{hit.after}
          </button>
        </Fragment>
      ))}
      {hits.length > limit ? <button className="button ghost small search-more" onClick={() => setLimit(limit + PAGE_SIZE)}>再显示 {Math.min(PAGE_SIZE, hits.length - limit)} 条（还有 {hits.length - limit} 条）</button> : null}
      {done && hits.length === 0 ? <p className="search-empty">换个关键词试试；扫描件需要先做“OCR 可搜索 PDF”才能搜索文字。</p> : null}
    </div>
  );
}
