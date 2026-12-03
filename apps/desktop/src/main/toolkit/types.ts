export type ToolkitProviderId = "workbuddy" | "trae";
export type ToolkitTrigger = "daily" | "on_startup" | "manual";
export type ToolkitRunStatus = "running" | "success" | "already" | "skipped" | "failed" | "interrupted";

export interface ToolkitTask {
  id: string;
  providerId: ToolkitProviderId;
  name: string;
  description: string;
  enabled: boolean;
  triggerMode: ToolkitTrigger;
  scheduleTime: string;
  appPath: string;
  dataPath: string;
}

export interface ToolkitRun {
  id: string;
  taskId: string;
  source: "manual" | "schedule" | "startup";
  startedAt: string;
  finishedAt?: string;
  status: ToolkitRunStatus;
  summary: string;
  credits?: number;
}

export interface ToolkitSnapshot {
  tasks: ToolkitTask[];
  runs: ToolkitRun[];
  runningTaskIds: string[];
}

export interface ToolkitResult {
  status: "success" | "already" | "skipped";
  summary: string;
  credits?: number;
}

export interface ToolkitProvider {
  id: ToolkitProviderId;
  run(task: ToolkitTask, signal: AbortSignal): Promise<ToolkitResult>;
}

export interface ToolkitApi {
  list(): Promise<ToolkitSnapshot>;
  save(task: ToolkitTask): Promise<ToolkitSnapshot>;
  remove(id: string): Promise<ToolkitSnapshot>;
  run(id: string): Promise<ToolkitSnapshot>;
  selectPath(kind: "app" | "data"): Promise<string | null>;
  onChanged(listener: (snapshot: ToolkitSnapshot) => void): () => void;
}

export function createDefaultTasks(): ToolkitTask[] {
  return [
    { id: "workbuddy-checkin", providerId: "workbuddy", name: "WorkBuddy 每日领积分", description: "读取本机登录会话领取每日积分，无需重启客户端或开放调试端口。", enabled: false, triggerMode: "daily", scheduleTime: "09:00", appPath: "", dataPath: "" },
    { id: "trae-checkin", providerId: "trae", name: "TRAE 每日领积分", description: "读取本机 TRAE 国内版登录态，查询并领取当日签到奖励。", enabled: false, triggerMode: "daily", scheduleTime: "09:10", appPath: "", dataPath: "" },
  ];
}
