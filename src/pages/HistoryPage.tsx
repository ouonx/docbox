// 转换历史：左边是记录，右边是选中那条的详情。
import { useState } from "react";
import { fileIcon } from "../components/JobStatus";
import { QualityNotices } from "../components/QualityNotice";
import { Icon } from "../icons/Icon";
import { HISTORY_TEXT as T } from "../text/pages";
import { fileName } from "../tools/formats";
import type { HistoryEntry } from "../tools/jobs";

const isToday = (time: string) => new Date(time).toDateString() === new Date().toDateString();
const FILTERS: { id: string; label: string; test: (entry: HistoryEntry) => boolean }[] = [
  { id: "all", label: T.all, test: () => true },
  { id: "notice", label: T.notice, test: (entry) => Boolean(entry.notices?.length) },
  { id: "failed", label: T.failed, test: (entry) => Boolean(entry.error || entry.skipped) },
  { id: "today", label: T.today, test: (entry) => isToday(entry.time) },
];
const duration = (ms: number) => ms < 60_000 ? T.seconds((ms / 1000).toFixed(1)) : T.minutes(Math.floor(ms / 60_000), Math.round((ms % 60_000) / 1000));
function when(time: string) {
  const date = new Date(time);
  return isToday(time) ? date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : T.date(date.getMonth() + 1, date.getDate());
}
const result = (entry: HistoryEntry) => entry.skipped ? { text: T.skipped, tone: "" } : entry.error ? { text: T.fail, tone: "bad" } : { text: T.done, tone: "ok" };

type Props = {
  entries: HistoryEntry[];
  keeping: boolean;
  onClear: () => void;
  onOpen: (path: string) => void;
  onReveal: (path: string) => void;
  onSettings: () => void;
};

export function HistoryPage({ entries, keeping, onClear, onOpen, onReveal, onSettings }: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [id, setId] = useState<number | null>(null);
  const test = FILTERS.find((item) => item.id === filter)!.test;
  const wanted = query.trim().toLowerCase();
  const shown = entries.filter((entry) => test(entry) && (!wanted || fileName(entry.source).toLowerCase().includes(wanted)));
  const picked = shown.find((entry) => entry.id === id) ?? shown[0];
  return (
    <div className="list-page">
      <header className="page-head">
        <h1>{T.title}</h1><p>{keeping ? T.note : <>{T.off} <button className="text-link" onClick={onSettings}>{T.toSettings}</button></>}</p>
        <label className="list-search"><Icon name="search" size={16} /><input value={query} onChange={(event) => setQuery(event.currentTarget.value)} placeholder={T.search} aria-label={T.search} /></label>
        <button className="button" disabled={entries.length === 0} onClick={onClear}>{T.clear}</button>
      </header>
      {entries.length === 0 ? <p className="list-none">{T.empty}</p> : <>
        <div className="chips">{FILTERS.map((item) => <button key={item.id} aria-pressed={filter === item.id} className={filter === item.id ? "chip active" : "chip"} onClick={() => setFilter(item.id)}>{item.label} {entries.filter(item.test).length}</button>)}</div>
        {!picked ? <p className="list-none">{T.none}</p> : <div className="history-grid">
          <div className="list-rows framed history-rows">
            <div className="list-row head"><span>{T.time}</span><span>{T.file}</span><span>{T.tool}</span><span>{T.result}</span><span>{T.quality}</span></div>
            {shown.map((entry) => (
              <button key={entry.id} aria-pressed={entry === picked} className={entry === picked ? "list-row selected" : "list-row"} onClick={() => setId(entry.id)}>
                <span className="row-note">{when(entry.time)}</span>
                <span className="job-file"><Icon name={fileIcon(entry.source)} size={16} /><b title={entry.source}>{fileName(entry.source)}</b></span>
                <span className="row-note">{entry.tool ?? "—"}</span>
                <span className={`job-status ${result(entry).tone}`}>{result(entry).text}</span>
                <span className="row-note warn">{entry.notices?.length ? `${entry.notices[0].label}${entry.notices.length > 1 ? ` +${entry.notices.length - 1}` : ""}` : ""}</span>
              </button>
            ))}
          </div>
          <aside className="history-detail">
            <h2>{fileName(picked.output ?? picked.source)}</h2>
            <dl>
              <dt>{T.source}</dt><dd>{picked.source}</dd>
              {picked.output ? <><dt>{T.output}</dt><dd>{picked.output}</dd></> : null}
              {picked.tool ? <><dt>{T.tool}</dt><dd>{picked.tool}</dd></> : null}
              {picked.engine ? <><dt>{T.engine}</dt><dd>{picked.engine}</dd></> : null}
              <dt>{T.time}</dt><dd>{new Date(picked.time).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}</dd>
              {picked.pages ? <><dt>{T.pages}</dt><dd>{picked.pages}</dd></> : null}
              {typeof picked.duration === "number" ? <><dt>{T.duration}</dt><dd>{duration(picked.duration)}</dd></> : null}
              <dt>{T.result}</dt><dd className={result(picked).tone === "bad" ? "error-text" : ""}>{picked.error ?? result(picked).text}</dd>
            </dl>
            <QualityNotices notices={picked.notices} />
            {picked.output ? <div className="history-actions"><button className="button primary" onClick={() => onOpen(picked.output!)}>{T.open}</button><button className="button" onClick={() => onReveal(picked.output!)}><Icon name="folder_open" size={16} />{T.reveal}</button></div> : null}
          </aside>
        </div>}
      </>}
    </div>
  );
}
