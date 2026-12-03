import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { useAtom } from "jotai";
import { useTranslation } from "react-i18next";
import {
  CheckCircle2,
  MessageSquare,
  ShieldAlert,
  X,
  XCircle,
} from "lucide-react";
import {
  activeToastNotificationAtom,
  notificationsAtom,
  type AppNotification,
  type AppNotificationTone,
} from "../store/atoms";
import { duoBell, KubaiIcon } from "./kubai";

function formatRelativeTime(iso: string, en: boolean): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return en ? "Just now" : "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return en ? `${diffMin}m ago` : `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return en ? `${diffHour}h ago` : `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return en ? "Yesterday" : "昨天";
  if (diffDay < 7) return en ? `${diffDay}d ago` : `${diffDay} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function ToneIcon({ tone }: { tone: AppNotificationTone }) {
  if (tone === "success") {
    return (
      <span className="w-7 h-7 rounded-[8px] bg-[#E8F9EE] text-[#16A34A] inline-flex items-center justify-center shrink-0 mt-0.5">
        <CheckCircle2 size={14} />
      </span>
    );
  }
  if (tone === "warn") {
    return (
      <span className="w-7 h-7 rounded-[8px] bg-[#FFFBEB] text-[#D97706] inline-flex items-center justify-center shrink-0 mt-0.5">
        <ShieldAlert size={14} />
      </span>
    );
  }
  if (tone === "error") {
    return (
      <span className="w-7 h-7 rounded-[8px] bg-[#FEF2F2] text-[#DC2626] inline-flex items-center justify-center shrink-0 mt-0.5">
        <XCircle size={14} />
      </span>
    );
  }
  return (
    <span className="w-7 h-7 rounded-[8px] bg-[#F4F4F5] text-[#27272A] inline-flex items-center justify-center shrink-0 mt-0.5">
      <MessageSquare size={13.5} />
    </span>
  );
}

interface NotificationCenterProps {
  collapsed: boolean;
}

export const NotificationCenter: React.FC<NotificationCenterProps> = ({
  collapsed,
}) => {
  const { i18n } = useTranslation();
  const en = i18n.language === "en";
  const navigate = useNavigate();

  const [notifications, setNotifications] = useAtom(notificationsAtom);
  const [activeToast, setActiveToast] = useAtom(activeToastNotificationAtom);
  const [open, setOpen] = useState(false);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  // Close popover on outside click or Escape
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        popoverRef.current?.contains(target) ||
        buttonRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // Auto-dismiss transient bottom-right toast
  useEffect(() => {
    if (!activeToast) return;
    const timer = window.setTimeout(() => {
      setActiveToast((cur) => (cur?.id === activeToast.id ? null : cur));
    }, 4200);
    return () => window.clearTimeout(timer);
  }, [activeToast, setActiveToast]);

  const handleOpenItem = (item: AppNotification) => {
    if (!item.read) {
      setNotifications((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, read: true } : n))
      );
    }
    setOpen(false);
    if (activeToast?.id === item.id) {
      setActiveToast(null);
    }
    if (item.targetPath) {
      navigate(item.targetPath);
    }
  };

  const handleMarkAllRead = () => {
    setNotifications((prev) => prev.map((n) => (n.read ? n : { ...n, read: true })));
  };

  const handleClearRead = () => {
    setNotifications((prev) => prev.filter((n) => !n.read));
  };

  const hasReadItems = notifications.some((n) => n.read);
  const badgeText = unreadCount > 9 ? "9+" : String(unreadCount);

  const popover = open
    ? createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={en ? "Notifications" : "消息通知"}
          style={{
            left: collapsed ? 76 : 14,
            bottom: collapsed ? 14 : 62,
          }}
          className="fixed z-50 w-[232px] max-w-[calc(100vw-28px)] max-h-[min(420px,calc(100vh-92px))] rounded-[14px] bg-white shadow-[0_14px_36px_-8px_rgba(15,23,42,0.18),0_0_0_1px_rgba(15,23,42,0.08)] flex flex-col overflow-hidden select-none"
        >
          {/* Header */}
          <div className="px-3 py-2.5 border-b border-slate-900/[0.06] flex items-center justify-between gap-1.5 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[13.5px] font-bold text-[#141518] whitespace-nowrap">
                {en ? "Notifications" : "消息通知"}
              </span>
              {unreadCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-[#F4F4F5] text-[10.5px] font-semibold text-[#52525B] tabular-nums whitespace-nowrap">
                  {unreadCount}
                </span>
              )}
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              {unreadCount > 0 ? (
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  className="px-1.5 py-0.5 rounded-[6px] text-[11.5px] font-medium text-[#64748B] hover:bg-[#F4F4F5] hover:text-[#141518] transition whitespace-nowrap"
                >
                  {en ? "Read all" : "全部已读"}
                </button>
              ) : hasReadItems ? (
                <button
                  type="button"
                  onClick={handleClearRead}
                  className="px-1.5 py-0.5 rounded-[6px] text-[11.5px] font-medium text-[#64748B] hover:bg-[#F4F4F5] hover:text-[#141518] transition whitespace-nowrap"
                >
                  {en ? "Clear" : "清空"}
                </button>
              ) : null}
            </div>
          </div>

          {/* Notification List */}
          <div className="flex-1 overflow-y-auto p-1.5">
            {notifications.length === 0 ? (
              <div className="px-3 py-8 text-center space-y-1">
                <div className="text-[13px] font-medium text-[#52525B]">
                  {en ? "No notifications" : "暂无消息通知"}
                </div>
                <p className="text-[11.5px] text-[#94A3B8] leading-relaxed">
                  {en
                    ? "Approvals and task updates appear here."
                    : "审批与任务结果会显示在这里"}
                </p>
              </div>
            ) : (
              <div className="space-y-0.5">
                {notifications.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleOpenItem(item)}
                    className={`w-full text-left flex items-start gap-2 px-2 py-2 rounded-[10px] transition ${
                      item.read
                        ? "hover:bg-[#F6F7FA]"
                        : "bg-[#FAFBFD] hover:bg-[#F2F4F8]"
                    }`}
                  >
                    <ToneIcon tone={item.tone} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-[12.5px] font-semibold text-[#141518] truncate">
                          {item.title}
                        </span>
                        {!item.read && (
                          <span
                            aria-label={en ? "Unread" : "未读"}
                            className="w-[6px] h-[6px] rounded-full bg-[#141518] shrink-0"
                          />
                        )}
                      </div>
                      <p className="text-[11.5px] text-[#52525B] leading-[1.45] mt-0.5 line-clamp-2 break-words">
                        {item.description}
                      </p>
                      <div className="flex items-center justify-between gap-1.5 mt-1">
                        <span className="text-[10.5px] text-[#94A3B8] tabular-nums">
                          {formatRelativeTime(item.createdAt, en)}
                        </span>
                        {item.ctaLabel && (
                          <span className="text-[11px] font-semibold text-[#141518]">
                            {item.ctaLabel}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>,
        document.body
      )
    : null;

  const toast =
    activeToast && !open
      ? createPortal(
          <div
            role="status"
            className="fixed right-5 bottom-5 z-50 w-[348px] max-w-[calc(100vw-32px)] rounded-[13px] bg-white p-3 shadow-[0_12px_32px_rgba(15,23,42,0.14),0_0_0_1px_rgba(15,23,42,0.08)] flex items-start gap-2.5 select-none"
          >
            <button
              type="button"
              onClick={() => handleOpenItem(activeToast)}
              className="flex-1 min-w-0 flex items-start gap-2.5 text-left"
            >
              <ToneIcon tone={activeToast.tone} />
              <div className="flex-1 min-w-0">
                <div className="text-[13px] font-semibold text-[#141518] truncate">
                  {activeToast.title}
                </div>
                <p className="text-[12px] text-[#52525B] leading-[1.45] mt-0.5 line-clamp-2 break-words">
                  {activeToast.description}
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={() => setActiveToast(null)}
              aria-label={en ? "Dismiss notification" : "关闭通知"}
              className="p-1 rounded-md text-[#94A3B8] hover:bg-[#F4F4F5] hover:text-[#141518] transition shrink-0"
            >
              <X size={14} />
            </button>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-kubai-trigger
        onClick={() => setOpen((prev) => !prev)}
        aria-label={en ? "Notifications" : "消息通知"}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={
          unreadCount > 0
            ? en
              ? `Notifications (${unreadCount} unread)`
              : `消息通知（${unreadCount} 条未读）`
            : en
              ? "Notifications"
              : "消息通知"
        }
        className={`relative shrink-0 inline-flex items-center justify-center rounded-[10px] transition ${
          collapsed ? "w-10 h-[37px]" : "w-[37px] h-[37px]"
        } ${
          open
            ? "bg-white text-[#141518] shadow-[0_1px_4px_rgba(15,23,42,0.08)] ring-1 ring-slate-900/[0.06]"
            : "text-[#52525B] hover:bg-slate-900/[0.05] hover:text-[#141518]"
        }`}
      >
        <KubaiIcon
          icon={duoBell}
          size={18}
          trigger="parent"
          className="ct-sidebar-icon"
          data-active={open || undefined}
        />
        {unreadCount > 0 && (
          <span
            aria-hidden="true"
            className="absolute top-[2px] right-[2px] min-w-[16px] h-[16px] px-1 rounded-full bg-[#EF4444] text-white text-[10px] font-bold leading-[16px] text-center ring-2 ring-[#F5F6FA]"
          >
            {badgeText}
          </span>
        )}
      </button>
      {popover}
      {toast}
    </>
  );
};
