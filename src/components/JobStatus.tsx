// 一个文件的处理状态：工具页和全部任务共用。
import { useEffect, useRef, useState } from "react";
import { Icon } from "../icons/Icon";
import type { Job } from "../tools/jobs";
import { JOB_TEXT as T } from "../text/tools";

export function fileIcon(path: string) {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return "picture_as_pdf";
  if (["doc", "docx"].includes(ext)) return "description";
  if (["xls", "xlsx", "csv"].includes(ext)) return "table";
  if (["ppt", "pptx"].includes(ext)) return "slideshow";
  if (["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"].includes(ext)) return "image";
  return "notes";
}

/** 失败和跳过的原因直接写在文件名下面。 */
export const jobReason = (job: Job) => job.status === "failed" || job.status === "skipped" ? job.detail : "";

export function JobFile({ job, onOpen }: { job: Job; onOpen: () => void }) {
  const reason = jobReason(job);
  return (
    <span className="job-file"><Icon name={fileIcon(job.path)} size={16} />
      <span><button className="job-name" title={job.path} onClick={onOpen}>{job.name}</button>{reason ? <small className={job.status === "failed" ? "bad" : ""} title={reason}>{reason}</small> : null}</span>
    </span>
  );
}

export function JobStatus({ job, fits = true, needsPassword = false }: { job: Job; fits?: boolean; needsPassword?: boolean }) {
  // 只有亲眼看着它完成时才画对勾，翻回这一页不再重放
  const before = useRef(job.status);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (before.current === "running" && job.status === "completed") setFresh(true);
    before.current = job.status;
  }, [job.status]);
  if (!fits) return <span className="job-status bad" title={T.unfitTip}>{T.unfit}</span>;
  if (needsPassword) return <span className="job-status warn"><Icon name="lock" size={14} />{T.needPassword}</span>;
  if (job.status === "running") {
    return (
      <span className="job-status running" title={[job.detail, job.hint].filter(Boolean).join("，")} role="progressbar" aria-valuenow={job.progress} aria-valuemin={0} aria-valuemax={100}>
        <i><em style={{ transform: `scaleX(${job.progress / 100})` }} /></i><b>{job.progress}%</b>
      </span>
    );
  }
  if (job.status === "completed") {
    const ocr = job.notices?.some((notice) => notice.code === "ocr" || notice.code === "ocr-low-confidence");
    const tip = job.notices?.map((notice) => `${notice.label}：${notice.text}`).join("\n") || job.detail;
    return <span className={ocr ? "job-status warn" : "job-status ok"} title={tip}><svg className={fresh ? "tick fresh" : "tick"} viewBox="0 0 18 18" aria-hidden="true"><path d="M3.5 9.5l4 4 7-8" pathLength="1" /></svg>{ocr ? T.completedOcr : T.completed}</span>;
  }
  return <span className={job.status === "failed" ? "job-status bad" : "job-status"} title={job.detail}>{T[job.status]}</span>;
}
