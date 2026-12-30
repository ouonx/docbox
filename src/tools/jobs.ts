// 队列里的一个文件，以及转换历史的一条记录。
import type { ToolId } from "../product";
import type { QualityNoticeItem } from "../components/QualityNotice";

export type JobStatus = "waiting" | "running" | "paused" | "completed" | "failed" | "cancelled" | "skipped";
export type Job = {
  id: number;
  name: string;
  path: string;
  kind: string;
  status: JobStatus;
  progress: number;
  detail: string;
  output?: string;
  toolId?: ToolId;
  notices?: QualityNoticeItem[];
  /** PDF 页数：异步读取，undefined = 还没读，null = 读不出 */
  pages?: number | null;
  /** 加密 PDF：需要先输入密码 */
  locked?: boolean;
  password?: string;
  startedAt?: number;
  duration?: number;
  engine?: string;
  /** 阶段补充说明（如 Office 首次启动需要较久） */
  hint?: string;
  /** 已收到后端真实进度（不再用估算进度） */
  realProgress?: boolean;
};
export type HistoryEntry = { id: number; source: string; time: string; output?: string; error?: string; skipped?: boolean; notices?: QualityNoticeItem[]; tool?: string; engine?: string; pages?: number; duration?: number };
