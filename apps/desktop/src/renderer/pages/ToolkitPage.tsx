import React, { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Play, Trash2, X } from "lucide-react";
import { Modal } from "../components/Modal";
import { AppSelect } from "../components/AppSelect";
import { ToolkitDashboard } from "../components/toolkit/ToolkitDashboard";
import { getBridge } from "../lib/bridge";
import { useTr } from "../lib/i18n";
import type { ToolkitTask, ToolkitSnapshot, ToolkitProviderId, ToolkitTrigger as TriggerMode } from "../../main/toolkit/types";

const TRIGGER_LABELS: Record<TriggerMode, { zh: string; en: string }> = {
  daily: { zh: "每天定时", en: "Daily" },
  on_startup: { zh: "启动时执行", en: "On Startup" },
  manual: { zh: "仅手动触发", en: "Manual" },
};

export const ToolkitPage: React.FC = () => {
  const { i18n } = useTranslation();
  const en = i18n.language === "en";
  const tr = useTr();

  const [snapshot, setSnapshot] = useState<ToolkitSnapshot>({ tasks: [], runs: [], runningTaskIds: [] });
  const [loaded, setLoaded] = useState(false);
  const [draftPatch, setDraftPatch] = useState<Partial<ToolkitTask>>({});
  const [saving, setSaving] = useState(false);
  const items = snapshot.tasks;
  useEffect(() => {
    let alive = true;
    let receivedEvent = false;
    const unsubscribe = getBridge().toolkit.onChanged(next => { receivedEvent = true; if (alive) { setSnapshot(next); setLoaded(true); } });
    void getBridge().toolkit.list().then(next => { if (alive && !receivedEvent) { setSnapshot(next); setLoaded(true); } }).catch(error => { if (alive) setNotice(String(error)); });
    return () => { alive = false; unsubscribe(); };
  }, []);
  const [notice, setNotice] = useState<string | null>(null);

  // Explicitly saved configuration.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  // Create form state
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newProvider, setNewProvider] = useState<ToolkitProviderId>("workbuddy");
  const [newTrigger, setNewTrigger] = useState<TriggerMode>("daily");
  const [newTime, setNewTime] = useState("09:30");
  const [newTarget, setNewTarget] = useState("");

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((cur) => (cur === msg ? null : cur));
    }, 3200);
  };

  const editingItem = useMemo(() => {
    const task = items.find(i => i.id === editingId);
    return task ? { ...task, ...draftPatch } : null;
  }, [items, editingId, draftPatch]);
  const running = (id: string) => snapshot.runningTaskIds.includes(id);
  const handleToggleItem = async (id: string) => {
    const item = items.find(task => task.id === id);
    if (!item) return;
    try { setSnapshot(await getBridge().toolkit.save({ ...item, enabled: !item.enabled })); }
    catch (error) { showNotice(String(error)); }
  };
  const handleUpdateEditing = (patch: Partial<ToolkitTask>) => setDraftPatch(prev => ({ ...prev, ...patch }));
  const handleSaveEditing = async () => {
    if (!editingItem) return;
    setSaving(true);
    try { setSnapshot(await getBridge().toolkit.save(editingItem)); setDraftPatch({}); showNotice(en ? "Settings saved." : "配置已保存。"); }
    catch (error) { showNotice(String(error)); }
    finally { setSaving(false); }
  };
  const handleDeleteItem = async (id: string) => {
    if (saving || !window.confirm(en ? "Remove this task? This cannot be undone." : "确定移除此任务吗？此操作无法撤销。")) return;
    try { setSnapshot(await getBridge().toolkit.remove(id)); setEditingId(null); setDraftPatch({}); }
    catch (error) { showNotice(String(error)); }
  };
  const handleCreateItem = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newName.trim()) return;
    setSaving(true);
    try {
      const task: ToolkitTask = { id: crypto.randomUUID(), providerId: newProvider, name: newName.trim(), description: newDesc.trim(), enabled: false, triggerMode: newTrigger,
        scheduleTime: newTime || "09:00", appPath: newProvider === "workbuddy" ? newTarget.trim() : "", dataPath: newProvider === "trae" ? newTarget.trim() : "" };
      setSnapshot(await getBridge().toolkit.save(task));
      setCreateOpen(false); setNewName(""); setNewDesc(""); setNewTarget("");
      showNotice(en ? "Task added. Enable it to run automatically." : "任务已添加，开启开关后才会自动执行。");
    } catch (error) { showNotice(String(error)); }
    finally { setSaving(false); }
  };
  const handleRun = async (item: ToolkitTask) => {
    try {
      const next = await getBridge().toolkit.run(item.id);
      setSnapshot(next);
      showNotice(next.runs.find(run => run.taskId === item.id)?.summary || tr("执行结束", "Execution finished"));
    } catch (error) { showNotice(String(error)); }
  };
  const choosePath = async (kind: "app" | "data", target: "edit" | "create" = "edit") => {
    try {
      const selected = await getBridge().toolkit.selectPath(kind);
      if (!selected) return;
      if (target === "create") setNewTarget(selected);
      else handleUpdateEditing(kind === "app" ? { appPath: selected } : { dataPath: selected });
    } catch (error) { showNotice(String(error)); }
  };
  const originalItem = items.find(item => item.id === editingId);
  const hasDraftChanges = Object.entries(draftPatch).some(([key, value]) => value !== originalItem?.[key as keyof ToolkitTask]);
  const changeEditing = (id: string | null) => {
    if (saving) return;
    if (hasDraftChanges && !window.confirm(en ? "Discard unsaved changes?" : "放弃尚未保存的修改吗？")) return;
    setDraftPatch({});
    setEditingId(id);
  };

  return (
    <div className="ct-page ct-toolkit relative h-full flex bg-[#FAFAFA] min-h-0 overflow-hidden">
      <ToolkitDashboard snapshot={snapshot} loaded={loaded} en={en} selectedId={editingId} notice={notice}
        onDismissNotice={() => setNotice(null)} onCreate={() => setCreateOpen(true)}
        onConfigure={id => changeEditing(editingId === id ? null : id)}
        onRun={task => void handleRun(task)} onToggle={id => void handleToggleItem(id)} />

      {/* Task configuration */}
      {editingItem && (
        <aside className="ct-toolkit-settings w-[360px] shrink-0 h-full border-l border-slate-900/[0.07] bg-white flex flex-col">
          <div className="px-5 py-4 border-b border-slate-900/[0.06] flex items-center justify-between gap-2 shrink-0">
            <div className="min-w-0">
              <div className="text-[15px] font-semibold text-[#141518] truncate">
                {editingItem.name}
              </div>
              <div className="text-[12px] text-[#71717A] mt-0.5">
                {en ? "Changes take effect after saving" : "修改后点击保存生效"}
              </div>
            </div>
            <button
              type="button"
              onClick={() => changeEditing(null)}
              aria-label={tr("关闭配置面板", "Close configuration panel")}
              className="p-1.5 rounded-lg text-[#71717A] hover:bg-[#F3F4F6] hover:text-[#141518] transition"
            >
              <X size={16} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4">
            <label className="block space-y-1.5">
              <span className="text-[13px] font-medium text-[#3F3F46]">
                {en ? "Name" : "工具名称"}
              </span>
              <input
                type="text"
                value={editingItem.name}
                onChange={(e) => handleUpdateEditing({ name: e.target.value })}
                className="w-full h-[40px] px-3 rounded-[9px] border border-slate-900/[0.12] text-[14px] text-[#141518] focus:outline-none focus:border-[#71717A]"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-[13px] font-medium text-[#3F3F46]">
                {en ? "Description" : "功能说明"}
              </span>
              <textarea
                rows={3}
                value={editingItem.description}
                onChange={(e) =>
                  handleUpdateEditing({ description: e.target.value })
                }
                className="w-full px-3 py-2 rounded-[9px] border border-slate-900/[0.12] text-[14px] text-[#141518] focus:outline-none focus:border-[#71717A] resize-none"
              />
            </label>

            <div className="space-y-1.5">
              <span className="text-[13px] font-medium text-[#3F3F46]">
                {en ? "Trigger Mode" : "触发方式"}
              </span>
              <div className="grid grid-cols-3 gap-0.5 rounded-[9px] bg-[#F3F3F5] p-0.5">
                {(["daily", "on_startup", "manual"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={editingItem.triggerMode === mode}
                    onClick={() => handleUpdateEditing({ triggerMode: mode })}
                    className={`h-[32px] rounded-[7px] border text-[12px] font-medium transition-colors ${
                      editingItem.triggerMode === mode
                        ? "border-[#DADAE0] bg-white text-[#18181B]"
                        : "border-transparent text-[#52525B] hover:bg-[#E9E9EC]"
                    }`}
                  >
                    {en ? TRIGGER_LABELS[mode].en : TRIGGER_LABELS[mode].zh}
                  </button>
                ))}
              </div>
            </div>

            {editingItem.triggerMode === "daily" && (
              <label className="block space-y-1.5">
                <span className="text-[13px] font-medium text-[#3F3F46]">
                  {en ? "Daily Time" : "每日执行时间"}
                </span>
                <input
                  type="time"
                  value={editingItem.scheduleTime}
                  onChange={(e) =>
                    handleUpdateEditing({ scheduleTime: e.target.value })
                  }
                  className="w-full h-[40px] px-3 rounded-[9px] border border-slate-900/[0.12] text-[14px] font-mono text-[#141518] focus:outline-none focus:border-[#71717A]"
                />
              </label>
            )}

            <label className="block space-y-1.5">
              <span className="text-[13px] font-medium text-[#3F3F46]">{editingItem.providerId === "workbuddy" ? tr("WorkBuddy 客户端路径", "WorkBuddy Client Path") : tr("TRAE 数据目录", "TRAE Data Directory")}</span>
              <div className="flex items-center gap-2">
                <input aria-label={tr("客户端或数据路径", "Client or data path")} value={editingItem.providerId === "workbuddy" ? editingItem.appPath : editingItem.dataPath}
                  onChange={e => handleUpdateEditing(editingItem.providerId === "workbuddy" ? { appPath: e.target.value } : { dataPath: e.target.value })}
                  placeholder={tr("留空自动检测", "Leave empty to auto-detect")} className="flex-1 min-w-0 h-[40px] px-3 rounded-[9px] border border-slate-900/[0.12] font-mono text-[12px] text-[#141518] focus:outline-none focus:border-[#71717A]" />
                <button type="button" onClick={() => void choosePath(editingItem.providerId === "workbuddy" ? "app" : "data")} className="ct-btn-secondary h-[40px] px-3 text-[12px] shrink-0 whitespace-nowrap">{tr("选择路径", "Browse")}</button>
              </div>
            </label>
            {editingItem.providerId === "workbuddy" && <p className="text-[12.5px] text-[#626269] leading-relaxed">{tr("请先在 WorkBuddy 国内版登录一次。工具箱直接使用本机登录会话；加密凭据由客户端自带运行时处理，无需退出客户端或开放调试端口。令牌只在内存中使用，不写入记录。", "Please sign in to WorkBuddy CN once first. Toolkit uses your local session directly; encrypted credentials are handled by the client's bundled runtime without quitting the app or opening debug ports. Tokens stay in memory only and are never written to logs.")}</p>}
            {editingItem.providerId === "trae" && <p className="text-[12.5px] text-[#626269] leading-relaxed">{tr("请先登录 TRAE 国内版并打开一次客户端。自动检测本机登录数据和真实设备标识；登录态只在主进程内存使用，不传至页面、不写入执行日志。", "Please sign in to TRAE CN and open the client once first. Local session data and real device identifiers are auto-detected; credentials stay in main-process memory only and are never sent to the renderer or written to logs.")}</p>}
          </div>

          {hasDraftChanges && (
            <div className="px-5 py-2 border-t border-amber-200/70 bg-amber-50/70 text-[12px] text-amber-800 shrink-0">
              {en ? "Unsaved changes — save before running a test." : "有未保存修改，请先点击「保存」再测试运行。"}
            </div>
          )}

          <div className="px-5 py-3.5 border-t border-slate-900/[0.06] bg-[#FAFAFA] flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleDeleteItem(editingItem.id)}
              disabled={running(editingItem.id)}
              className="inline-flex items-center gap-1.5 h-[36px] px-3 rounded-[9px] text-[13px] font-medium text-[#DC2626] hover:bg-[#FEF2F2] transition"
            >
              <Trash2 size={14} />
              <span>{en ? "Delete" : "移除"}</span>
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSaveEditing()}
                disabled={saving || running(editingItem.id) || !hasDraftChanges}
                className={`${hasDraftChanges ? "ct-btn-primary" : "ct-btn-secondary"} h-[36px] px-3.5 text-[13px] font-medium`}
              >
                {saving ? (en ? "Saving…" : "保存中…") : (en ? "Save" : "保存")}
              </button>
              <button
                type="button"
                onClick={() => void handleRun(editingItem)}
                disabled={running(editingItem.id) || hasDraftChanges}
                title={hasDraftChanges ? (en ? "Save changes before running a test" : "请先保存修改后再测试运行") : undefined}
                className={`${hasDraftChanges ? "ct-btn-secondary" : "ct-btn-primary"} inline-flex items-center gap-1.5 h-[36px] px-4 text-[13px] font-semibold`}
              >
                <Play size={12.5} fill="currentColor" />
                <span>{en ? "Test Run" : "测试运行"}</span>
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* Create New Tool Modal */}
      {createOpen && (
        <Modal
          open={createOpen}
          onOpenChange={setCreateOpen}
          title={en ? "Add Toolkit Item" : "添加工具箱任务"}
        >
          <form onSubmit={handleCreateItem} className="p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-[17px] font-bold text-[#141518]">
                {en ? "Add Toolkit Item" : "添加工具箱任务"}
              </h3>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                aria-label="Close"
                className="p-1.5 rounded-lg hover:bg-[#F3F4F6] text-[#71717A]"
              >
                <X size={16} />
              </button>
            </div>

            <div className="block space-y-1.5">
              <span className="block text-[13px] font-medium text-[#3F3F46]">{en ? "Service" : "签到服务"}</span>
              <AppSelect<ToolkitProviderId>
                size="lg"
                ariaLabel={tr("签到服务", "Service")}
                value={newProvider}
                onChange={setNewProvider}
                options={[
                  { value: "workbuddy", label: "WorkBuddy", description: en ? "WorkBuddy daily check-in" : "WorkBuddy 每日领积分" },
                  { value: "trae", label: tr("TRAE 国内版", "TRAE CN"), description: en ? "TRAE CN daily check-in" : "TRAE 国内版每日领积分" },
                ]}
              />
            </div>
            <label className="block space-y-1.5">
              <span className="text-[13px] font-medium text-[#3F3F46]">
                {en ? "Tool Name" : "任务名称"}
              </span>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={
                  en
                    ? "e.g. WorkBuddy Daily Check-in"
                    : "例如：WorkBuddy 每日签到 / TRAE 领积分"
                }
                className="w-full h-[40px] px-3.5 rounded-[10px] border border-slate-900/[0.12] text-[14px] focus:outline-none focus:border-[#71717A]"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-[13px] font-medium text-[#3F3F46]">
                {en ? "Description" : "说明"}
              </span>
              <input
                type="text"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder={
                  en
                    ? "What does this task do?"
                    : "简短描述这个工具要完成什么事情..."
                }
                className="w-full h-[40px] px-3.5 rounded-[10px] border border-slate-900/[0.12] text-[14px] focus:outline-none focus:border-[#71717A]"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <div className="block space-y-1.5">
                <span className="block text-[13px] font-medium text-[#3F3F46]">
                  {en ? "Trigger" : "触发方式"}
                </span>
                <AppSelect<TriggerMode>
                  size="lg"
                  ariaLabel={en ? "Trigger" : "触发方式"}
                  value={newTrigger}
                  onChange={setNewTrigger}
                  options={[
                    { value: "daily", label: en ? "Daily schedule" : "每天定时" },
                    { value: "on_startup", label: en ? "On app startup" : "启动 CodeTeams 时" },
                    { value: "manual", label: en ? "Manual only" : "仅手动触发" },
                  ]}
                />
              </div>

              <label className="block space-y-1.5">
                <span className="text-[13px] font-medium text-[#3F3F46]">
                  {en ? "Time" : "触发时间"}
                </span>
                <input
                  type="time"
                  disabled={newTrigger !== "daily"}
                  value={newTime}
                  onChange={(e) => setNewTime(e.target.value)}
                  className="w-full h-[40px] px-3 rounded-[10px] border border-slate-900/[0.12] font-mono text-[14px] disabled:opacity-40 focus:outline-none focus:border-[#71717A]"
                />
              </label>
            </div>

            <label className="block space-y-1.5">
              <span className="text-[13px] font-medium text-[#3F3F46]">
                {newProvider === "workbuddy" ? tr("WorkBuddy 客户端路径（可留空）", "WorkBuddy Client Path (optional)") : tr("TRAE 数据目录（可留空）", "TRAE Data Directory (optional)")}
              </span>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={newTarget}
                  onChange={(e) => setNewTarget(e.target.value)}
                  placeholder={tr("留空自动检测，或填写绝对路径", "Leave empty to auto-detect, or enter an absolute path")}
                  className="flex-1 min-w-0 h-[40px] px-3.5 rounded-[10px] border border-slate-900/[0.12] font-mono text-[13px] focus:outline-none focus:border-[#71717A]"
                />
                <button
                  type="button"
                  onClick={() => void choosePath(newProvider === "workbuddy" ? "app" : "data", "create")}
                  className="ct-btn-secondary h-[40px] px-3 text-[12px] shrink-0 whitespace-nowrap"
                >
                  {en ? "Browse" : "选择路径"}
                </button>
              </div>
            </label>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="ct-btn-secondary h-[40px] px-4 text-[14px] font-medium"
              >
                {en ? "Cancel" : "取消"}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="ct-btn-primary h-[40px] px-4 text-[14px] font-semibold"
              >
                {en ? "Add to Toolkit" : "添加到工具箱"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
};
