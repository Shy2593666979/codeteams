import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useAtom } from "jotai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  Archive,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  FolderOpen,
  FolderPlus,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { Conversation, Project } from "@codeteams/shared";
import { getBridge, rpc } from "../lib/bridge";
import { tr as trStatic, useTr } from "../lib/i18n";
import {
  selectedProjectIdAtom,
  sidebarCollapsedAtom,
} from "../store/atoms";
import { BrandLogo } from "./BrandLogo";
import { NotificationCenter } from "./NotificationCenter";
import {
  duoBot,
  duoFolder,
  duoFolderOpen,
  duoSettings,
  duoShield,
  duoToolbox,
  duoUsers,
  KubaiIcon,
} from "./kubai";

function formatShortTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return trStatic("刚刚", "Just now");
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return trStatic("昨天", "Yesterday");
  if (diffDay < 7) return trStatic(`${diffDay}天前`, `${diffDay}d ago`);
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export const Sidebar: React.FC = () => {
  const { t } = useTranslation();
  const tr = useTr();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);

  const [, setSelectedProjectId] = useAtom(selectedProjectIdAtom);
  const [collapsed, setCollapsed] = useAtom(sidebarCollapsedAtom);
  const [expandedProjects, setExpandedProjects] = useState<
    Record<string, boolean>
  >({});
  const [showAllConvsByProject, setShowAllConvsByProject] = useState<
    Record<string, boolean>
  >({});
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const { data: projects = [], isLoading: projectsLoading } = useQuery<Project[]>({
    queryKey: ["projects"],
    queryFn: () => rpc("projects.list", { includeArchived: false }),
  });

  const { data: conversations = [] } = useQuery<Conversation[]>({
    queryKey: ["conversations"],
    queryFn: () => rpc("conversations.list", { includeArchived: false }),
  });

  // Global keyboard shortcuts: Ctrl+N (new chat), Ctrl+K (focus sidebar search)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === "n") {
          e.preventDefault();
          navigate("/");
        } else if (key === "k") {
          e.preventDefault();
          setCollapsed(false);
          setSearchOpen(true);
          searchInputRef.current?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate, collapsed, setCollapsed]);

  useEffect(() => {
    if (searchOpen && !collapsed) searchInputRef.current?.focus();
  }, [searchOpen, collapsed]);

  const closeSearch = () => {
    setSearchOpen(false);
    setSearchQuery("");
    searchButtonRef.current?.focus();
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredTree = useMemo(() => {
    return projects
      .map((proj) => {
        const projConvs = conversations.filter((c) => c.projectId === proj.id);
        if (!normalizedQuery) {
          return { proj, convs: projConvs };
        }
        const projMatches = proj.name.toLowerCase().includes(normalizedQuery);
        const matchingConvs = projConvs.filter((c) =>
          c.title.toLowerCase().includes(normalizedQuery)
        );
        if (projMatches) {
          return { proj, convs: projConvs };
        }
        if (matchingConvs.length > 0) {
          return { proj, convs: matchingConvs };
        }
        return null;
      })
      .filter(
        (entry): entry is { proj: Project; convs: Conversation[] } =>
          entry !== null
      );
  }, [projects, conversations, normalizedQuery]);

  const handleOpenProject = async () => {
    const dir = await getBridge().selectProjectDirectory();
    if (!dir) return;
    const opened = await rpc<"projects.open", Project>("projects.open", {
      path: dir,
    });
    setSelectedProjectId(opened.id);
    setSearchQuery("");
    setExpandedProjects((prev) => ({ ...prev, [opened.id]: true }));
    queryClient.setQueryData<Project[]>(["projects"], (prev = []) => [
      opened,
      ...prev.filter((p) => p.id !== opened.id),
    ]);
    await queryClient.invalidateQueries({
      queryKey: ["projects"],
      refetchType: "all",
    });
  };

  const handleStartRename = (e: React.MouseEvent, conv: Conversation) => {
    e.stopPropagation();
    e.preventDefault();
    setRenamingId(conv.id);
    setRenameDraft(conv.title);
  };

  const handleCommitRename = async (convId: string) => {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (!trimmed) return;
    await rpc("conversations.rename", {
      conversationId: convId,
      title: trimmed,
    });
    await queryClient.invalidateQueries({ queryKey: ["conversations"] });
    await queryClient.invalidateQueries({ queryKey: ["conversation", convId] });
  };

  const handleArchiveProject = async (
    e: React.MouseEvent,
    proj: Project
  ) => {
    e.stopPropagation();
    const ok = window.confirm(
      tr(
        `确认从工作区列表中移除「${proj.name}」吗？（不会删除你的本地代码文件）`,
        `Remove "${proj.name}" from the workspace list? (Your local files will not be deleted.)`
      )
    );
    if (!ok) return;
    await rpc("projects.archive", { projectId: proj.id, archived: true });
    await queryClient.invalidateQueries({ queryKey: ["projects"] });
    if (location.pathname === `/projects/${proj.id}`) {
      navigate("/");
    }
  };

  const handleDeleteConversation = async (
    e: React.MouseEvent,
    convId: string
  ) => {
    e.stopPropagation();
    const ok = window.confirm(
      tr(
        "确认删除这条本地对话记录吗？（Agent 自身外部缓存不一定同步删除）",
        "Delete this local conversation? (External agent caches may not be deleted automatically.)"
      )
    );
    if (!ok) return;
    await rpc("conversations.delete", { conversationId: convId });
    await queryClient.invalidateQueries({ queryKey: ["conversations"] });
    if (location.pathname === `/chat/${convId}`) {
      navigate("/");
    }
  };

  const navItems = [
    { to: "/workflows", label: t("nav.workflows"), icon: duoUsers },
    { to: "/agents", label: t("nav.agents"), icon: duoBot },
    { to: "/toolkit", label: t("nav.toolkit"), icon: duoToolbox },
  ];
  const settingsActive = location.pathname.startsWith("/settings");

  return (
    <aside
      className={`ct-sidebar shrink-0 h-full flex flex-col select-none ${
        collapsed ? "ct-sidebar-collapsed" : ""
      }`}
    >
      {/* Top Brand Header + Collapse Button */}
      <div
        className={`ct-drag h-[52px] flex items-center shrink-0 ${
          collapsed ? "justify-center px-2" : "justify-between px-4"
        }`}
      >
        {!collapsed && (
          <Link
            to="/"
            aria-label="CodeTeams"
            className="inline-flex items-center gap-2 text-[#141518]"
          >
            <BrandLogo size={26} className="text-[#141518]" />
            <span
              translate="no"
              className="text-[20px] font-bold tracking-[-0.025em]"
            >
              CodeTeams
            </span>
          </Link>
        )}

        <button
          type="button"
          onClick={() => setCollapsed(!collapsed)}
          aria-label={collapsed ? tr("展开侧边栏", "Expand sidebar") : tr("收起侧边栏", "Collapse sidebar")}
          title={collapsed ? tr("展开侧边栏", "Expand sidebar") : tr("收起侧边栏", "Collapse sidebar")}
          className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center text-[#64748B] hover:bg-slate-900/[0.06] hover:text-[#141518] transition shrink-0"
        >
          {collapsed ? (
            <ChevronsRight size={16} strokeWidth={1.9} />
          ) : (
            <ChevronsLeft size={16} strokeWidth={1.9} />
          )}
        </button>
      </div>

      {/* High-Contrast Obsidian Primary CTA: + 新建对话 */}
      <div className={`${collapsed ? "px-2.5" : "px-3.5"} pt-1 pb-2.5 shrink-0`}>
        <Link
          to="/"
          aria-label={t("nav.newChat")}
          title={`${t("nav.newChat")} (Ctrl+N)`}
          aria-current={location.pathname === "/" ? "page" : undefined}
          className={`w-full h-[40px] flex items-center rounded-[11px] bg-[#141518] text-[15px] font-semibold text-white shadow-[0_1px_3px_#18181B19] hover:bg-[#27272A] active:scale-[0.99] transition ${
            collapsed ? "justify-center px-0" : "justify-between px-3.5"
          }`}
        >
          <span className="inline-flex items-center gap-2">
            <Plus size={15} strokeWidth={2.2} />
            {!collapsed && <span>{t("nav.newChat")}</span>}
          </span>
          {!collapsed && (
            <kbd className="px-1.5 py-0.5 rounded-[5px] bg-white/[0.12] text-[11px] font-medium text-white/80 font-mono leading-none">
              Ctrl N
            </kbd>
          )}
        </Link>
      </div>

      {/* Main Nav */}
      <nav
        aria-label={tr("主导航", "Main navigation")}
        className={`${collapsed ? "px-2.5" : "px-3.5"} space-y-0.5 shrink-0`}
      >
        {navItems.map((item) => {
          const active = location.pathname.startsWith(item.to);
          return (
            <Link
              key={item.to}
              to={item.to}
              data-kubai-trigger
              title={item.label}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              className={`w-full h-[40px] flex items-center rounded-[10px] text-[16px] transition ${
                collapsed ? "justify-center px-0" : "gap-2.5 px-3"
              } ${
                active
                  ? "bg-white text-[#141518] font-semibold shadow-[0_1px_4px_rgba(15,23,42,0.06)]"
                  : "text-[#333338] font-medium hover:bg-slate-900/[0.045] hover:text-[#141518]"
              }`}
            >
              <KubaiIcon
                icon={item.icon}
                size={21}
                trigger="parent"
                className="ct-sidebar-icon"
              />
              {!collapsed && <span>{item.label}</span>}
            </Link>
          );
        })}
      </nav>

      <div className="mx-3.5 my-3 h-px bg-slate-900/[0.06] shrink-0" />

      {/* Projects Section */}
      {collapsed ? (
        <div className="flex-1 overflow-y-auto px-2.5 pb-3 space-y-1.5 flex flex-col items-center">
          <button
            type="button"
            onClick={handleOpenProject}
            className="w-10 h-10 rounded-[10px] inline-flex items-center justify-center text-[#27272A] hover:bg-white transition"
            aria-label={t("nav.openProject")}
            title={t("nav.openProject")}
          >
            <FolderPlus size={18} strokeWidth={1.9} />
          </button>
          {projects.map((proj) => {
            const isProjectPage = location.pathname === `/projects/${proj.id}`;
            return (
              <button
                key={proj.id}
                type="button"
                data-kubai-trigger
                onClick={() => {
                  setSelectedProjectId(proj.id);
                  navigate(`/projects/${proj.id}`);
                }}
                title={proj.name}
                aria-label={proj.name}
                className={`w-10 h-10 rounded-[10px] inline-flex items-center justify-center transition ${
                  isProjectPage
                    ? "bg-white text-[#27272A] shadow-[0_1px_4px_rgba(15,23,42,0.08)]"
                    : "text-[#52525B] hover:bg-white/70 hover:text-[#27272A]"
                }`}
              >
                <KubaiIcon icon={duoFolder} size={20} trigger="parent" className="ct-sidebar-icon" data-active={isProjectPage || undefined} />
              </button>
            );
          })}
        </div>
      ) : (
        <>
          {/* Project actions: add directory, then search. */}
          <div className="relative px-4 pb-2.5 flex items-center justify-between shrink-0">
            <span className="text-[14px] font-semibold text-[#5E5E66]">
              {tr("项目工作区", "Project Workspaces")}
            </span>
            <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={handleOpenProject}
              className="w-7 h-7 inline-flex items-center justify-center rounded-[6px] text-[#595959] hover:text-[#262626] hover:bg-[#EAEAEA] transition"
              aria-label={t("nav.openProject")}
              title={t("nav.openProject")}
            >
              <FolderPlus size={17} strokeWidth={1.8} />
            </button>
            <button type="button" ref={searchButtonRef} onClick={() => { if (searchOpen) closeSearch(); else setSearchOpen(true); }}
              aria-label={tr("搜索对话或项目", "Search conversations or projects")} title={tr("搜索对话或项目 (Ctrl+K)", "Search conversations or projects (Ctrl+K)")} aria-expanded={searchOpen} aria-controls={searchOpen ? "sidebar-project-search" : undefined}
              className={`w-7 h-7 inline-flex items-center justify-center rounded-[6px] text-[#595959] hover:text-[#262626] hover:bg-[#EAEAEA] transition ${searchOpen ? "bg-[#EAEAEA]" : ""}`}>
              <Search size={16} strokeWidth={1.8} />
            </button>
            </div>
            {searchOpen && <div id="sidebar-project-search" role="search" className="absolute top-full left-3 right-3 z-30 rounded-[9px] border border-[#E3E3E3] bg-white p-2 shadow-[0_4px_16px_rgba(0,0,0,0.08)]"
              onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); closeSearch(); } }}>
              <div className="flex items-center gap-2">
                <Search size={14} className="shrink-0 text-[#737373]" />
                <input ref={searchInputRef} type="text" value={searchQuery} onChange={event => setSearchQuery(event.target.value)}
                  placeholder={tr("搜索对话或项目…", "Search conversations or projects…")} aria-label={tr("搜索对话或项目", "Search conversations or projects")}
                  className="w-full min-w-0 bg-transparent text-[13px] text-[#262626] placeholder:text-[#767676] outline-none" />
                <button type="button" onClick={closeSearch} aria-label={tr("关闭搜索", "Close search")} title={tr("关闭搜索 (Esc)", "Close search (Esc)")}
                  className="w-6 h-6 shrink-0 inline-flex items-center justify-center rounded text-[#737373] hover:bg-[#F1F1F1] hover:text-[#262626]"><X size={14} /></button>
              </div>
            </div>}
          </div>

          {/* Projects & Conversations Tree */}
          <div className="flex-1 overflow-y-auto px-3.5 pb-3 space-y-3.5">
            {projectsLoading && projects.length === 0 ? (
              <div className="px-2 py-2 space-y-2.5 animate-pulse">
                {[0, 1].map((i) => (
                  <div key={i} className="space-y-1.5">
                    <div className="h-7 w-32 rounded-[8px] bg-slate-900/[0.06]" />
                    <div className="ml-5 h-7 w-40 rounded-[8px] bg-slate-900/[0.04]" />
                  </div>
                ))}
              </div>
            ) : projects.length === 0 ? (
              <div className="mx-1 px-3.5 py-4 rounded-[12px] bg-white/75 border border-dashed border-slate-900/[0.1] text-[13.5px] text-[#64748B] space-y-2.5">
                <p>{t("nav.noProjects")}</p>
                <button
                  type="button"
                  onClick={handleOpenProject}
                  className="ct-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium"
                >
                  <FolderPlus size={14} />
                  <span>{t("nav.openProject")}</span>
                </button>
              </div>
            ) : filteredTree.length === 0 ? (
              <div className="px-2 py-4 text-[13.5px] text-[#94A3B8] text-center">
                {tr("没有匹配的项目或对话", "No matching projects or conversations")}
              </div>
            ) : (
              filteredTree.map(({ proj, convs: projConvs }) => {
                const isExpanded =
                  normalizedQuery.length > 0
                    ? true
                    : (expandedProjects[proj.id] ?? true);
                const isProjectPage =
                  location.pathname === `/projects/${proj.id}`;

                return (
                  <div key={proj.id}>
                    {/* Clean Codex/Linear-style Project Workspace Header Row */}
                    <div
                      className={`group h-[36px] flex items-center gap-1.5 pl-3 pr-2 rounded-[9px] text-[15px] transition ${
                        isProjectPage
                          ? "bg-white text-[#141518] font-semibold shadow-[0_1px_3px_rgba(15,23,42,0.06)] ring-1 ring-slate-900/[0.05]"
                          : "text-[#27272A] font-semibold hover:bg-slate-900/[0.045]"
                      }`}
                    >
                      <button
                        type="button"
                        data-kubai-trigger
                        onClick={() => {
                          setSelectedProjectId(proj.id);
                          navigate(`/projects/${proj.id}`);
                        }}
                        className="flex-1 flex items-center gap-2.5 min-w-0 text-left"
                        title={
                          proj.isGitRepo && proj.gitBranch
                            ? `${proj.canonicalPath} · ${proj.gitBranch}${proj.hasUncommittedChanges ? tr(" (有未提交改动)", " (uncommitted changes)") : ""}`
                            : proj.canonicalPath
                        }
                      >
                        <KubaiIcon
                          icon={isExpanded ? duoFolderOpen : duoFolder}
                          size={20}
                          trigger="parent"
                          className="ct-sidebar-icon"
                          data-active={isProjectPage || undefined}
                        />
                        <span className="truncate tracking-[-0.01em]">
                          {proj.name}
                        </span>
                        {proj.hasUncommittedChanges && (
                          <span
                            aria-hidden="true"
                            className="w-1.5 h-1.5 rounded-full bg-[#71717A] shrink-0"
                          />
                        )}
                      </button>

                      {/* Project Quick Actions on Hover */}
                      <div className="hidden group-hover:flex group-focus-within:flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedProjectId(proj.id);
                            navigate("/");
                          }}
                          className="w-6.5 h-6.5 inline-flex items-center justify-center rounded-[6px] text-[#64748B] hover:bg-white hover:text-[#27272A] hover:shadow-[0_1px_2px_rgba(15,23,42,0.06)] transition"
                          aria-label={tr(`在 ${proj.name} 中新建对话`, `New chat in ${proj.name}`)}
                          title={tr("新建对话", "New chat")}
                        >
                          <Plus size={14.5} strokeWidth={2.2} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void getBridge().openPathInExplorer(
                              proj.canonicalPath
                            );
                          }}
                          className="w-6.5 h-6.5 inline-flex items-center justify-center rounded-[6px] text-[#64748B] hover:bg-white hover:text-[#141518] hover:shadow-[0_1px_2px_rgba(15,23,42,0.06)] transition"
                          aria-label={tr(`打开 ${proj.name} 目录`, `Open ${proj.name} folder`)}
                          title={tr("在资源管理器中打开", "Reveal in file explorer")}
                        >
                          <FolderOpen size={13.5} strokeWidth={1.9} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => void handleArchiveProject(e, proj)}
                          className="w-6.5 h-6.5 inline-flex items-center justify-center rounded-[6px] text-[#64748B] hover:bg-white hover:text-[#DC2626] hover:shadow-[0_1px_2px_rgba(15,23,42,0.06)] transition"
                          aria-label={tr(`移除工作区 ${proj.name}`, `Remove workspace ${proj.name}`)}
                          title={tr("从工作区移除", "Remove from workspace")}
                        >
                          <Archive size={13} strokeWidth={1.9} />
                        </button>
                      </div>

                      {/* Expand/Collapse Chevron on Right (replacing conversation count) */}
                      <button
                        type="button"
                        aria-label={
                          isExpanded
                            ? tr(`收起 ${proj.name} 会话记录`, `Collapse ${proj.name} conversations`)
                            : tr(`展开 ${proj.name} 会话记录`, `Expand ${proj.name} conversations`)
                        }
                        title={
                          isExpanded
                            ? tr("收起会话记录", "Collapse conversations")
                            : tr("展开会话记录", "Expand conversations")
                        }
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedProjects((prev) => ({
                            ...prev,
                            [proj.id]: !isExpanded,
                          }))
                        }
                        className="ct-sidebar-project-chevron w-6 h-6 inline-flex items-center justify-center rounded-[6px] text-[#94A3B8] hover:bg-white hover:text-[#141518] shrink-0 transition"
                      >
                        {isExpanded ? (
                          <ChevronDown size={14} strokeWidth={2.1} />
                        ) : (
                          <ChevronRight size={14} strokeWidth={2.1} />
                        )}
                      </button>
                    </div>

                    {/* Indented Tree Branch with Hairline Guide Rail */}
                    {isExpanded && (() => {
                      const COLLAPSE_LIMIT = 6;
                      const showAll =
                        normalizedQuery.length > 0 ||
                        Boolean(showAllConvsByProject[proj.id]);
                      let visibleConvs = showAll
                        ? projConvs
                        : projConvs.slice(0, COLLAPSE_LIMIT);
                      if (!showAll) {
                        const activeOutside = projConvs
                          .slice(COLLAPSE_LIMIT)
                          .find((c) => location.pathname === `/chat/${c.id}`);
                        if (activeOutside) {
                          visibleConvs = [...visibleConvs, activeOutside];
                        }
                      }
                      const hiddenCount = projConvs.length - visibleConvs.length;

                      return (
                        <div className="mt-1.5 pl-5 space-y-1">
                          {projConvs.length === 0 ? (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedProjectId(proj.id);
                                navigate("/");
                              }}
                              className="w-full px-2.5 py-2 rounded-[8px] text-left text-[13px] text-[#94A3B8] hover:text-[#475569] hover:bg-white/60 transition"
                            >
                              {tr("暂无对话 · 点击新建", "No conversations · Click to start")}
                            </button>
                          ) : (
                            visibleConvs.map((conv) => {
                              const isActiveConv =
                                location.pathname === `/chat/${conv.id}`;
                              const isWaitingPermission =
                                conv.latestRunState === "waiting_permission" ||
                                conv.activeTurn?.state === "waiting_permission";
                              const isInterrupted =
                                conv.latestRunState === "interrupted";
                              const isRunning =
                                conv.latestRunState === "running" ||
                                conv.activeTurn?.state === "running";
                              const isRenaming = renamingId === conv.id;

                              return (
                                <div
                                  key={conv.id}
                                  className={`group relative h-[36px] flex items-center gap-2 px-2.5 rounded-[9px] text-[15px] transition ${
                                    isActiveConv
                                      ? "bg-white text-[#141518] font-medium shadow-[0_1px_4px_rgba(15,23,42,0.06)] ring-1 ring-slate-900/[0.05]"
                                      : "text-[#424242] font-medium hover:bg-white/70 hover:text-[#141518]"
                                  }`}
                                >
                                  {isRenaming ? (
                                    <input
                                      type="text"
                                      autoFocus
                                      value={renameDraft}
                                      onChange={(e) =>
                                        setRenameDraft(e.target.value)
                                      }
                                      onBlur={() =>
                                        void handleCommitRename(conv.id)
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          void handleCommitRename(conv.id);
                                        } else if (e.key === "Escape") {
                                          setRenamingId(null);
                                        }
                                      }}
                                      className="w-full h-7 px-2 rounded bg-white border border-[#71717A] text-[14px] text-[#141518] focus:outline-none"
                                    />
                                  ) : (
                                    <>
                                      <Link
                                        to={`/chat/${conv.id}`}
                                        data-kubai-trigger
                                        onMouseEnter={() => {
                                          void queryClient.prefetchQuery({
                                            queryKey: ["conversation", conv.id],
                                            queryFn: () =>
                                              rpc("conversations.get", {
                                                conversationId: conv.id,
                                              }),
                                            staleTime: 10_000,
                                          });
                                          void queryClient.prefetchQuery({
                                            queryKey: ["events", conv.id],
                                            queryFn: () =>
                                              rpc("events.snapshotAfterCursor", {
                                                afterSeq: 0,
                                                conversationId: conv.id,
                                                limit: 500,
                                              }),
                                            staleTime: 10_000,
                                          });
                                        }}
                                        onClick={() =>
                                          setSelectedProjectId(proj.id)
                                        }
                                        aria-current={
                                          isActiveConv ? "page" : undefined
                                        }
                                        title={conv.title}
                                        className="flex flex-1 min-w-0 items-center"
                                      >
                                        <span className="truncate flex-1">
                                          {conv.title}
                                        </span>
                                      </Link>

                                      {/* Conversation status */}
                                      {isWaitingPermission ? (
                                        <span
                                          title={tr("等待你的授权批准", "Waiting for your approval")}
                                          className="inline-flex items-center shrink-0 group-hover:hidden group-focus-within:hidden"
                                        >
                                          <KubaiIcon
                                            icon={duoShield}
                                            size={15}
                                            trigger="parent"
                                            className="text-[#52525B]"
                                          />
                                        </span>
                                      ) : isRunning ? (
                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[6px] bg-[#EEF2FF] text-[#4F46E5] text-[11px] font-medium shrink-0 group-hover:hidden group-focus-within:hidden">
                                          <Loader2
                                            size={11}
                                            className="animate-spin shrink-0"
                                          />
                                          <span>{tr("处理中", "Running")}</span>
                                        </span>
                                      ) : isInterrupted ? (
                                        <AlertTriangle
                                          size={13.5}
                                          className="text-[#EA580C] shrink-0 group-hover:hidden group-focus-within:hidden"
                                        />
                                      ) : null}

                                      {/* Quiet timestamp (hidden when running or on hover when actions show) */}
                                      {!isRunning && (
                                        <span className="text-[12px] text-[#71717A] tabular-nums shrink-0 group-hover:hidden group-focus-within:hidden">
                                          {formatShortTime(conv.updatedAt)}
                                        </span>
                                      )}

                                      {/* Hover actions: Rename & Delete */}
                                      <div className="hidden group-hover:flex group-focus-within:flex items-center gap-0.5 shrink-0">
                                        <button
                                          type="button"
                                          onClick={(e) =>
                                            handleStartRename(e, conv)
                                          }
                                          className="p-1 rounded hover:bg-slate-900/[0.08] text-[#64748B] hover:text-[#141518] transition"
                                          aria-label={tr("重命名对话", "Rename conversation")}
                                          title={tr("重命名", "Rename")}
                                        >
                                          <Pencil size={12.5} />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={(e) =>
                                            handleDeleteConversation(e, conv.id)
                                          }
                                          className="p-1 rounded hover:bg-slate-900/[0.08] text-[#64748B] hover:text-[#DC2626] transition"
                                          aria-label={tr("删除对话", "Delete conversation")}
                                          title={tr("删除对话", "Delete conversation")}
                                        >
                                          <Trash2 size={12.5} />
                                        </button>
                                      </div>
                                    </>
                                  )}
                                </div>
                              );
                            })
                          )}

                          {projConvs.length > COLLAPSE_LIMIT &&
                            normalizedQuery.length === 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setShowAllConvsByProject((prev) => ({
                                    ...prev,
                                    [proj.id]: !showAll,
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 rounded-[8px] text-left text-[12.5px] font-medium text-[#94A3B8] hover:text-[#475569] hover:bg-white/60 transition"
                              >
                                {showAll
                                  ? tr("收起历史对话", "Show fewer")
                                  : tr(`展开其余 ${hiddenCount} 条`, `Show ${hiddenCount} more`)}
                              </button>
                            )}
                        </div>
                      );
                    })()}
                  </div>
                );
              })
            )}
          </div>
        </>
      )}

      {/* Expanded: settings left, notifications right. Collapsed: notifications above settings. */}
      <div
        className={`shrink-0 border-t border-slate-900/[0.06] flex items-center ${
          collapsed
            ? "flex-col px-2.5 py-2.5 gap-1.5"
            : "justify-between px-3.5 py-2.5 gap-1.5"
        }`}
      >
        {collapsed && <NotificationCenter collapsed />}
        <Link
          to="/settings"
          data-kubai-trigger
          title={t("nav.settings")}
          aria-label={t("nav.settings")}
          aria-current={settingsActive ? "page" : undefined}
          className={`h-[37px] flex items-center rounded-[10px] text-[15px] transition ${
            collapsed ? "w-10 justify-center px-0" : "flex-1 min-w-0 gap-2.5 px-3"
          } ${
            settingsActive
              ? "bg-white text-[#141518] font-semibold shadow-[0_1px_4px_rgba(15,23,42,0.06)]"
              : "text-[#333338] font-medium hover:bg-slate-900/[0.045] hover:text-[#141518]"
          }`}
        >
          <KubaiIcon
            icon={duoSettings}
            size={18}
            trigger="parent"
            className="ct-sidebar-icon"
          />
          {!collapsed && <span className="truncate">{t("nav.settings")}</span>}
        </Link>
        {!collapsed && <NotificationCenter collapsed={false} />}
      </div>
    </aside>
  );
};
