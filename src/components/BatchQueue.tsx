// 工具页的文件列表：文件 / 页数 / 状态 / 操作。只负责显示和触发回调，处理逻辑在 App。
import { Icon } from "../icons/Icon";
import type { Job } from "../tools/jobs";
import { JOB_TEXT as J, TOOL_TEXT as T } from "../text/tools";
import { JobFile, JobStatus } from "./JobStatus";

export type QueueActions = {
  onSelect: (id: number) => void;
  onPreview: (id: number) => void;
  onOpen: (path: string) => void;
  onCancel: () => void;
  onRemove: (id: number) => void;
  onRetry: (id: number) => void;
  onUnlock: (job: Job) => void;
  onMove: (id: number, offset: -1 | 1) => void;
};

type Props = QueueActions & {
  jobs: Job[];
  selectedId: number | null;
  /** 可调整顺序（合并类工具） */
  reorder: boolean;
  /** 解密工具用设置里的密码，加密文件不显示“需要密码” */
  ignoreLock: boolean;
  /** 窄列（水印页左侧）：不要表头，页数和状态合成一格 */
  narrow?: boolean;
  matches: (job: Job) => boolean;
};

export function BatchQueue({ jobs, selectedId, reorder, ignoreLock, narrow = false, matches, ...on }: Props) {
  return (
    <div className={`list-rows queue-rows${narrow ? " narrow" : ""}${selectedId === null ? "" : " choosable"}`} role="table" aria-label={T.colFile}>
      {narrow ? null : <div className="list-row head" role="row"><span>{T.colFile}</span><span>{T.colPages}</span><span>{T.colStatus}</span><span>{T.colAction}</span></div>}
      {jobs.map((job, index) => {
        const fits = matches(job);
        const idle = job.status === "waiting" || job.status === "paused";
        const needsPassword = Boolean(job.locked && !job.password && !ignoreLock && idle);
        const pages = typeof job.pages === "number" ? job.pages : null;
        const link = (label: string, onClick: () => void, quiet = false) => <button className={quiet ? "row-link quiet" : "row-link"} onClick={(event) => { event.stopPropagation(); onClick(); }}>{label}</button>;
        const remove = link(J.remove, () => on.onRemove(job.id), true);
        return (
          <div key={job.id} role="row" className={`list-row${narrow && job.id === selectedId ? " selected" : ""}`} onClick={() => on.onSelect(job.id)}>
            <JobFile job={job} onOpen={() => { on.onSelect(job.id); if (!narrow) on.onPreview(job.id); }} />
            {narrow ? null : <span className="row-note">{pages ?? "—"}</span>}
            {narrow && fits && idle && !needsPassword ? <span className="row-note">{pages === null ? "" : T.pages(pages)}</span> : <JobStatus job={job} fits={fits} needsPassword={needsPassword} />}
            <span className="row-actions">
              {reorder && jobs.length > 1 && job.status !== "running" ? <span className="row-move">
                <button onClick={(event) => { event.stopPropagation(); on.onMove(job.id, -1); }} disabled={index === 0} title={T.up} aria-label={T.up}><Icon name="keyboard_arrow_down" size={16} className="rot-180" /></button>
                <button onClick={(event) => { event.stopPropagation(); on.onMove(job.id, 1); }} disabled={index === jobs.length - 1} title={T.down} aria-label={T.down}><Icon name="keyboard_arrow_down" size={16} /></button>
              </span> : null}
              {needsPassword ? <>{link(J.unlock, () => on.onUnlock(job))}{remove}</>
                : job.status === "completed" && job.output ? <>{link(J.preview, () => on.onPreview(job.id))}{link(J.open, () => on.onOpen(job.output!))}</>
                : job.status === "running" ? link(J.cancel, on.onCancel, true)
                : job.status === "failed" || job.status === "cancelled" ? <>{link(J.retry, () => on.onRetry(job.id))}{remove}</>
                : remove}
            </span>
          </div>
        );
      })}
    </div>
  );
}
