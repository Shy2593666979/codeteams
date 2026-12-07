import React, { useEffect, useRef } from "react";
import { atom, useAtom } from "jotai";
import { useNavigate } from "react-router";
import { ChevronLeft, ChevronRight, LoaderCircle, PanelRight, Plus, X } from "lucide-react";
import type { Conversation } from "@codeteams/shared";
import type { InspectorDrawerTab } from "./WorkspaceInspectorDrawer";
import { useTr } from "../lib/i18n";

const openedTabsAtom = atom<Array<{ id: string; title: string }>>([]);

interface Props {
  conversation: Conversation;
  drawerTab: InspectorDrawerTab | null;
  onToggleWorkspace(): void;
  hasProject: boolean;
  busy: boolean;
}

export function ChatWorkspaceHeader({ conversation, drawerTab, onToggleWorkspace, hasProject, busy }: Props) {
  const tr = useTr();
  const navigate = useNavigate();
  const [tabs, setTabs] = useAtom(openedTabsAtom);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    setTabs(current => {
      if (current.some(tab => tab.id === conversation.id)) return current.map(tab => tab.id === conversation.id ? { id: conversation.id, title: conversation.title || "" } : tab);
      return [...current.slice(-7), { id: conversation.id, title: conversation.title || "" }];
    });
  }, [conversation.id, conversation.title, setTabs]);
  const visibleTabs = tabs.some(tab => tab.id === conversation.id) ? tabs : [...tabs, { id: conversation.id, title: conversation.title || "" }];
  const close = (id: string) => {
    const index = tabs.findIndex(tab => tab.id === id);
    const remaining = tabs.filter(tab => tab.id !== id);
    setTabs(remaining);
    if (id === conversation.id) navigate(remaining.length ? `/chat/${remaining[Math.max(0, index - 1)]!.id}` : "/");
  };
  const historyIndex = Number(window.history.state?.idx ?? 0);
  return <header className="ct-chat-workspace-header ct-drag">
    <div className="ct-chat-nav-actions ct-no-drag">
      <button type="button" aria-label={tr("后退", "Back")} disabled={historyIndex <= 0} onClick={() => navigate(-1)}><ChevronLeft size={16} /></button>
      <button type="button" aria-label={tr("前进", "Forward")} disabled={historyIndex >= window.history.length - 1} onClick={() => navigate(1)}><ChevronRight size={16} /></button>
    </div>
    <div className="ct-chat-tabs ct-no-drag" role="tablist" aria-label={tr("对话标签", "Conversation tabs")} onKeyDown={event => {
      const current = visibleTabs.findIndex(tab => tab.id === conversation.id);
      const index = event.key === "ArrowLeft" ? (current - 1 + visibleTabs.length) % visibleTabs.length : event.key === "ArrowRight" ? (current + 1) % visibleTabs.length : event.key === "Home" ? 0 : event.key === "End" ? visibleTabs.length - 1 : null;
      if (index === null) return;
      event.preventDefault();
      const tab = visibleTabs[index]!;
      buttons.current.get(tab.id)?.focus();
      navigate(`/chat/${tab.id}`);
    }}>
      {visibleTabs.map(tab => {
        const tabTitle = tab.title || tr("新对话", "New Chat");
        return <div className="ct-chat-tab" key={tab.id} data-active={tab.id === conversation.id || undefined}>
          <button type="button" role="tab" aria-selected={tab.id === conversation.id} tabIndex={tab.id === conversation.id ? 0 : -1} title={tabTitle} ref={button => { if (button) buttons.current.set(tab.id, button); else buttons.current.delete(tab.id); }} onClick={() => navigate(`/chat/${tab.id}`)}>
            {tab.id === conversation.id && busy && <LoaderCircle size={14} className="animate-spin" />}
            <span data-testid={tab.id === conversation.id ? "chat-header-title" : undefined}>{tabTitle}</span>
          </button>
          <button type="button" className="ct-chat-tab-close" aria-label={tr(`关闭标签：${tabTitle}`, `Close tab: ${tabTitle}`)} onClick={() => close(tab.id)}><X size={13} /></button>
        </div>;
      })}
    </div>
    <button type="button" className="ct-chat-new-tab ct-no-drag" aria-label={tr("新建对话标签", "New conversation tab")} title={tr("新建对话", "New Chat")} onClick={() => navigate("/")}><Plus size={16} /></button>
    <div className="ct-chat-header-spacer" />
    <div className="ct-chat-header-inspector" data-open={Boolean(drawerTab) || undefined}>
      {hasProject && !drawerTab && <button type="button" className="ct-chat-workspace-toggle ct-no-drag" aria-label={tr("工作区", "Workspace")} aria-pressed={false} title={tr("打开工作区", "Open workspace")} onClick={onToggleWorkspace}><PanelRight size={16} /><span>{tr("工作区", "Workspace")}</span></button>}
    </div>
  </header>;
}
