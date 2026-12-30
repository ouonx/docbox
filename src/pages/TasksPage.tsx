// 全部任务：所有工具的文件都在这一张表里。
import { useState } from "react";
import { JobFile, JobStatus } from "../components/JobStatus";
import { Icon } from "../icons/Icon";
import { TOOLS } from "../product";
import { JOB_TEXT as J, TOOL_TEXT } from "../text/tools";
import { TASK_TEXT as T } from "../text/pages";
import type { Job } from "../tools/jobs";

type Filter = "all" | "run" | "wait" | "done" | "fail";
const TEST: Record<Filter, (job: Job) => boolean> = {
  all: () => true,
  run: (job) => job.status === "running",
  wait: (job) => job.status === "waiting" || job.status === "paused",
  done: (job) => job.status === "completed",
  fail: (job) => ["failed", "cancelled", "skipped"].includes(job.status),
};

type Props = {
  jobs: Job[];
  onCreate: () => void;
  onRetry: (jobs: Job[]) => void;
  onClearDone: () => void;
  /** 到这个文件所在的工具页 */
  onGo: (job: Job) => void;
  onPreview: (job: Job) => void;
  onOpen: (path: string) => void;
  onCancel: () => void;
  onRemove: (id: number) => void;
};

export function TasksPage({ jobs, ...on }: Props) {
  const [chosen, setFilter] = useState<Filter>("all");
  const count = (key: Filter) => jobs.filter(TEST[key]).length;
  const filter = count(chosen) ? chosen : "all";
  const retryable = jobs.filter((job) => job.status === "failed" || job.status === "cancelled");
  const look = jobs.filter((job) => job.status === "failed").length;
  const state = count("run") ? T.running(count("run"), count("wait")) : look ? T.look(look) : count("wait") ? T.waiting(count("wait")) : jobs.length ? T.allDone : "";
  const name: Record<Filter, string> = { all: T.all, run: T.run, wait: T.wait, done: T.done, fail: jobs.some((job) => job.status === "skipped") ? T.failOrSkip : T.fail };
  return (
    <div className="list-page">
      <header className="page-head">
        <h1>{T.title}</h1><p role="status">{state}</p>
        <button className="button" disabled={retryable.length === 0} onClick={() => on.onRetry(retryable)}>{T.retry}</button>
        <button className="button" disabled={count("done") === 0} onClick={on.onClearDone}>{T.clear}</button>
        <button className="button primary" onClick={on.onCreate}><Icon name="add" size={16} />{T.create}</button>
      </header>
      {jobs.length === 0 ? <p className="list-none">{T.empty}</p> : <>
        <div className="chips">
          {(Object.keys(TEST) as Filter[]).filter((key) => key === "all" || count(key)).map((key) => <button key={key} aria-pressed={filter === key} className={`chip${filter === key ? " active" : ""}${key === "fail" ? " bad" : ""}`} onClick={() => setFilter(key)}>{name[key]} {count(key)}</button>)}
        </div>
        <div className="list-rows framed task-rows" role="table" aria-label={T.title}>
          <div className="list-row head" role="row"><span>{TOOL_TEXT.colFile}</span><span>{TOOL_TEXT.colTool}</span><span>{TOOL_TEXT.colStatus}</span><span>{TOOL_TEXT.colAction}</span></div>
          {jobs.filter(TEST[filter]).map((job) => {
            const idle = TEST.wait(job);
            return (
              <div key={job.id} role="row" className="list-row">
                <JobFile job={job} onOpen={() => job.status === "completed" ? on.onPreview(job) : on.onGo(job)} />
                <span className="row-note">{TOOLS.find((tool) => tool.id === job.toolId)?.title ?? job.kind}</span>
                <JobStatus job={job} needsPassword={Boolean(idle && job.locked && !job.password && job.toolId !== "decrypt-pdf")} />
                <span className="row-actions">
                  {job.status === "running" ? <button className="row-link quiet" onClick={on.onCancel}>{J.cancel}</button> : null}
                  {idle ? <button className="row-link" onClick={() => on.onGo(job)}>{J.go}</button> : null}
                  {job.status === "completed" && job.output ? <><button className="row-link" onClick={() => on.onPreview(job)}>{J.preview}</button><button className="row-link" onClick={() => on.onOpen(job.output!)}>{J.open}</button></> : null}
                  {job.status === "failed" || job.status === "cancelled" ? <button className="row-link" onClick={() => on.onRetry([job])}>{J.retry}</button> : null}
                  {job.status !== "running" && job.status !== "completed" ? <button className="row-link quiet" onClick={() => on.onRemove(job.id)}>{J.remove}</button> : null}
                </span>
              </div>
            );
          })}
        </div>
      </>}
    </div>
  );
}
