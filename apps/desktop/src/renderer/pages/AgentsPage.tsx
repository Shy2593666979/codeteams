import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useSetAtom } from "jotai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShieldAlert,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  BUILTIN_AGENT_PRESETS,
  INTERACTIVE_AUTH_AGENT_IDS,
  type AgentAuthProgress,
} from "@codeteams/shared";
import { AgentAuthPromptForm } from "../components/AgentAuthPromptForm";
import type {
  AgentAuthMethodInfo,
  AgentAuthUserInfo,
  AgentEnvSource,
  AgentWithStatus,
} from "@codeteams/shared";
import { getBridge, rpc, subscribeCoreEvents } from "../lib/bridge";
import { tr as i18nTr, useTr } from "../lib/i18n";
import { selectedAgentIdAtom, selectedModeAtom } from "../store/atoms";
import { Modal } from "../components/Modal";
import { AgentLogo } from "../components/AgentLogo";

/**
 * Splits a shell-style argument string while respecting single/double quotes
 * so Windows paths containing spaces (e.g. `"C:\Program Files\..."`) stay intact.
 */
function parseShellArgs(input: string): string[] {
  const result: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        result.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) {
    result.push(current);
  }
  return result;
}

function formatShellArgs(args: string[]): string {
  return args
    .map((arg) => (/\s/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg))
    .join(" ");
}

function isSecretEnvKey(key: string): boolean {
  return /(KEY|TOKEN|SECRET|PASS|CREDENTIAL|AUTH|BEARER)/i.test(key);
}

function formatShortTime(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const diffMs = Date.now() - date.getTime();
  if (diffMs < 60_000) return i18nTr("刚刚", "Just now");
  if (diffMs < 3_600_000) {
    const mins = Math.floor(diffMs / 60_000);
    return i18nTr(`${mins} 分钟前`, `${mins}m ago`);
  }
  if (diffMs < 86_400_000) {
    const hours = Math.floor(diffMs / 3_600_000);
    return i18nTr(`${hours} 小时前`, `${hours}h ago`);
  }
  return date.toLocaleDateString();
}

function isWorkbenchAgent(agent: AgentWithStatus): boolean {
  if (agent.status.installState === "installed") return true;
  if (agent.custom) return true;
  return false;
}

function cleanVendor(vendor: string): string {
  return vendor
    .replace(/\s*\/\s*ACP$/i, "")
    .replace(/^Block\s*\/\s*/i, "");
}

// Clean, human-readable localized descriptions for built-in agents
const BUILTIN_AGENT_DESCRIPTIONS: Record<string, { zh: string; en: string }> = {
  antigravity: {
    zh: "Google 推出的智能编程助手，支持本地仓库深度理解与自主执行。",
    en: "Google's intelligent coding assistant with deep local repo understanding and autonomous execution.",
  },
  codex: {
    zh: "OpenAI 编程智能体，擅长代码实现、重构与自动化测试修复。",
    en: "OpenAI's coding agent specializing in implementation, refactoring, and automated test fixes.",
  },
  "claude-code": {
    zh: "Anthropic 编程助手，擅长复杂架构分析与多文件工程协作。",
    en: "Anthropic's coding assistant for complex architecture analysis and multi-file engineering.",
  },
  "gemini-cli": {
    zh: "Google Gemini 命令行编程助手，支持大上下文代码阅读与修改。",
    en: "Google Gemini CLI coding assistant with large-context code reading and editing.",
  },
  "cursor-agent": {
    zh: "Cursor 命令行编程智能体，专注高效代码编辑与终端任务。",
    en: "Cursor CLI coding agent focused on fast code editing and terminal tasks.",
  },
  "github-copilot-cli": {
    zh: "GitHub Copilot 命令行助手，无缝协作本地 Git 仓库开发。",
    en: "GitHub Copilot CLI assistant for seamless collaboration on local Git repositories.",
  },
  "grok-build": {
    zh: "xAI 推出的编程智能体，支持快速代码生成与问题诊断。",
    en: "xAI's coding agent for rapid code generation and issue diagnosis.",
  },
  "kiro-cli": {
    zh: "AWS Kiro 命令行开发助手，支持规范驱动的工程开发流程。",
    en: "AWS Kiro CLI development assistant supporting spec-driven engineering workflows.",
  },
  "qwen-code": {
    zh: "阿里云通义千问代码助手，支持中文语义理解与代码生成。",
    en: "Alibaba Cloud Qwen coding assistant for semantic understanding and code generation.",
  },
  "kimi-code": {
    zh: "月之暗面 Kimi 编程助手，擅长长上下文代码库分析与改造。",
    en: "Moonshot Kimi coding assistant specializing in long-context codebase analysis and refactoring.",
  },
  "qoder-cli": {
    zh: "阿里巴巴 Qoder 命令行编程助手，面向全栈工程开发。",
    en: "Alibaba Qoder CLI coding assistant built for full-stack engineering.",
  },
  "codebuddy-code": {
    zh: "腾讯云 WorkBuddy 智能编程助手，支持本地代码编写与协作。",
    en: "Tencent Cloud WorkBuddy coding assistant for local coding and collaboration.",
  },
  "trae-cli": {
    zh: "字节跳动 TRAE 命令行编程助手，辅助日常开发与调试。",
    en: "ByteDance TRAE CLI coding assistant for everyday development and debugging.",
  },
  "minimax-code": {
    zh: "MiniMax 编程智能体，支持高效代码编写与多轮任务处理。",
    en: "MiniMax coding agent for efficient coding and multi-turn task execution.",
  },
  "iflow-cli": {
    zh: "iFlow 命令行编程助手，支持本地代码分析与任务执行。",
    en: "iFlow CLI coding assistant for local code analysis and task execution.",
  },
  "deepseek-harness": {
    zh: "DeepSeek 官方编程工具，专注推理驱动的代码分析与实现。",
    en: "Official DeepSeek coding tool focused on reasoning-driven analysis and implementation.",
  },
  "glm-agent": {
    zh: "智谱 GLM 编程智能体，支持中文开发场景的代码生成与调试。",
    en: "Zhipu GLM coding agent for code generation and debugging.",
  },
  opencode: {
    zh: "开源命令行编程助手，支持自由接入多种大模型供应商。",
    en: "Open-source CLI coding assistant supporting multiple LLM providers.",
  },
  cline: {
    zh: "开源 Cline 编程智能体，支持灵活配置模型与自主编码。",
    en: "Open-source Cline coding agent with flexible model configuration and autonomous coding.",
  },
  goose: {
    zh: "Block 开源开发者智能体，支持可扩展的本地工程任务自动化。",
    en: "Block's open-source developer agent for extensible local engineering automation.",
  },
};

function getAgentDisplayDescription(
  agent: AgentWithStatus,
  needsAuthOrTest: boolean
): string {
  if (needsAuthOrTest && agent.authProfile?.summary) {
    return agent.authProfile.summary;
  }
  const desc = !agent.custom ? BUILTIN_AGENT_DESCRIPTIONS[agent.id] : undefined;
  if (desc) {
    return i18nTr(desc.zh, desc.en);
  }
  return agent.description || i18nTr("本地编程智能体", "Local coding agent");
}

function getAgentDisplayUser(user: AgentAuthUserInfo | null | undefined): string | null {
  if (!user) return null;
  return user.userNickname || user.userName || user.email || user.userId || null;
}

function isApiKeyLikeAuthMethod(method: AgentAuthMethodInfo): boolean {
  const key = `${method.id} ${method.name} ${method.description ?? ""}`.toLowerCase();
  return /api.?key|env.?var|openai_api_key|anthropic_api_key|gemini_api_key|dashscope_api_key|^openai$/.test(
    key
  );
}

function localizeDiscoveredAuthMethod(method: AgentAuthMethodInfo): {
  title: string;
  subtitle: string;
} {
  const id = method.id.toLowerCase();
  const name = method.name.toLowerCase();

  // Claude Code specific methods
  if (id === "claude-ai-login" || name.includes("claude subscription")) {
    return {
      title: i18nTr("Claude 订阅账号登录", "Sign in with Claude Subscription"),
      subtitle: i18nTr(
        "通过浏览器授权 Claude Pro / Max 订阅账号",
        "Authorize your Claude Pro / Max subscription in the browser"
      ),
    };
  }
  if (id === "console-login" || name.includes("anthropic console")) {
    return {
      title: i18nTr("Anthropic Console 登录", "Sign in with Anthropic Console"),
      subtitle: i18nTr(
        "通过 Anthropic Console 按量计费账号登录",
        "Sign in with your pay-as-you-go Anthropic Console account"
      ),
    };
  }

  // Codex specific methods
  if (id === "chat-gpt" || id.includes("chatgpt") || name.includes("chatgpt")) {
    return {
      title: i18nTr("ChatGPT 账号登录", "Sign in with ChatGPT"),
      subtitle: i18nTr(
        "跳转浏览器授权 ChatGPT 订阅账号",
        "Authorize your ChatGPT subscription in the browser"
      ),
    };
  }

  // WorkBuddy (CodeBuddy) specific methods
  if (id === "internal" || name.includes("wechat")) {
    return {
      title: i18nTr("微信登录（国内站）", "WeChat Sign-in (China)"),
      subtitle: i18nTr(
        "使用微信扫码登录 WorkBuddy 国内站",
        "Scan with WeChat to sign in to WorkBuddy China"
      ),
    };
  }
  if (id === "external" || name.includes("google/github")) {
    return {
      title: i18nTr("Google / GitHub 登录（国际站）", "Google / GitHub Sign-in (Global)"),
      subtitle: i18nTr(
        "使用 Google 或 GitHub 账号登录国际站",
        "Sign in to the global site with Google or GitHub"
      ),
    };
  }
  if (id === "ioa" || name.includes("ioa")) {
    return {
      title: i18nTr("企业 iOA 登录", "Enterprise iOA Sign-in"),
      subtitle: i18nTr(
        "通过企业 iOA 统一身份认证登录",
        "Sign in via enterprise iOA SSO"
      ),
    };
  }
  if (id === "selfhosted" || name.includes("enterprise domain")) {
    return {
      title: i18nTr("私有化企业域名登录", "Self-hosted Enterprise Domain"),
      subtitle: i18nTr(
        "连接到企业私有部署的专属域名",
        "Connect to your self-hosted enterprise domain"
      ),
    };
  }

  // Antigravity / Google specific methods
  if (id === "oauth-personal" || (name.includes("google") && !name.includes("enterprise"))) {
    return {
      title: i18nTr("Google 个人账号登录", "Sign in with Google"),
      subtitle: i18nTr(
        "跳转浏览器使用个人 Google 账号授权",
        "Authorize with your personal Google account in the browser"
      ),
    };
  }
  if (id === "oauth-business" || name.includes("enterprise") || name.includes("business")) {
    return {
      title: i18nTr("企业账号登录", "Enterprise Sign-in"),
      subtitle: i18nTr(
        "使用企业工作账号完成授权",
        "Authorize using your enterprise work account"
      ),
    };
  }
  if (id === "agent-platform" || name.includes("vertex") || name.includes("platform")) {
    return {
      title: i18nTr("云平台默认凭据 (ADC)", "Cloud Default Credentials (ADC)"),
      subtitle: i18nTr(
        "复用本机云平台应用默认凭据",
        "Reuse local Application Default Credentials"
      ),
    };
  }

  // Cline / Grok specific native browser OAuth methods
  if (id === "cline" || name === "sign in with cline") {
    return {
      title: i18nTr("Cline 账号登录", "Sign in with Cline"),
      subtitle: i18nTr(
        "跳转浏览器授权 Cline 账号",
        "Authorize your Cline account in the browser"
      ),
    };
  }
  if (id === "cline-pass" || name.includes("clinepass")) {
    return {
      title: i18nTr("ClinePass 登录", "Sign in with ClinePass"),
      subtitle: i18nTr(
        "跳转浏览器使用 ClinePass 授权",
        "Authorize with ClinePass in the browser"
      ),
    };
  }
  if (id === "openai-codex" || name.includes("chatgpt subscription")) {
    return {
      title: i18nTr("ChatGPT 订阅账号登录", "Sign in with ChatGPT Subscription"),
      subtitle: i18nTr(
        "跳转浏览器授权 ChatGPT 订阅账号",
        "Authorize your ChatGPT subscription in the browser"
      ),
    };
  }
  if (id === "grok.com" || name === "grok") {
    return {
      title: i18nTr("Grok 账号登录", "Sign in with Grok"),
      subtitle: i18nTr(
        "跳转浏览器授权 Grok / xAI 账号",
        "Authorize your Grok / xAI account in the browser"
      ),
    };
  }

  // MiniMax / Copilot / Kimi / Qoder specific methods
  if (id === "minimax-code-login" || name.includes("mainland china")) {
    return {
      title: i18nTr("MiniMax 账号登录（中国大陆）", "MiniMax Sign-in (Mainland China)"),
      subtitle: i18nTr(
        "跳转浏览器授权 MiniMax 国内版账号",
        "Authorize your MiniMax China account in the browser"
      ),
    };
  }
  if (id === "minimax-code-login-global" || (name.includes("minimax") && name.includes("global"))) {
    return {
      title: i18nTr("MiniMax 账号登录（国际版）", "MiniMax Sign-in (Global)"),
      subtitle: i18nTr(
        "跳转浏览器授权 MiniMax 国际版账号",
        "Authorize your MiniMax Global account in the browser"
      ),
    };
  }
  if (id === "copilot-login" || name.includes("copilot")) {
    return {
      title: i18nTr("GitHub Copilot 账号登录", "Sign in with GitHub Copilot"),
      subtitle: i18nTr(
        "跳转浏览器完成 GitHub Copilot 授权",
        "Authorize GitHub Copilot in the browser"
      ),
    };
  }
  if (name.includes("kimi")) {
    return {
      title: i18nTr("Kimi 账号登录", "Sign in with Kimi"),
      subtitle: i18nTr(
        "通过设备码在浏览器确认授权 Kimi 账号",
        "Authorize your Kimi account in the browser using a device code"
      ),
    };
  }
  if (id.includes("qoder") || name.includes("qoder")) {
    return {
      title: i18nTr("Qoder 账号登录", "Sign in with Qoder"),
      subtitle: i18nTr(
        "通过浏览器完成 Qoder 账号授权",
        "Authorize your Qoder account in the browser"
      ),
    };
  }

  // Generic terminal login (only when not a specific named login above)
  if (id === "terminal-login" || name === "log in from the terminal") {
    return {
      title: i18nTr("终端交互登录", "Terminal Interactive Login"),
      subtitle: i18nTr(
        "打开终端窗口按提示登录或粘贴授权码",
        "Open a terminal window to sign in or paste an authorization code"
      ),
    };
  }

  return {
    title: method.name,
    subtitle:
      method.description ||
      (method.type === "terminal"
        ? i18nTr("打开终端窗口完成授权登录", "Open a terminal window to complete sign-in")
        : i18nTr("点击发起官方账号授权", "Click to start official account authorization")),
  };
}

interface AuthKeyField {
  key: string;
  label: string;
  placeholder: string;
  secret: boolean;
  source: AgentEnvSource;
}

function canWrapTerminalAsBrowserAuth(agentId: string, _methodId?: string): boolean {
  return INTERACTIVE_AUTH_AGENT_IDS.includes(agentId);
}

type AuthMethodCard =
  | {
      id: string;
      kind: "acp_agent";
      title: string;
      subtitle: string;
      method: AgentAuthMethodInfo;
    }
  | {
      id: string;
      kind: "browser_wrap";
      title: string;
      subtitle: string;
      method?: AgentAuthMethodInfo;
    }
  | {
      id: string;
      kind: "terminal";
      title: string;
      subtitle: string;
      method?: AgentAuthMethodInfo;
    }
  | {
      id: string;
      kind: "api_key";
      title: string;
      subtitle: string;
      fields: AuthKeyField[];
    };

type CatalogFilter = "all" | "auto_install" | "external";
type DrawerTab = "auth" | "advanced";

const PRESET_ORDER = new Map(
  BUILTIN_AGENT_PRESETS.map((p, idx) => [p.id, idx])
);

function compareByPresetOrder(a: AgentWithStatus, b: AgentWithStatus): number {
  const oa = PRESET_ORDER.get(a.id) ?? 999;
  const ob = PRESET_ORDER.get(b.id) ?? 999;
  if (oa !== ob) return oa - ob;
  return a.name.localeCompare(b.name);
}

// Track which locally-installed agents have already been auto-probed in this app session
// so navigating away and back to /agents won't repeatedly re-spawn CLIs.
const sessionAutoProbedIds = new Set<string>();

export const AgentsPage: React.FC = () => {
  const { t, i18n } = useTranslation();
  const tr = useTr();
  const lang = i18n.language;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const setGlobalAgentId = useSetAtom(selectedAgentIdAtom);
  const setGlobalMode = useSetAtom(selectedModeAtom);

  const [search, setSearch] = useState("");
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>("all");
  const [drawerAgentId, setDrawerAgentId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("auth");

  const [detecting, setDetecting] = useState(false);
  const [detectToast, setDetectToast] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Per-agent drawer form state
  const [editName, setEditName] = useState("");
  const [editVendor, setEditVendor] = useState("");
  const [editUrl, setEditUrl] = useState("");
  const [editCmd, setEditCmd] = useState("");
  const [editArgs, setEditArgs] = useState("");
  const [secretValues, setSecretValues] = useState<Record<string, string>>({});
  const [showSecret, setShowSecret] = useState<Record<string, boolean>>({});
  const [extraEnvKeys, setExtraEnvKeys] = useState<string[]>([]);
  const [newEnvKey, setNewEnvKey] = useState("");
  const [newEnvValue, setNewEnvValue] = useState("");
  const [addingEnv, setAddingEnv] = useState(false);

  // Action states
  const [savingConfig, setSavingConfig] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [autoTestingIds, setAutoTestingIds] = useState<Record<string, boolean>>({});
  const [retestTrigger, setRetestTrigger] = useState(0);
  const [installingIds, setInstallingIds] = useState<Record<string, boolean>>({});
  const [uninstallingId, setUninstallingId] = useState<string | null>(null);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [authenticatingMethod, setAuthenticatingMethod] = useState<string | null>(null);
  const [browserAuthState, setBrowserAuthState] = useState<{
    agentId: string;
    methodId?: string;
    cardId: string;
    url: string | null;
    userCode: string | null;
    starting: boolean;
    sessionId: string | null;
    prompt: AgentAuthProgress["prompt"];
    message: string;
  } | null>(null);
  const activeAuthAgentRef = useRef<string | null>(null);
  useEffect(() => {
    activeAuthAgentRef.current = browserAuthState?.agentId ?? null;
  }, [browserAuthState?.agentId]);
  useEffect(() => () => {
    const agentId = activeAuthAgentRef.current;
    if (agentId) void rpc("agents.cancelBrowserAuth", { agentId }).catch(() => {});
  }, []);
  const [probingAuthId, setProbingAuthId] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [showReauthOptions, setShowReauthOptions] = useState(false);
  const [apiKeyCardExpanded, setApiKeyCardExpanded] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionBanner, setActionBanner] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Custom Agent Modal state
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [customId, setCustomId] = useState("");
  const [customName, setCustomName] = useState("");
  const [customVendor, setCustomVendor] = useState("Custom");
  const [customCmd, setCustomCmd] = useState("");
  const [customArgs, setCustomArgs] = useState("");
  const [customUrl, setCustomUrl] = useState("https://agentclientprotocol.com");
  const [customDesc, setCustomDesc] = useState("");
  const [customError, setCustomError] = useState<string | null>(null);
  const [creatingCustom, setCreatingCustom] = useState(false);

  const {
    data: agents = [],
    isLoading,
    isFetching,
    isError,
    error: agentsError,
  } = useQuery<AgentWithStatus[]>({
    queryKey: ["agents"],
    queryFn: () => rpc("agents.detect", {}),
    refetchOnMount: "always",
    retry: 2,
    retryDelay: 500,
  });

  const isInitialLoading = (isLoading || isFetching) && agents.length === 0;

  const drawerAgent = useMemo(
    () => (drawerAgentId ? agents.find((a) => a.id === drawerAgentId) ?? null : null),
    [agents, drawerAgentId]
  );

  // Sync drawer form ONLY when switching to a different agent (fixes clear-input bug)
  const loadAgentIntoForm = (agent: AgentWithStatus) => {
    setEditName(agent.name);
    setEditVendor(agent.vendor);
    setEditUrl(agent.officialUrl);
    setEditCmd(agent.command);
    setEditArgs(formatShellArgs(agent.args));
    setSecretValues({});
    setShowSecret({});
    setExtraEnvKeys([]);
    setNewEnvKey("");
    setNewEnvValue("");
    setAddingEnv(false);
    setShowReauthOptions(false);
    setApiKeyCardExpanded(agent.authProfile?.kind === "api_key");
    setConfirmDelete(false);
    setConfirmUninstall(false);
    setActionBanner(null);
  };

  const openDrawer = (agent: AgentWithStatus, tab: DrawerTab = "auth") => {
    if (drawerAgentId !== agent.id) {
      setDrawerAgentId(agent.id);
      loadAgentIntoForm(agent);
    } else {
      setActionBanner(null);
    }
    setDrawerTab(tab);
  };

  const closeDrawer = () => {
    setDrawerAgentId(null);
    setShowReauthOptions(false);
    setConfirmDelete(false);
    setConfirmUninstall(false);
    setActionBanner(null);
  };

  useEffect(() => {
    if (!drawerAgentId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !customModalOpen) {
        closeDrawer();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerAgentId, customModalOpen]);

  // Listen to live headless browser-auth events (URL/device-code discovery & auto-completion)
  useEffect(() => {
    return subscribeCoreEvents((ev) => {
      if (ev.type !== "agent.connection") return;
      const p = (ev.payload ?? {}) as {
        agentId?: string;
        state?: string;
        url?: string | null;
        userCode?: string | null;
        cliOpenedBrowser?: boolean;
        error?: string;
        sessionId?: string;
        prompt?: AgentAuthProgress["prompt"];
        message?: string;
      };
      if (!p.agentId) return;

      if (
        p.state === "updates_checked" ||
        p.state === "installed" ||
        p.state === "uninstalled"
      ) {
        void queryClient.invalidateQueries({ queryKey: ["agents"] });
        return;
      }

      if (p.state === "auth_pending") {
        setBrowserAuthState((cur) => {
          if (!cur || cur.agentId !== p.agentId || (cur.sessionId && p.sessionId !== cur.sessionId)) return cur;
          return {
            ...cur,
            starting: false,
            url: p.url ?? cur.url,
            userCode: p.userCode ?? cur.userCode,
            sessionId: p.sessionId ?? cur.sessionId,
            prompt: p.prompt ?? null,
            message: p.message ?? cur.message,
          };
        });
        return;
      }

      if (p.state === "auth_completed") {
        setBrowserAuthState((cur) =>
          cur && cur.agentId === p.agentId ? null : cur
        );
        if (drawerAgentId === p.agentId) {
          setActionBanner({
            ok: true,
            message: i18nTr(
              "授权成功，连接已自动验证就绪。",
              "Authorization succeeded. Connection is verified and ready."
            ),
          });
          setShowReauthOptions(false);
        }
        void queryClient.invalidateQueries({ queryKey: ["agents"] });
        return;
      }

      if (p.state === "auth_failed") {
        setBrowserAuthState((cur) =>
          cur && cur.agentId === p.agentId ? null : cur
        );
        if (drawerAgentId === p.agentId) {
          setActionBanner({
            ok: false,
            message:
              p.error ||
              i18nTr("登录未完成，请重试。", "Sign-in did not complete. Please try again."),
          });
        }
        void queryClient.invalidateQueries({ queryKey: ["agents"] });
      }
    });
  }, [drawerAgentId, queryClient]);

  // If the user opens a runnable agent whose native authMethods haven't been persisted to SQLite yet,
  // prioritize probing it silently in the background right away (no manual button needed).
  const drawerAgentProtocolVer = drawerAgent?.status.protocolVersion ?? null;
  const drawerAgentInstallState = drawerAgent?.status.installState ?? null;
  useEffect(() => {
    if (
      !drawerAgentId ||
      drawerAgentProtocolVer !== null ||
      drawerAgentInstallState === "not_installed"
    ) {
      return;
    }
    let active = true;
    setProbingAuthId(drawerAgentId);
    void rpc<"agents.probeAuth", AgentWithStatus | null>("agents.probeAuth", {
      agentId: drawerAgentId,
    })
      .then((updated) => {
        if (!active || !updated) return;
        void queryClient.invalidateQueries({ queryKey: ["agents"] });
      })
      .catch(() => {})
      .finally(() => {
        if (active) {
          setProbingAuthId((cur) => (cur === drawerAgentId ? null : cur));
        }
      });
    return () => {
      active = false;
    };
  }, [drawerAgentId, drawerAgentProtocolVer, drawerAgentInstallState, queryClient]);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Automatically test locally-installed agents ONLY once on first discovery
  // (when never tested before) or when the user explicitly clicks「检测环境」.
  // Agents that already failed / need login stay calmly in「待登录」without re-probing every visit.
  useEffect(() => {
    const forceRetest = retestTrigger > 0;
    const candidates = agents.filter(
      (a) =>
        a.status.installState === "installed" &&
        a.verification !== "verified" &&
        !sessionAutoProbedIds.has(a.id) &&
        (forceRetest || !a.status.lastTestedAt)
    );
    if (candidates.length === 0) return;

    for (const a of candidates) {
      sessionAutoProbedIds.add(a.id);
    }

    const queue = [...candidates];
    const runWorker = async () => {
      while (queue.length > 0 && mountedRef.current) {
        const agent = queue.shift();
        if (!agent) break;
        if (mountedRef.current) {
          setAutoTestingIds((prev) => ({ ...prev, [agent.id]: true }));
        }
        try {
          await rpc("agents.testConnection", { agentId: agent.id });
          if (mountedRef.current) {
            await queryClient.invalidateQueries({ queryKey: ["agents"] });
          }
        } catch {
          // Error is persisted on agent.status.lastError by core runtime
          if (mountedRef.current) {
            await queryClient.invalidateQueries({ queryKey: ["agents"] });
          }
        } finally {
          if (mountedRef.current) {
            setAutoTestingIds((prev) => {
              const next = { ...prev };
              delete next[agent.id];
              return next;
            });
          }
        }
      }
    };

    const concurrency = Math.min(2, queue.length);
    for (let i = 0; i < concurrency; i++) {
      void runWorker();
    }
  }, [agents, queryClient, retestTrigger]);

  // Search filter across both sections
  const matchesSearch = (agent: AgentWithStatus) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      agent.name.toLowerCase().includes(q) ||
      agent.vendor.toLowerCase().includes(q) ||
      agent.id.toLowerCase().includes(q) ||
      agent.command.toLowerCase().includes(q) ||
      (agent.description ?? "").toLowerCase().includes(q)
    );
  };

  const workbenchAgents = useMemo(() => {
    return agents
      .filter((a) => isWorkbenchAgent(a) && matchesSearch(a))
      .sort((a, b) => {
        const rank = (x: AgentWithStatus) => {
          if (x.verification === "verified") return 0;
          if (x.status.installState === "installed") return 1;
          if (x.custom) return 2;
          return 3;
        };
        const r = rank(a) - rank(b);
        return r !== 0 ? r : compareByPresetOrder(a, b);
      });
  }, [agents, search]);

  const catalogBaseAgents = useMemo(() => {
    return agents
      .filter((a) => !isWorkbenchAgent(a) && matchesSearch(a))
      .sort(compareByPresetOrder);
  }, [agents, search]);

  const catalogAgents = useMemo(() => {
    return catalogBaseAgents.filter((a) => {
      if (catalogFilter === "auto_install") return Boolean(a.status.canAutoInstall);
      if (catalogFilter === "external") return !a.status.canAutoInstall;
      return true;
    });
  }, [catalogBaseAgents, catalogFilter]);

  const catalogCounts = useMemo(
    () => ({
      all: catalogBaseAgents.length,
      auto_install: catalogBaseAgents.filter((a) => a.status.canAutoInstall)
        .length,
      external: catalogBaseAgents.filter((a) => !a.status.canAutoInstall).length,
    }),
    [catalogBaseAgents]
  );

  // Only show user-added or actively configured session env vars in Advanced -> 环境变量
  const drawerCustomEnvEntries = useMemo(() => {
    if (!drawerAgent) return [];
    const orderedKeys: string[] = [];
    const pushUnique = (k: string) => {
      if (k && !orderedKeys.includes(k)) orderedKeys.push(k);
    };
    for (const [k, src] of Object.entries(drawerAgent.status.envStatuses ?? {})) {
      if (src === "session") pushUnique(k);
    }
    for (const k of extraEnvKeys) pushUnique(k);

    return orderedKeys.map((key) => {
      const source: AgentEnvSource =
        drawerAgent.status.envStatuses?.[key] ?? "unset";
      return {
        key,
        label: key,
        placeholder:
          source === "session"
            ? tr("已设置，留空保持不变", "Already set; leave blank to keep unchanged")
            : tr("输入变量值...", "Enter value..."),
        secret: isSecretEnvKey(key),
        source,
      };
    });
  }, [drawerAgent, extraEnvKeys, lang]);

  const hasUnsavedChanges = useMemo(() => {
    if (!drawerAgent) return false;
    const cmdChanged = editCmd.trim() !== drawerAgent.command;
    const argsChanged =
      JSON.stringify(parseShellArgs(editArgs)) !== JSON.stringify(drawerAgent.args);
    const customMetaChanged =
      Boolean(drawerAgent.custom) &&
      (editName.trim() !== drawerAgent.name ||
        editVendor.trim() !== drawerAgent.vendor ||
        editUrl.trim() !== drawerAgent.officialUrl);
    const hasPendingSecrets = Object.values(secretValues).some(
      (v) => v.trim().length > 0
    );
    return cmdChanged || argsChanged || customMetaChanged || hasPendingSecrets;
  }, [drawerAgent, editCmd, editArgs, editName, editVendor, editUrl, secretValues]);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(id);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === id ? null : prev));
      }, 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleDetectAll = async () => {
    setDetecting(true);
    setDetectToast(null);
    sessionAutoProbedIds.clear();
    setRetestTrigger((n) => n + 1);
    try {
      let list = await rpc<"agents.detect", AgentWithStatus[]>(
        "agents.detect",
        {}
      );
      queryClient.setQueryData(["agents"], list);
      try {
        const updates = await rpc<
          "agents.checkUpdates",
          { checkedAt: string; versions: Record<string, string>; agents: AgentWithStatus[] }
        >("agents.checkUpdates", { force: true });
        if (updates?.agents) {
          list = updates.agents;
          queryClient.setQueryData(["agents"], list);
        }
      } catch {
        // Offline or registry unreachable — keep local detection results
      }
      const installed = list.filter(
        (a) => a.status.installState === "installed" || a.custom
      ).length;
      const updateCount = list.filter((a) => a.status.updateAvailable).length;
      setDetectToast(
        updateCount > 0
          ? tr(
              `检测完成：本机已接入 ${installed} 个 Agent，${updateCount} 个可更新`,
              `Detection complete: ${installed} agents connected locally, ${updateCount} updates available`
            )
          : tr(
              `检测完成：本机已接入 ${installed} 个 Agent`,
              `Detection complete: ${installed} agents connected locally`
            )
      );
      setTimeout(() => setDetectToast(null), 3500);
    } finally {
      setDetecting(false);
    }
  };

  const handleInstallOrUpdate = async (agent: AgentWithStatus) => {
    if (installingIds[agent.id]) return;
    const isUpdate = agent.status.installState === "installed";
    setInstallingIds((prev) => ({ ...prev, [agent.id]: true }));
    if (drawerAgentId === agent.id) {
      setActionBanner(null);
    }
    try {
      const res = await rpc<
        "agents.install",
        { ok: true; agent: AgentWithStatus; version: string | null }
      >("agents.install", { agentId: agent.id });
      // Prevent immediate redundant auto-test right after fresh install so card cleanly shows 待登录
      if (!isUpdate) {
        sessionAutoProbedIds.add(agent.id);
      }
      await queryClient.invalidateQueries({ queryKey: ["agents"] });
      if (!isUpdate) {
        openDrawer(res.agent, "auth");
        setActionBanner({
          ok: true,
          message: tr(
            `已完成安装${res.version ? `（v${res.version}）` : ""}，请登录授权后开始使用。`,
            `Installed${res.version ? ` (v${res.version})` : ""}. Sign in to authorize and get started.`
          ),
        });
      } else {
        setDetectToast(
          tr(
            `${agent.name} 已更新至${res.version ? ` v${res.version}` : "最新版本"}`,
            `${agent.name} updated to ${res.version ? `v${res.version}` : "the latest version"}`
          )
        );
        setTimeout(() => setDetectToast(null), 3500);
        if (drawerAgentId === agent.id) {
          setActionBanner({
            ok: true,
            message: tr(
              `已更新至${res.version ? ` v${res.version}` : "最新版本"}。`,
              `Updated to ${res.version ? `v${res.version}` : "the latest version"}.`
            ),
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      openDrawer(agent, "auth");
      setActionBanner({ ok: false, message: msg });
    } finally {
      setInstallingIds((prev) => {
        const next = { ...prev };
        delete next[agent.id];
        return next;
      });
    }
  };

  const handleUninstallManaged = async (agent: AgentWithStatus) => {
    setUninstallingId(agent.id);
    setActionBanner(null);
    try {
      const res = await rpc<
        "agents.uninstall",
        { ok: true; agent: AgentWithStatus }
      >("agents.uninstall", { agentId: agent.id });
      setConfirmUninstall(false);
      await queryClient.invalidateQueries({ queryKey: ["agents"] });
      if (res.agent.status.installState !== "installed") {
        closeDrawer();
      } else {
        setActionBanner({
          ok: true,
          message: tr(
            "已移除应用托管版本，将继续使用本机 CLI。",
            "Removed app-managed version. Falling back to local CLI."
          ),
        });
      }
    } catch (err) {
      setActionBanner({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setUninstallingId(null);
    }
  };

  const handleStartChat = (agent: AgentWithStatus) => {
    setGlobalMode("single");
    setGlobalAgentId(agent.id);
    navigate("/");
  };

  const persistCurrentForm = async (agent: AgentWithStatus): Promise<boolean> => {
    const parsedArgs = parseShellArgs(editArgs);
    const nextEnvRefs: Record<string, string> = { ...agent.envRefs };
    for (const key of extraEnvKeys) {
      if (!nextEnvRefs[key]) {
        nextEnvRefs[key] = `secret:${agent.id}:${key}`;
      }
    }
    for (const [key, val] of Object.entries(secretValues)) {
      if (val.trim() && !nextEnvRefs[key]) {
        nextEnvRefs[key] = `secret:${agent.id}:${key}`;
      }
    }

    await rpc("agents.configure", {
      id: agent.id,
      command: editCmd.trim() || agent.command,
      args: parsedArgs,
      envRefs: nextEnvRefs,
      ...(agent.custom
        ? {
            name: editName.trim() || agent.name,
            vendor: editVendor.trim() || agent.vendor,
            officialUrl: editUrl.trim() || agent.officialUrl,
          }
        : {}),
    });

    for (const [envKey, val] of Object.entries(secretValues)) {
      if (val.trim()) {
        await rpc("agents.setSecret", {
          agentId: agent.id,
          envKey,
          value: val.trim(),
        });
      }
    }

    setSecretValues({});
    setExtraEnvKeys([]);
    await queryClient.invalidateQueries({ queryKey: ["agents"] });
    return true;
  };

  const handleSaveConfig = async () => {
    if (!drawerAgent) return;
    setSavingConfig(true);
    setActionBanner(null);
    try {
      await persistCurrentForm(drawerAgent);
      setActionBanner({ ok: true, message: tr("配置已保存。", "Configuration saved.") });
    } catch (err) {
      setActionBanner({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleClearSecret = async (envKey: string) => {
    if (!drawerAgent) return;
    setActionBanner(null);
    try {
      await rpc("agents.setSecret", {
        agentId: drawerAgent.id,
        envKey,
        value: "",
      });
      setSecretValues((prev) => {
        const next = { ...prev };
        delete next[envKey];
        return next;
      });
      await queryClient.invalidateQueries({ queryKey: ["agents"] });
      setActionBanner({ ok: true, message: tr(`已清除 ${envKey}。`, `Cleared ${envKey}.`) });
    } catch (err) {
      setActionBanner({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleAddInlineEnv = () => {
    const cleanedKey = newEnvKey
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, "_");
    if (!cleanedKey) return;
    if (!extraEnvKeys.includes(cleanedKey)) {
      setExtraEnvKeys((prev) => [...prev, cleanedKey]);
    }
    if (newEnvValue.trim()) {
      setSecretValues((prev) => ({
        ...prev,
        [cleanedKey]: newEnvValue.trim(),
      }));
    }
    setNewEnvKey("");
    setNewEnvValue("");
    setAddingEnv(false);
  };

  const handleTestConnection = async (
    agent: AgentWithStatus,
    saveBeforeTest = true
  ) => {
    setTestingId(agent.id);
    setActionBanner(null);
    try {
      if (saveBeforeTest && drawerAgent?.id === agent.id && hasUnsavedChanges) {
        await persistCurrentForm(agent);
      }

      const res = await rpc<
        "agents.testConnection",
        {
          ok: boolean;
          agent: AgentWithStatus;
          initializeResult?: {
            protocolVersion: number;
            agentInfo?: { name?: string; version?: string };
          };
          error?: string;
        }
      >("agents.testConnection", { agentId: agent.id });

      await queryClient.invalidateQueries({ queryKey: ["agents"] });
      if (res.ok) {
        const methodsCount = res.agent.status.authMethods?.length ?? 0;
        const suffix =
          methodsCount > 0
            ? tr(
                ` · 发现 ${methodsCount} 种登录方式`,
                ` · ${methodsCount} auth method${methodsCount === 1 ? "" : "s"} found`
              )
            : "";
        setActionBanner({
          ok: true,
          message: `${tr("连接测试通过", "Connection test passed")}${
            res.initializeResult?.agentInfo?.version
              ? ` · v${res.initializeResult.agentInfo.version}`
              : ""
          }${suffix}`,
        });
      } else {
        setActionBanner({
          ok: false,
          message: res.error ?? tr("ACP 握手失败", "ACP handshake failed"),
        });
      }
    } catch (err) {
      setActionBanner({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingId(null);
    }
  };

  const handleStartBrowserAuth = async (
    agent: AgentWithStatus,
    cardId: string,
    methodId?: string
  ) => {
    setActionBanner(null);
    setBrowserAuthState({
      agentId: agent.id,
      methodId,
      cardId,
      url: null,
      userCode: null,
      starting: true,
      sessionId: null,
      prompt: null,
      message: tr("正在启动官方授权流程…", "Starting official authorization..."),
    });
    try {
      const res = await rpc<
        "agents.startBrowserAuth",
        {
          ok: boolean;
          status: "pending" | "completed" | "failed";
          url?: string | null;
          userCode?: string | null;
          cliOpenedBrowser?: boolean;
          commandDisplay?: string;
          sessionId?: string;
          prompt?: AgentAuthProgress["prompt"];
          message?: string;
          agent?: AgentWithStatus;
          error?: string;
        }
      >("agents.startBrowserAuth", {
        agentId: agent.id,
        ...(methodId ? { methodId } : {}),
      });

      if (res.status === "completed") {
        setBrowserAuthState(null);
        setShowReauthOptions(false);
        await queryClient.invalidateQueries({ queryKey: ["agents"] });
        setActionBanner({
          ok: true,
          message: tr(
            "登录成功，连接已自动验证就绪。",
            "Signed in successfully. Connection is verified and ready."
          ),
        });
        return;
      }

      if (!res.ok || res.status === "failed") {
        setBrowserAuthState(null);
        setActionBanner({
          ok: false,
          message:
            res.error ||
            tr("登录启动失败，请重试。", "Failed to start sign-in. Please try again."),
        });
        return;
      }

      setBrowserAuthState((cur) => {
        if (!cur || cur.agentId !== agent.id) return cur;
        return {
          ...cur,
          starting: false,
          url: res.url ?? cur.url,
          userCode: res.userCode ?? cur.userCode,
          sessionId: res.sessionId ?? cur.sessionId,
          prompt: cur.sessionId ? cur.prompt : res.prompt ?? null,
          message: cur.sessionId ? cur.message : res.message ?? cur.message,
        };
      });

    } catch (err) {
      setBrowserAuthState(null);
      setActionBanner({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleAuthenticate = async (
    agent: AgentWithStatus,
    method: AgentAuthMethodInfo
  ) => {
    if (method.type === "terminal") {
      await handleLaunchTerminalAuth(agent, method.id);
      return;
    }

    setAuthenticatingMethod(method.id);
    setActionBanner(null);
    try {
      if (drawerAgent?.id === agent.id && hasUnsavedChanges) {
        await persistCurrentForm(agent);
      }
      const res = await rpc<
        "agents.authenticate",
        {
          ok: boolean;
          agent: AgentWithStatus;
          authUser?: AgentAuthUserInfo | null;
          error?: string;
        }
      >("agents.authenticate", { agentId: agent.id, methodId: method.id });

      await queryClient.invalidateQueries({ queryKey: ["agents"] });
      if (res.ok) {
        const userLabel = getAgentDisplayUser(res.authUser);
        setActionBanner({
          ok: true,
          message: userLabel
            ? tr(`认证成功 · 当前账号：${userLabel}`, `Authenticated · Account: ${userLabel}`)
            : tr(`已完成「${method.name}」认证。`, `Completed "${method.name}" authentication.`),
        });
      } else {
        setActionBanner({
          ok: false,
          message: res.error ?? tr("ACP 认证未完成", "ACP authentication did not complete"),
        });
      }
    } catch (err) {
      setActionBanner({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setAuthenticatingMethod(null);
    }
  };

  const handleLaunchTerminalAuth = async (
    agent: AgentWithStatus,
    methodId?: string
  ) => {
    setActionBanner(null);
    try {
      const res = await rpc<
        "agents.launchTerminalAuth",
        { ok: true; commandDisplay: string }
      >("agents.launchTerminalAuth", {
        agentId: agent.id,
        ...(methodId ? { methodId } : {}),
      });
      setActionBanner({
        ok: true,
        message: tr(
          `已打开系统终端执行「${res.commandDisplay}」。完成登录后返回点击「测试连接」即可刷新状态。`,
          `Opened system terminal to run "${res.commandDisplay}". After signing in, return and click "Test Connection" to refresh status.`
        ),
      });
    } catch (err) {
      setActionBanner({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleLogout = async (agent: AgentWithStatus) => {
    setLoggingOut(true);
    setActionBanner(null);
    try {
      const res = await rpc<
        "agents.logout",
        { ok: boolean; agent: AgentWithStatus; error?: string }
      >("agents.logout", { agentId: agent.id });
      await queryClient.invalidateQueries({ queryKey: ["agents"] });
      if (res.ok) {
        setActionBanner({
          ok: true,
          message: tr("已退出当前账号登录。", "Signed out of current account."),
        });
      } else {
        setActionBanner({
          ok: false,
          message: res.error ?? tr("退出登录失败", "Failed to sign out"),
        });
      }
    } catch (err) {
      setActionBanner({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoggingOut(false);
    }
  };

  const handleResetPreset = async (agent: AgentWithStatus) => {
    setSavingConfig(true);
    setActionBanner(null);
    try {
      const reset = await rpc<"agents.resetPreset", AgentWithStatus>(
        "agents.resetPreset",
        { agentId: agent.id }
      );
      await queryClient.invalidateQueries({ queryKey: ["agents"] });
      loadAgentIntoForm(reset);
      setActionBanner({
        ok: true,
        message: tr("已恢复预设默认配置。", "Restored default preset configuration."),
      });
    } catch (err) {
      setActionBanner({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleDeleteCustom = async (agent: AgentWithStatus) => {
    setSavingConfig(true);
    try {
      await rpc("agents.deleteCustom", { agentId: agent.id });
      await queryClient.invalidateQueries({ queryKey: ["agents"] });
      closeDrawer();
    } catch (err) {
      setActionBanner({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleAddCustom = async () => {
    setCustomError(null);
    const id = customId.trim().toLowerCase().replace(/[^a-z0-9-_]/g, "-");
    const name = customName.trim();
    const cmd = customCmd.trim();
    const vendor = customVendor.trim() || "Custom";
    const url = customUrl.trim() || "https://agentclientprotocol.com";

    if (!id || !name || !cmd) {
      setCustomError(
        tr(
          "请完整填写 Agent ID、显示名称与启动命令。",
          "Please fill in Agent ID, display name, and launch command."
        )
      );
      return;
    }
    try {
      new URL(url);
    } catch {
      setCustomError(
        tr(
          "官方文档链接格式不正确，请输入合法的 http(s):// 地址。",
          "Invalid official docs URL. Please enter a valid http(s):// URL."
        )
      );
      return;
    }

    setCreatingCustom(true);
    try {
      const created = await rpc<"agents.registerCustom", AgentWithStatus>(
        "agents.registerCustom",
        {
          id,
          name,
          vendor,
          officialUrl: url,
          command: cmd,
          args: parseShellArgs(customArgs),
          description: customDesc.trim() || undefined,
          automationPolicy: "allowed",
        }
      );
      await queryClient.invalidateQueries({ queryKey: ["agents"] });
      setCustomModalOpen(false);
      setCustomId("");
      setCustomName("");
      setCustomVendor("Custom");
      setCustomCmd("");
      setCustomArgs("");
      setCustomUrl("https://agentclientprotocol.com");
      setCustomDesc("");
      openDrawer(created, "auth");
    } catch (err) {
      setCustomError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingCustom(false);
    }
  };

  const renderHeroStatus = (agent: AgentWithStatus) => {
    const userLabel = getAgentDisplayUser(agent.status.authUser);
    const isInstalling = Boolean(installingIds[agent.id]);
    const isProbing =
      Boolean(autoTestingIds[agent.id]) || testingId === agent.id;
    if (isInstalling) {
      return (
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#52525B]">
          <Loader2 size={12.5} className="animate-spin shrink-0" />
          <span>
            {agent.status.installState === "installed" ? "正在更新..." : "正在安装..."}
          </span>
        </span>
      );
    }
    if (isProbing) {
      return (
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#52525B]">
          <Loader2 size={12.5} className="animate-spin shrink-0" />
          <span>正在检测连接...</span>
        </span>
      );
    }
    if (agent.status.installState === "not_installed" && !agent.custom) {
      return (
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#71717A]">
          <span className="w-[7px] h-[7px] rounded-full bg-[#CBD5E1] shrink-0" />
          <span>未安装</span>
        </span>
      );
    }
    if (
      agent.verification === "verified" &&
      !agent.status.lastError &&
      agent.status.authState !== "auth_required"
    ) {
      return (
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#059669] min-w-0">
          <span className="w-[7px] h-[7px] rounded-full bg-[#10B981] shrink-0" />
          <span className="truncate">
            已就绪{userLabel ? ` · ${userLabel}` : ""}
          </span>
        </span>
      );
    }
    if (agent.status.installState === "installed" || agent.status.authState === "auth_required") {
      return (
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#65656D]">
          <span className="w-[7px] h-[7px] rounded-full bg-[#8B8B94] shrink-0" />
          <span>待登录</span>
        </span>
      );
    }
    if (agent.custom && agent.status.lastError) {
      return (
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#DC2626]">
          <span className="w-[7px] h-[7px] rounded-full bg-[#EF4444] shrink-0" />
          <span>连接未就绪 · 点击查看详情</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#65656D]">
        <span className="w-[7px] h-[7px] rounded-full bg-[#8B8B94] shrink-0" />
        <span>{agent.custom ? "待验证" : "待登录"}</span>
      </span>
    );
  };

  const drawerAuthMethods = drawerAgent?.status.authMethods ?? [];
  const drawerUserLabel = getAgentDisplayUser(drawerAgent?.status.authUser);

  // Build clean, direct clickable auth method cards for the selected agent
  // (combining discovered native OAuth/terminal methods + preset terminal login + inline API Key)
  const drawerAuthCards = useMemo<AuthMethodCard[]>(() => {
    if (!drawerAgent) return [];
    const cards: AuthMethodCard[] = [];
    const discovered = drawerAgent.status.authMethods ?? [];
    let hasTerminalCard = false;
    let hasApiKeyFromDiscovery = false;

    for (const method of discovered) {
      if (isApiKeyLikeAuthMethod(method)) {
        hasApiKeyFromDiscovery = true;
        continue;
      }
      const loc = localizeDiscoveredAuthMethod(method);
      if (method.type === "terminal") {
        hasTerminalCard = true;
        const wrapBrowser = canWrapTerminalAsBrowserAuth(
          drawerAgent.id,
          method.id
        );
        cards.push({
          id: `term-${method.id}`,
          kind: wrapBrowser ? "browser_wrap" : "terminal",
          title: wrapBrowser ? loc.title.replace(/终端登录|在终端中登录/g, "账号登录").replace(/（终端）/g, "") : loc.title,
          subtitle: wrapBrowser ? "在应用内完成选项和验证步骤，需要时打开官方授权页面" : loc.subtitle,
          method,
        });
      } else {
        cards.push({
          id: `acp-${method.id}`,
          kind: "acp_agent",
          title: loc.title,
          subtitle: loc.subtitle,
          method,
        });
      }
    }

    const hasNativeBrowserCard = cards.some(
      (c) => c.kind === "acp_agent" || c.kind === "browser_wrap"
    );
    if (
      !hasTerminalCard &&
      !hasNativeBrowserCard &&
      drawerAgent.authProfile?.terminalLoginCommand
    ) {
      const wrapBrowser = canWrapTerminalAsBrowserAuth(drawerAgent.id);
      const cmdPreview = [
        drawerAgent.authProfile.terminalLoginCommand,
        ...(drawerAgent.authProfile.terminalLoginArgs ?? []),
      ].join(" ");
      cards.push({
        id: "preset-terminal",
        kind: wrapBrowser ? "browser_wrap" : "terminal",
        title: wrapBrowser ? `${drawerAgent.name} 登录 / 配置` : (
          drawerAgent.authProfile.terminalLoginLabel ?? `${drawerAgent.name} 账号登录`
        ),
        subtitle: wrapBrowser
          ? `在应用内完成 ${drawerAgent.name} 的登录步骤`
          : `打开终端运行 ${cmdPreview} 完成交互登录`,
      });
    }

    const hintFields: AuthKeyField[] = (
      drawerAgent.authProfile?.envKeyHints ?? []
    ).map((hint) => ({
      key: hint.key,
      label: hint.label.replace(/（可选）$/g, ""),
      placeholder: hint.placeholder ?? "输入密钥...",
      secret: hint.secret ?? true,
      source: drawerAgent.status.envStatuses?.[hint.key] ?? "unset",
    }));

    if (hintFields.length === 0 && hasApiKeyFromDiscovery) {
      hintFields.push({
        key: "OPENAI_API_KEY",
        label: "API Key",
        placeholder: "sk-...",
        secret: true,
        source: drawerAgent.status.envStatuses?.OPENAI_API_KEY ?? "unset",
      });
    }

    if (hintFields.length > 0) {
      const primaryKeyName = hintFields[0]!.key;
      const configuredCount = hintFields.filter(
        (f) => f.source !== "unset"
      ).length;
      cards.push({
        id: "api-key",
        kind: "api_key",
        title: "API Key 密钥鉴权",
        subtitle:
          configuredCount > 0
            ? `已检测到 ${configuredCount} 项环境变量，点击展开修改或验证`
            : `直接填写 ${primaryKeyName}${hintFields.length > 1 ? " 等接口凭据" : ""}`,
        fields: hintFields,
      });
    }

    return cards;
  }, [drawerAgent]);

  const isDrawerUninstalled = Boolean(
    drawerAgent &&
      drawerAgent.status.installState === "not_installed" &&
      !drawerAgent.custom
  );
  const isDrawerAuthenticated = Boolean(
    drawerAgent &&
      !isDrawerUninstalled &&
      drawerAgent.verification === "verified" &&
      !drawerAgent.status.lastError &&
      drawerAgent.status.authState !== "auth_required"
  );
  const drawerHasReauthEntry = drawerAuthCards.length > 0;
  const shouldShowLoginSection =
    !isDrawerUninstalled && (!isDrawerAuthenticated || showReauthOptions);

  return (
    <div className="ct-agents h-full flex bg-[#FAFAFA] min-h-0 overflow-hidden">
      {/* Main Scrollable Stage (Option D: Hero Workbench + Lightweight Catalog) */}
      <div className="flex-1 min-w-0 h-full overflow-y-auto">
        <div className="ct-management-content space-y-8">
          {/* Header Bar */}
          <header className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-[26px] font-bold tracking-[-0.03em] leading-[1.2] text-[#141518]">
                {t("agents.title")}
              </h1>
              <p className="text-[14px] text-[#71717A] mt-1">
                {detectToast ?? t("agents.subtitle")}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative w-[230px] max-w-full">
                <Search
                  size={14.5}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-[#71717A]"
                />
                <input
                  type="text"
                  aria-label={t("agents.searchAria")}
                  name="agent-search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t("agents.searchPlaceholder")}
                  className="w-full h-[40px] pl-9 pr-8 text-[14px] bg-white border border-slate-900/[0.08] rounded-[10px] shadow-[0_1px_2px_rgba(15,23,42,0.03)] text-[#141518] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#3B82F6] transition"
                />
                {search && (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    onClick={() => setSearch("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#141518]"
                  >
                    <X size={13.5} />
                  </button>
                )}
              </div>

              <button
                type="button"
                disabled={detecting}
                onClick={() => void handleDetectAll()}
                className="ct-btn-secondary inline-flex items-center gap-1.5 h-[40px] px-3.5 text-[14px] font-medium disabled:opacity-60"
              >
                <RefreshCw
                  size={14}
                  strokeWidth={1.9}
                  className={detecting ? "animate-spin" : ""}
                />
                <span>{t("agents.detectAll")}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setCustomError(null);
                  setCustomModalOpen(true);
                }}
                className="ct-btn-primary inline-flex items-center gap-1.5 h-[40px] px-4 text-[14px] font-semibold"
              >
                <Plus size={15} strokeWidth={2.2} />
                <span>{t("agents.addCustom")}</span>
              </button>
            </div>
          </header>

          {/* Section 1: Active Workbench Hero Cards */}
          <section className="space-y-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-[#141518] flex items-center gap-2">
                <span>已接入工作台</span>
                <span className="text-[12px] font-medium text-[#71717A]">
                  ({workbenchAgents.length})
                </span>
              </h2>
            </div>

            {isInitialLoading ? (
              <div className="grid gap-4 grid-cols-1 md:grid-cols-2 xl:grid-cols-3">
                {[0, 1, 2].map((idx) => (
                  <div
                    key={idx}
                    className="rounded-[16px] bg-white border border-slate-900/[0.06] p-5 space-y-3 animate-pulse"
                  >
                    <div className="flex items-center gap-3.5">
                      <div className="w-11 h-11 rounded-[12px] bg-[#F1F5F9]" />
                      <div className="flex-1 space-y-2">
                        <div className="h-4 w-28 rounded bg-[#F1F5F9]" />
                        <div className="h-3 w-20 rounded bg-[#F1F5F9]" />
                      </div>
                    </div>
                    <div className="h-3.5 w-36 rounded bg-[#F1F5F9]" />
                    <div className="h-8 w-full rounded bg-[#F8FAFC]" />
                  </div>
                ))}
              </div>
            ) : isError && agents.length === 0 ? (
              <div className="rounded-[16px] bg-white border border-[#FECACA] px-6 py-6 text-center space-y-2">
                <p className="text-[14px] font-medium text-[#DC2626]">
                  获取 Agent 列表失败
                </p>
                <p className="text-[12px] text-[#71717A]">
                  {agentsError instanceof Error
                    ? agentsError.message
                    : String(agentsError)}
                </p>
                <button
                  type="button"
                  onClick={() => void handleDetectAll()}
                  className="ct-btn-secondary mt-1 inline-flex items-center gap-1.5 h-[32px] px-3.5 text-[13px] font-medium"
                >
                  <RefreshCw size={13.5} />
                  <span>重新检测</span>
                </button>
              </div>
            ) : workbenchAgents.length === 0 ? (
              <div className="rounded-[16px] bg-white border border-dashed border-slate-900/[0.12] px-6 py-8 text-center">
                <p className="text-[14px] font-medium text-[#3F3F46]">
                  {search.trim()
                    ? "已接入工作台中没有匹配的 Agent"
                    : "暂未检测到本机直接安装的 Agent CLI"}
                </p>
                <p className="text-[13px] text-[#71717A] mt-1">
                  你可以从下方「发现更多 Agents」一键安装所需智能体，或点击右上角「添加 Agent」。
                </p>
              </div>
            ) : (
              <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,256px),1fr))]">
                {workbenchAgents.map((agent) => {
                  const isActive = drawerAgent?.id === agent.id;
                  const version = agent.installedVersion ?? agent.pinnedVersion;
                  const needsAuthOrTest =
                    agent.verification !== "verified" ||
                    agent.status.authState === "auth_required";
                  return (
                    <div
                      key={agent.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => openDrawer(agent, "auth")}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                          e.preventDefault();
                          openDrawer(agent, "auth");
                        }
                      }}
                      className={`group min-w-0 rounded-[13px] bg-white p-4 flex flex-col justify-between transition cursor-pointer ${
                        isActive
                          ? "border border-[#9B9BA4] ring-1 ring-[#27272A]/8"
                          : "border border-[#E4E4E7] shadow-[0_1px_3px_#18181B08] hover:border-[#CBCBD0]"
                      }`}
                    >
                      <div>
                        <div className="flex items-start gap-3">
                          <span className="w-10 h-10 rounded-[10px] bg-[#F4F4F5] inline-flex items-center justify-center shrink-0">
                            <AgentLogo
                              agentId={agent.id}
                              name={agent.name}
                              size={25}
                            />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                              <h3 className="min-w-0 text-[15px] font-semibold leading-snug text-[#141518] [overflow-wrap:anywhere]">
                                {agent.name}
                              </h3>
                              {agent.custom && (
                                <span className="px-1.5 rounded text-[10.5px] font-medium bg-[#F1F1F3] text-[#52525B] shrink-0">
                                  自定义
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] leading-5 text-[#65656D]">
                              <span className="min-w-0 [overflow-wrap:anywhere]">
                                {cleanVendor(agent.vendor)}
                                {version ? ` · v${version}` : ""}
                              </span>
                              {agent.status.updateAvailable &&
                                agent.status.latestVersion && (
                                  <button
                                    type="button"
                                    disabled={Boolean(installingIds[agent.id])}
                                    title={
                                      agent.status.canAutoInstall
                                        ? `点击更新至 v${agent.status.latestVersion}`
                                        : `前往官网更新至 v${agent.status.latestVersion}`
                                    }
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (agent.status.canAutoInstall) {
                                        void handleInstallOrUpdate(agent);
                                      } else {
                                        void getBridge().openExternalUrl(
                                          agent.officialUrl
                                        );
                                      }
                                    }}
                                    className="inline-flex items-center gap-1 px-1 rounded text-[11.5px] font-medium whitespace-nowrap text-[#52525B] hover:text-[#18181B] hover:bg-[#EEEEF0] transition disabled:opacity-60"
                                  >
                                    {installingIds[agent.id] ? (
                                      <>
                                        <Loader2
                                          size={10.5}
                                          className="animate-spin"
                                        />
                                        <span>更新中</span>
                                      </>
                                    ) : (
                                      <>
                                        <RefreshCw size={11} aria-hidden="true" />
                                        <span>有更新</span>
                                      </>
                                    )}
                                  </button>
                                )}
                            </div>
                          </div>
                        </div>

                        <div className="mt-2.5">{renderHeroStatus(agent)}</div>

                        <p className="mt-1.5 text-[12px] leading-[1.55] text-[#65656D] line-clamp-2 min-h-[38px]">
                          {getAgentDisplayDescription(agent, needsAuthOrTest)}
                        </p>
                      </div>

                      <div className="mt-3 pt-2 border-t border-[#EEEEF0] flex items-center justify-between gap-2">
                        <button
                          type="button"
                          aria-label={`配置 ${agent.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            openDrawer(agent, "auth");
                          }}
                          className="inline-flex items-center gap-1.5 px-2 py-1 -ml-2 rounded-[8px] text-[12px] font-medium text-[#71717A] hover:text-[#141518] hover:bg-[#F3F4F6] transition"
                        >
                          <Settings size={14} strokeWidth={1.8} />
                          <span>配置</span>
                        </button>

                        {needsAuthOrTest ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openDrawer(agent, "auth");
                            }}
                            className="inline-flex items-center gap-1 text-[13px] font-semibold text-[#3F3F46] hover:text-[#141518] transition"
                          >
                            <span>去登录</span>
                            <ArrowUpRight size={14} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleStartChat(agent);
                            }}
                            className="inline-flex items-center gap-1 text-[13px] font-semibold text-[#141518] hover:text-[#595960] transition"
                          >
                            <span>开始对话</span>
                            <ArrowRight size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 2: Lightweight Discoverable ACP Catalog */}
          <section className="space-y-4 pb-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-[15px] font-semibold text-[#141518] flex items-center gap-2">
                <span>发现更多 Agents</span>
                <span className="text-[12px] font-medium text-[#71717A]">
                  ({catalogBaseAgents.length})
                </span>
              </h2>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "all", label: `全部 ${catalogCounts.all}` },
                    {
                      id: "auto_install",
                      label: `一键安装 ${catalogCounts.auto_install}`,
                    },
                    {
                      id: "external",
                      label: `官网安装 ${catalogCounts.external}`,
                    },
                  ] as const
                ).map((tab) => {
                  const active = catalogFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setCatalogFilter(tab.id as CatalogFilter)}
                      className={`h-[30px] px-3 rounded-full text-[12px] font-medium transition ${
                        active
                          ? "bg-[#141518] text-white"
                          : "text-[#71717A] hover:text-[#141518] hover:bg-[#ECEEF2]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {catalogAgents.length === 0 ? (
              <div className="py-10 text-center text-[14px] text-[#71717A]">
                {t("agents.noMatches")}
              </div>
            ) : (
              <div className="grid gap-2.5 grid-cols-[repeat(auto-fill,minmax(228px,1fr))]">
                {catalogAgents.map((agent) => {
                  const isActive = drawerAgent?.id === agent.id;
                  const canInstall = Boolean(agent.status.canAutoInstall);
                  const isInstalling = Boolean(installingIds[agent.id]);
                  return (
                    <div
                      key={agent.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => openDrawer(agent, "auth")}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openDrawer(agent, "auth");
                        }
                      }}
                      className={`group w-full text-left rounded-[13px] px-3.5 py-3 flex items-start gap-3 transition cursor-pointer ${
                        isActive
                          ? "bg-white border border-[#3B82F6] shadow-[0_2px_12px_rgba(37,99,235,0.08)]"
                          : "bg-transparent border border-transparent hover:bg-white hover:border-slate-900/[0.07] hover:shadow-[0_2px_10px_rgba(15,23,42,0.04)]"
                      }`}
                    >
                      <span className="w-9 h-9 rounded-[10px] bg-white border border-slate-900/[0.06] inline-flex items-center justify-center shrink-0 mt-0.5">
                        <AgentLogo
                          agentId={agent.id}
                          name={agent.name}
                          size={22}
                        />
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="text-[14px] font-semibold text-[#141518] truncate leading-snug">
                          {agent.name}
                        </div>
                        <div className="text-[12px] text-[#71717A] truncate mt-0.5">
                          {cleanVendor(agent.vendor)}
                        </div>
                        <div className="mt-2 flex items-center justify-between gap-2 text-[12px]">
                          <span className="inline-flex items-center gap-1.5 font-medium text-[#71717A] whitespace-nowrap shrink-0">
                            <span
                              className={`w-[6px] h-[6px] rounded-full shrink-0 ${
                                canInstall ? "bg-[#3B82F6]" : "bg-[#CBD5E1]"
                              }`}
                            />
                            <span>{canInstall ? "一键安装" : "需官网安装"}</span>
                          </span>
                          {canInstall ? (
                            <button
                              type="button"
                              disabled={isInstalling}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleInstallOrUpdate(agent);
                              }}
                              className="inline-flex items-center gap-1 h-[24px] px-2 rounded-[7px] bg-[#EFF6FF] text-[#2563EB] hover:bg-[#DBEAFE] font-semibold whitespace-nowrap shrink-0 transition disabled:opacity-60"
                            >
                              {isInstalling ? (
                                <>
                                  <Loader2 size={11} className="animate-spin shrink-0" />
                                  <span>安装中</span>
                                </>
                              ) : (
                                <>
                                  <Download size={11} className="shrink-0" />
                                  <span>安装</span>
                                </>
                              )}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void getBridge().openExternalUrl(
                                  agent.officialUrl
                                );
                              }}
                              className="inline-flex items-center gap-0.5 h-[24px] text-[#71717A] hover:text-[#2563EB] font-medium whitespace-nowrap shrink-0 transition"
                            >
                              <span>官网安装</span>
                              <ArrowUpRight size={11.5} className="shrink-0" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Right Focused Configuration Drawer (2 Tabs: 登录与连接 | 高级) */}
      {drawerAgent && (
        <aside className="ct-agent-drawer w-[388px] xl:w-[424px] shrink-0 h-full bg-white border-l border-slate-900/[0.08] shadow-[-10px_0_32px_rgba(15,23,42,0.05)] flex flex-col min-h-0">
          {/* Drawer Header + Underline Tabs */}
          <div className="shrink-0 px-6 pt-5 border-b border-slate-900/[0.07]">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[17px] font-bold text-[#141518] truncate">
                配置 {drawerAgent.name}
              </h2>
              <button
                type="button"
                aria-label="关闭配置面板"
                onClick={closeDrawer}
                className="p-1.5 rounded-lg text-[#71717A] hover:text-[#141518] hover:bg-[#F3F4F6] transition"
              >
                <X size={16} />
              </button>
            </div>

            <div className="mt-3.5 flex items-center gap-5">
              <button
                type="button"
                onClick={() => setDrawerTab("auth")}
                className={`pb-2.5 text-[14px] font-semibold border-b-2 transition ${
                  drawerTab === "auth"
                    ? "border-[#2563EB] text-[#141518]"
                    : "border-transparent text-[#71717A] hover:text-[#141518]"
                }`}
              >
                {isDrawerAuthenticated ? "连接与状态" : "登录与连接"}
              </button>
              <button
                type="button"
                onClick={() => setDrawerTab("advanced")}
                className={`pb-2.5 text-[14px] font-semibold border-b-2 transition inline-flex items-center gap-1.5 ${
                  drawerTab === "advanced"
                    ? "border-[#2563EB] text-[#141518]"
                    : "border-transparent text-[#71717A] hover:text-[#141518]"
                }`}
              >
                <span>高级</span>
                {hasUnsavedChanges && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-[#2563EB]"
                    title="有未保存更改"
                  />
                )}
              </button>
            </div>
          </div>

          {/* Drawer Body */}
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5 min-h-0">
            {drawerTab === "auth" ? (
              <>
                {/* Identity Summary */}
                <div className="flex items-start gap-3.5">
                  <span className="w-12 h-12 rounded-[13px] bg-[#F5F7FA] inline-flex items-center justify-center shrink-0">
                    <AgentLogo
                      agentId={drawerAgent.id}
                      name={drawerAgent.name}
                      size={30}
                    />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-[18px] font-bold text-[#141518] truncate">
                        {drawerAgent.name}
                      </h3>
                      <button
                        type="button"
                        onClick={() =>
                          void getBridge().openExternalUrl(drawerAgent.officialUrl)
                        }
                        className="inline-flex items-center gap-1 text-[12px] font-medium text-[#71717A] hover:text-[#2563EB] shrink-0 transition"
                      >
                        <span>官方文档</span>
                        <ArrowUpRight size={13} />
                      </button>
                    </div>
                    <div className="text-[12px] text-[#71717A] mt-0.5 flex flex-wrap items-center gap-1.5">
                      <span>
                        {cleanVendor(drawerAgent.vendor)}
                        {drawerAgent.installedVersion || drawerAgent.pinnedVersion
                          ? ` · v${drawerAgent.installedVersion ?? drawerAgent.pinnedVersion}`
                          : ""}
                      </span>
                      {drawerAgent.status.updateAvailable &&
                        drawerAgent.status.latestVersion && (
                          <button
                            type="button"
                            disabled={Boolean(installingIds[drawerAgent.id])}
                            onClick={() => {
                              if (drawerAgent.status.canAutoInstall) {
                                void handleInstallOrUpdate(drawerAgent);
                              } else {
                                void getBridge().openExternalUrl(
                                  drawerAgent.officialUrl
                                );
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#2563EB] hover:bg-[#DBEAFE] text-[11px] font-semibold transition disabled:opacity-60"
                          >
                            {installingIds[drawerAgent.id] ? (
                              <>
                                <Loader2 size={10.5} className="animate-spin" />
                                <span>更新中</span>
                              </>
                            ) : (
                              <span>
                                待更新 v{drawerAgent.status.latestVersion}
                              </span>
                            )}
                          </button>
                        )}
                    </div>
                    <div className="mt-2">{renderHeroStatus(drawerAgent)}</div>
                  </div>
                </div>

                {/* Uninstalled Agent Install CTA */}
                {drawerAgent.status.installState === "not_installed" &&
                  !drawerAgent.custom && (
                    <div className="rounded-[12px] bg-[#F8FAFC] border border-slate-900/[0.08] p-4 space-y-3">
                      <p className="text-[13px] leading-relaxed text-[#52525B]">
                        {drawerAgent.status.canAutoInstall
                          ? `尚未在本机检测到 ${drawerAgent.name}，点击下方按钮一键安装后即可登录使用。`
                          : `尚未在本机检测到 ${drawerAgent.name}，请前往官网安装后点击「检测环境」自动接入。`}
                      </p>
                      {drawerAgent.status.canAutoInstall ? (
                        <button
                          type="button"
                          disabled={Boolean(installingIds[drawerAgent.id])}
                          onClick={() => void handleInstallOrUpdate(drawerAgent)}
                          className="ct-btn-primary w-full h-[40px] text-[14px] font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                        >
                          {installingIds[drawerAgent.id] ? (
                            <>
                              <Loader2 size={14} className="animate-spin" />
                              <span>正在安装 {drawerAgent.name}...</span>
                            </>
                          ) : (
                            <>
                              <Download size={14} />
                              <span>一键安装 {drawerAgent.name}</span>
                            </>
                          )}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            void getBridge().openExternalUrl(
                              drawerAgent.officialUrl
                            )
                          }
                          className="ct-btn-secondary w-full h-[40px] text-[14px] font-semibold inline-flex items-center justify-center gap-1.5"
                        >
                          <span>前往官网安装</span>
                          <ArrowUpRight size={14} />
                        </button>
                      )}
                    </div>
                  )}

                {/* ACP Auth & Login Section (Hidden when already authenticated unless user clicks re-auth) */}
                <div className="space-y-3 pt-1">
                  {/* Logged-in User Info (e.g. CodeBuddy userinfo) */}
                  {drawerUserLabel && (
                    <div className="rounded-[11px] bg-[#ECFDF5] border border-[#A7F3D0] px-3.5 py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0 flex items-center gap-2 text-[13px] font-medium text-[#065F46]">
                        <CheckCircle2 size={15} className="shrink-0 text-[#059669]" />
                        <span className="truncate">当前账号：{drawerUserLabel}</span>
                      </div>
                      {drawerAgent.status.supportsLogout && (
                        <button
                          type="button"
                          disabled={loggingOut}
                          onClick={() => void handleLogout(drawerAgent)}
                          className="inline-flex items-center gap-1 text-[12px] font-medium text-[#047857] hover:text-[#064E3B] shrink-0"
                        >
                          <LogOut size={13} />
                          <span>退出</span>
                        </button>
                      )}
                    </div>
                  )}

                  {shouldShowLoginSection && (
                    <div className="space-y-3">
                      <p className="text-[13px] leading-relaxed text-[#52525B]">
                        {drawerAgent.authProfile?.summary ??
                          "选择下方任意一种鉴权方式完成登录，即可开始使用。"}
                      </p>

                      {/* Direct Selectable Auth Method Cards */}
                      {drawerAuthCards.length > 0 && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-semibold tracking-wide text-[#94A3B8]">
                              选择鉴权方式
                            </span>
                            {probingAuthId === drawerAgent.id && (
                              <span className="inline-flex items-center gap-1 text-[12px] text-[#94A3B8]">
                                <Loader2 size={11} className="animate-spin" />
                                <span>同步原生登录方式...</span>
                              </span>
                            )}
                          </div>
                          {drawerAuthCards.map((card) => {
                            if (card.kind === "api_key") {
                              const expanded =
                                apiKeyCardExpanded || drawerAuthCards.length === 1;
                              return (
                                <div
                                  key={card.id}
                                  className={`rounded-[12px] border transition ${
                                    expanded
                                      ? "border-[#3B82F6]/50 bg-[#F8FAFF]"
                                      : "border-slate-900/[0.09] bg-white hover:border-[#3B82F6]/40 hover:bg-[#FAFAFA]"
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setApiKeyCardExpanded((v) => !v)
                                    }
                                    className="w-full px-3 py-2.5 text-left flex items-center gap-3"
                                  >
                                    <span className="w-8 h-8 rounded-[9px] bg-[#EEF2FF] text-[#4F46E5] inline-flex items-center justify-center shrink-0">
                                      <KeyRound size={15.5} />
                                    </span>
                                    <span className="flex-1 min-w-0">
                                      <span className="flex items-center gap-1.5">
                                        <span className="text-[14px] font-semibold text-[#141518] leading-snug truncate">
                                          {card.title}
                                        </span>
                                        <span className="px-1.5 py-0.5 rounded-[5px] bg-[#EEF2FF] text-[#4338CA] text-[10.5px] font-medium shrink-0">
                                          密钥直填
                                        </span>
                                      </span>
                                      <span className="block text-[12px] text-[#71717A] truncate mt-0.5">
                                        {card.subtitle}
                                      </span>
                                    </span>
                                    {expanded ? (
                                      <ChevronDown
                                        size={15}
                                        className="text-[#71717A] shrink-0"
                                      />
                                    ) : (
                                      <ChevronRight
                                        size={15}
                                        className="text-[#94A3B8] shrink-0"
                                      />
                                    )}
                                  </button>

                                  {expanded && (
                                    <div className="px-3 pb-3 pt-1 border-t border-slate-900/[0.06] space-y-2.5">
                                      {card.fields.map((entry) => (
                                        <div key={entry.key} className="space-y-1">
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="text-[12px] font-medium text-[#3F3F46] truncate">
                                              {entry.label}
                                            </span>
                                            <EnvSourceBadge source={entry.source} />
                                          </div>
                                          <div className="relative">
                                            <input
                                              type={
                                                entry.secret && !showSecret[entry.key]
                                                  ? "password"
                                                  : "text"
                                              }
                                              autoComplete="off"
                                              value={secretValues[entry.key] ?? ""}
                                              onChange={(e) =>
                                                setSecretValues((prev) => ({
                                                  ...prev,
                                                  [entry.key]: e.target.value,
                                                }))
                                              }
                                              placeholder={
                                                entry.source === "session"
                                                  ? "已保存在本地，留空保持不变"
                                                  : entry.placeholder
                                              }
                                              className="w-full h-[35px] pl-3 pr-9 rounded-[9px] border border-slate-900/[0.1] bg-white font-mono text-[12px] text-[#141518] focus:outline-none focus:border-[#3B82F6]"
                                            />
                                            {entry.secret && (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setShowSecret((prev) => ({
                                                    ...prev,
                                                    [entry.key]: !prev[entry.key],
                                                  }))
                                                }
                                                aria-label={
                                                  showSecret[entry.key]
                                                    ? "隐藏密钥"
                                                    : "显示密钥"
                                                }
                                                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#71717A] hover:text-[#141518]"
                                              >
                                                {showSecret[entry.key] ? (
                                                  <EyeOff size={13.5} />
                                                ) : (
                                                  <Eye size={13.5} />
                                                )}
                                              </button>
                                            )}
                                          </div>
                                        </div>
                                      ))}
                                      <div className="flex items-center justify-end gap-2 pt-1">
                                        <button
                                          type="button"
                                          disabled={testingId === drawerAgent.id}
                                          onClick={() =>
                                            void handleTestConnection(
                                              drawerAgent,
                                              true
                                            )
                                          }
                                          className="ct-btn-primary h-[32px] px-3 text-[12px] font-semibold inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                                        >
                                          {testingId === drawerAgent.id && (
                                            <Loader2
                                              size={12.5}
                                              className="animate-spin"
                                            />
                                          )}
                                          <span>保存并验证</span>
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            }

                            const isBrowserDirect =
                              card.kind === "acp_agent" ||
                              card.kind === "browser_wrap";
                            const isActiveWrap =
                              card.kind === "browser_wrap" &&
                              browserAuthState?.agentId === drawerAgent.id &&
                              browserAuthState.cardId === card.id;
                            const isBusy =
                              (card.kind === "acp_agent" &&
                                authenticatingMethod === card.method.id) ||
                              isActiveWrap;
                            return (
                              <div key={card.id} className="space-y-2">
                                <button
                                  type="button"
                                  disabled={
                                    Boolean(authenticatingMethod) ||
                                    (Boolean(browserAuthState) && !isActiveWrap)
                                  }
                                  onClick={() => {
                                    if (isActiveWrap) return;
                                    if (card.kind === "acp_agent") {
                                      void handleAuthenticate(
                                        drawerAgent,
                                        card.method
                                      );
                                    } else if (card.kind === "browser_wrap") {
                                      void handleStartBrowserAuth(
                                        drawerAgent,
                                        card.id,
                                        card.method?.id
                                      );
                                    } else if (card.method) {
                                      void handleAuthenticate(
                                        drawerAgent,
                                        card.method
                                      );
                                    } else {
                                      void handleLaunchTerminalAuth(drawerAgent);
                                    }
                                  }}
                                  className={`w-full px-3 py-2.5 rounded-[12px] border text-left flex items-center gap-3 transition disabled:opacity-50 ${
                                    isActiveWrap
                                      ? "border-[#3B82F6]/60 bg-[#F8FAFF]"
                                      : "border-slate-900/[0.09] bg-white hover:border-[#3B82F6]/45 hover:bg-[#F8FAFF]"
                                  }`}
                                >
                                  <span
                                    className={`w-8 h-8 rounded-[9px] inline-flex items-center justify-center shrink-0 ${
                                      isBrowserDirect
                                        ? "bg-[#EFF6FF] text-[#2563EB]"
                                        : "bg-[#F1F5F9] text-[#334155]"
                                    }`}
                                  >
                                    {isBusy ? (
                                      <Loader2
                                        size={15.5}
                                        className="animate-spin"
                                      />
                                    ) : isBrowserDirect ? (
                                      <Globe size={15.5} />
                                    ) : (
                                      <Terminal size={15.5} />
                                    )}
                                  </span>
                                  <span className="flex-1 min-w-0">
                                    <span className="flex items-center gap-1.5">
                                      <span className="text-[14px] font-semibold text-[#141518] leading-snug truncate">
                                        {isBusy
                                          ? browserAuthState?.starting
                                            ? "正在启动授权..."
                                            : "正在进行授权..."
                                          : card.title}
                                      </span>
                                      {!isBusy && (
                                        <span
                                          className={`px-1.5 py-0.5 rounded-[5px] text-[10.5px] font-medium shrink-0 ${
                                            isBrowserDirect
                                              ? "bg-[#EFF6FF] text-[#2563EB]"
                                              : "bg-[#F1F5F9] text-[#71717A]"
                                          }`}
                                        >
                                          {isBrowserDirect
                                            ? "应用内授权"
                                            : "终端交互"}
                                        </span>
                                      )}
                                    </span>
                                    <span className="block text-[12px] text-[#71717A] truncate mt-0.5">
                                      {card.subtitle}
                                    </span>
                                  </span>
                                  {!isBusy && (
                                    <ChevronRight
                                      size={15}
                                      className="text-[#94A3B8] shrink-0"
                                    />
                                  )}
                                </button>

                                {/* Inline Live Browser OAuth / Device-Code Panel (zero terminal popup!) */}
                                {isActiveWrap && browserAuthState &&
                                  (browserAuthState.prompt || browserAuthState.userCode || browserAuthState.url) && (
                                  <div className="rounded-[11px] bg-[#F8FAFF] border border-[#BFDBFE] p-3 space-y-2.5">
                                    {browserAuthState.prompt && browserAuthState.sessionId && (
                                      <AgentAuthPromptForm
                                        key={browserAuthState.prompt.id}
                                        prompt={browserAuthState.prompt}
                                        onSubmit={async (value) => {
                                          await rpc("agents.respondBrowserAuth", {
                                            agentId: drawerAgent.id,
                                            sessionId: browserAuthState.sessionId!,
                                            promptId: browserAuthState.prompt!.id,
                                            value,
                                          });
                                        }}
                                      />
                                    )}
                                    {browserAuthState.userCode && (
                                      <div className="flex items-center justify-between gap-2 rounded-[9px] bg-white border border-slate-900/[0.08] px-3 py-2">
                                        <div>
                                          <div className="text-[11px] text-[#71717A]">
                                            设备验证码
                                          </div>
                                          <div className="font-mono text-[16px] font-bold tracking-[0.12em] text-[#141518]">
                                            {browserAuthState.userCode}
                                          </div>
                                        </div>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void handleCopy(
                                              `code-${card.id}`,
                                              browserAuthState.userCode!
                                            )
                                          }
                                          className="ct-btn-secondary h-[30px] px-2.5 text-[12px] inline-flex items-center gap-1"
                                        >
                                          {copiedKey === `code-${card.id}` ? (
                                            <>
                                              <Check
                                                size={12.5}
                                                className="text-[#059669]"
                                              />
                                              <span>已复制</span>
                                            </>
                                          ) : (
                                            <>
                                              <Copy size={12.5} />
                                              <span>复制</span>
                                            </>
                                          )}
                                        </button>
                                      </div>
                                    )}

                                    <div className="flex flex-wrap items-center gap-2">
                                      {browserAuthState.url && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void getBridge().openExternalUrl(
                                              browserAuthState.url!
                                            )
                                          }
                                          className="ct-btn-primary h-[32px] px-3 text-[12px] font-semibold inline-flex items-center gap-1.5"
                                        >
                                          <ArrowUpRight size={13.5} />
                                          <span>打开浏览器登录</span>
                                        </button>
                                      )}
                                      {browserAuthState.url && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void handleCopy(
                                              `url-${card.id}`,
                                              browserAuthState.url!
                                            )
                                          }
                                          className="ct-btn-secondary h-[32px] px-2.5 text-[12px] inline-flex items-center gap-1"
                                        >
                                          {copiedKey === `url-${card.id}` ? (
                                            <Check
                                              size={12}
                                              className="text-[#059669]"
                                            />
                                          ) : (
                                            <Copy size={12} />
                                          )}
                                          <span>
                                            {copiedKey === `url-${card.id}`
                                              ? "已复制链接"
                                              : "复制链接"}
                                          </span>
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {drawerAgent.authProfile?.configHint && (
                        <p className="text-[12px] leading-relaxed text-[#71717A]">
                          {drawerAgent.authProfile.configHint}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Test Connection & Start Chat Actions */}
                  {!isDrawerUninstalled && (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={testingId === drawerAgent.id}
                        onClick={() => void handleTestConnection(drawerAgent, true)}
                        className={`flex-1 h-[40px] px-3.5 rounded-[10px] text-[14px] inline-flex items-center justify-center gap-1.5 transition disabled:opacity-50 ${
                          drawerAgent.verification === "verified"
                            ? "ct-btn-secondary font-medium"
                            : "ct-btn-secondary font-semibold"
                        }`}
                      >
                        {testingId === drawerAgent.id && (
                          <Loader2 size={14} className="animate-spin" />
                        )}
                        <span>
                          {testingId === drawerAgent.id
                            ? t("agents.testing")
                            : hasUnsavedChanges
                              ? "保存并测试连接"
                              : t("agents.testConnection")}
                        </span>
                      </button>

                      {drawerAgent.verification === "verified" && (
                        <button
                          type="button"
                          onClick={() => handleStartChat(drawerAgent)}
                          className="ct-btn-primary h-[40px] px-4 text-[14px] font-semibold inline-flex items-center gap-1.5"
                        >
                          <span>开始对话</span>
                          <ArrowRight size={14} />
                        </button>
                      )}
                    </div>
                  )}

                  {isDrawerAuthenticated && drawerHasReauthEntry && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => setShowReauthOptions((v) => !v)}
                        className="text-[12px] text-[#71717A] hover:text-[#2563EB] transition"
                      >
                        {showReauthOptions ? "收起登录选项" : "切换账号 / 重新登录"}
                      </button>
                    </div>
                  )}

                  {/* Action Result Banner */}
                  {actionBanner && (
                    <div
                      role="status"
                      className={`rounded-[10px] px-3.5 py-2.5 text-[12px] font-medium flex items-start gap-2 ${
                        actionBanner.ok
                          ? "bg-[#ECFDF5] text-[#059669]"
                          : "bg-[#FEF2F2] text-[#DC2626]"
                      }`}
                    >
                      {actionBanner.ok ? (
                        <CheckCircle2 size={14.5} className="shrink-0 mt-0.5" />
                      ) : (
                        <AlertTriangle size={14.5} className="shrink-0 mt-0.5" />
                      )}
                      <span className="break-all leading-relaxed">
                        {actionBanner.message}
                      </span>
                    </div>
                  )}

                </div>

                {/* Restriction Notice */}
                {drawerAgent.automationPolicy === "restricted" &&
                  drawerAgent.automationNote && (
                    <div className="rounded-[10px] bg-[#FFFBEB] border border-[#FDE68A] px-3.5 py-2.5 text-[12px] text-[#92400E] flex items-start gap-2">
                      <ShieldAlert
                        size={14}
                        className="shrink-0 mt-0.5 text-[#D97706]"
                      />
                      <span className="leading-relaxed">
                        {drawerAgent.automationNote}
                      </span>
                    </div>
                  )}
              </>
            ) : (
              /* Tab 2: Advanced Launch Config & Environment Variables */
              <>
                {drawerAgent.custom && (
                  <div className="space-y-3 pb-4 border-b border-slate-900/[0.06]">
                    <h4 className="text-[12px] font-semibold uppercase tracking-wide text-[#71717A]">
                      自定义 Agent 信息
                    </h4>
                    <label className="block space-y-1">
                      <span className="text-[12px] font-medium text-[#3F3F46]">
                        显示名称
                      </span>
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="w-full h-[36px] px-3 rounded-[9px] border border-slate-900/[0.1] bg-[#FAFAFA] text-[13px] text-[#141518] focus:bg-white focus:outline-none focus:border-[#3B82F6]"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2.5">
                      <label className="block space-y-1">
                        <span className="text-[12px] font-medium text-[#3F3F46]">
                          厂商
                        </span>
                        <input
                          type="text"
                          value={editVendor}
                          onChange={(e) => setEditVendor(e.target.value)}
                          className="w-full h-[36px] px-3 rounded-[9px] border border-slate-900/[0.1] bg-[#FAFAFA] text-[13px] text-[#141518] focus:bg-white focus:outline-none focus:border-[#3B82F6]"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[12px] font-medium text-[#3F3F46]">
                          文档链接
                        </span>
                        <input
                          type="url"
                          value={editUrl}
                          onChange={(e) => setEditUrl(e.target.value)}
                          className="w-full h-[36px] px-3 rounded-[9px] border border-slate-900/[0.1] bg-[#FAFAFA] text-[12px] text-[#141518] focus:bg-white focus:outline-none focus:border-[#3B82F6]"
                        />
                      </label>
                    </div>
                  </div>
                )}

                {/* Launch Command & Args */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-[12px] font-semibold uppercase tracking-wide text-[#71717A]">
                      启动命令与参数
                    </h4>
                    {!drawerAgent.custom && (
                      <button
                        type="button"
                        disabled={savingConfig}
                        onClick={() => void handleResetPreset(drawerAgent)}
                        className="inline-flex items-center gap-1 text-[12px] font-medium text-[#71717A] hover:text-[#2563EB] transition"
                      >
                        <RotateCcw size={12.5} />
                        <span>恢复默认</span>
                      </button>
                    )}
                  </div>

                  <label className="block space-y-1">
                    <span className="text-[12px] font-medium text-[#3F3F46]">
                      {t("agents.commandLabel")}
                    </span>
                    <input
                      type="text"
                      name="agent-command"
                      autoComplete="off"
                      spellCheck={false}
                      value={editCmd}
                      onChange={(e) => setEditCmd(e.target.value)}
                      className="w-full h-[36px] px-3 rounded-[9px] border border-slate-900/[0.1] bg-[#FAFAFA] font-mono text-[13px] text-[#141518] focus:bg-white focus:outline-none focus:border-[#3B82F6]"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[12px] font-medium text-[#3F3F46]">
                      {t("agents.argsLabel")}（支持引号包裹含空格路径）
                    </span>
                    <textarea
                      rows={2}
                      name="agent-arguments"
                      autoComplete="off"
                      spellCheck={false}
                      value={editArgs}
                      onChange={(e) => setEditArgs(e.target.value)}
                      className="w-full px-3 py-2 rounded-[9px] border border-slate-900/[0.1] bg-[#FAFAFA] font-mono text-[12px] leading-relaxed text-[#141518] resize-none focus:bg-white focus:outline-none focus:border-[#3B82F6]"
                    />
                  </label>
                </div>

                {/* Environment Variables (e.g. HTTP_PROXY / HTTPS_PROXY) */}
                <div className="pt-4 border-t border-slate-900/[0.06] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-[12px] font-semibold uppercase tracking-wide text-[#71717A]">
                      环境变量
                    </h4>
                    <button
                      type="button"
                      onClick={() => setAddingEnv((v) => !v)}
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-[#2563EB] hover:text-[#1D4ED8]"
                    >
                      <Plus size={13} />
                      <span>添加环境变量</span>
                    </button>
                  </div>

                  {drawerCustomEnvEntries.length === 0 && !addingEnv ? (
                    <p className="text-[12px] text-[#71717A]">
                      按需添加启动环境变量（例如 HTTP_PROXY、HTTPS_PROXY 等代理配置）。
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {drawerCustomEnvEntries.map((entry) => (
                        <div key={entry.key} className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-mono font-medium text-[#3F3F46] truncate">
                              {entry.label}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <EnvSourceBadge source={entry.source} />
                              <button
                                type="button"
                                onClick={() => {
                                  if (entry.source === "session") {
                                    void handleClearSecret(entry.key);
                                  } else {
                                    setExtraEnvKeys((prev) =>
                                      prev.filter((k) => k !== entry.key)
                                    );
                                    setSecretValues((prev) => {
                                      const next = { ...prev };
                                      delete next[entry.key];
                                      return next;
                                    });
                                  }
                                }}
                                className="text-[12px] text-[#71717A] hover:text-[#DC2626]"
                              >
                                {entry.source === "session" ? "清除" : "移除"}
                              </button>
                            </div>
                          </div>
                          <div className="relative">
                            <input
                              type={
                                entry.secret && !showSecret[entry.key]
                                  ? "password"
                                  : "text"
                              }
                              name={entry.key}
                              autoComplete="off"
                              value={secretValues[entry.key] ?? ""}
                              onChange={(e) =>
                                setSecretValues((prev) => ({
                                  ...prev,
                                  [entry.key]: e.target.value,
                                }))
                              }
                              placeholder={entry.placeholder}
                              className="w-full h-[36px] pl-3 pr-9 rounded-[9px] border border-slate-900/[0.1] bg-[#FAFAFA] font-mono text-[12px] text-[#141518] focus:bg-white focus:outline-none focus:border-[#3B82F6]"
                            />
                            {entry.secret && (
                              <button
                                type="button"
                                onClick={() =>
                                  setShowSecret((prev) => ({
                                    ...prev,
                                    [entry.key]: !prev[entry.key],
                                  }))
                                }
                                aria-label={
                                  showSecret[entry.key] ? "隐藏值" : "显示值"
                                }
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#71717A] hover:text-[#141518]"
                              >
                                {showSecret[entry.key] ? (
                                  <EyeOff size={14} />
                                ) : (
                                  <Eye size={14} />
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {addingEnv && (
                    <div className="rounded-[10px] bg-[#F8FAFC] border border-slate-900/[0.08] p-3 space-y-2">
                      <input
                        type="text"
                        value={newEnvKey}
                        onChange={(e) => setNewEnvKey(e.target.value)}
                        placeholder="变量名（如 HTTPS_PROXY）"
                        className="w-full h-[32px] px-2.5 rounded-[8px] border border-slate-900/[0.1] bg-white font-mono text-[12px] text-[#141518] focus:outline-none focus:border-[#3B82F6]"
                      />
                      <input
                        type="text"
                        value={newEnvValue}
                        onChange={(e) => setNewEnvValue(e.target.value)}
                        placeholder="变量值（如 http://127.0.0.1:7890）"
                        className="w-full h-[32px] px-2.5 rounded-[8px] border border-slate-900/[0.1] bg-white font-mono text-[12px] text-[#141518] focus:outline-none focus:border-[#3B82F6]"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setAddingEnv(false);
                            setNewEnvKey("");
                            setNewEnvValue("");
                          }}
                          className="px-2.5 py-1 rounded-[7px] text-[12px] text-[#71717A] hover:bg-[#E2E8F0]/60"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={handleAddInlineEnv}
                          className="px-3 py-1 rounded-[7px] bg-[#141518] text-white text-[12px] font-medium"
                        >
                          加入列表
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Environment & Diagnostics */}
                <div className="pt-4 border-t border-slate-900/[0.06] space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-[12px] font-semibold uppercase tracking-wide text-[#71717A]">
                      环境与诊断
                    </h4>
                    {drawerAgent.status.lastTestedAt && (
                      <span className="text-[12px] text-[#94A3B8]">
                        上次测试：{formatShortTime(drawerAgent.status.lastTestedAt)}
                      </span>
                    )}
                  </div>

                  <div className="space-y-2.5 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#71717A]">检测状态</span>
                      <span className="font-medium text-[#141518]">
                        {drawerAgent.status.installState === "installed"
                          ? drawerAgent.status.installSource === "managed"
                            ? "已安装（应用托管）"
                            : "本机 CLI 已安装"
                          : "未安装"}
                      </span>
                    </div>

                    {drawerAgent.status.resolvedExecutable && (
                      <div className="space-y-1">
                        <div className="text-[#71717A]">探测路径</div>
                        <div className="flex items-center gap-1.5 rounded-[9px] bg-[#F8FAFC] border border-slate-900/[0.07] px-2.5 py-1.5">
                          <code className="flex-1 text-[12px] font-mono text-[#334155] truncate">
                            {drawerAgent.status.resolvedExecutable}
                          </code>
                          <button
                            type="button"
                            aria-label="复制路径"
                            onClick={() =>
                              void handleCopy(
                                "exec",
                                drawerAgent.status.resolvedExecutable!
                              )
                            }
                            className="p-1 text-[#71717A] hover:text-[#141518] shrink-0"
                          >
                            {copiedKey === "exec" ? (
                              <Check size={13} className="text-[#059669]" />
                            ) : (
                              <Copy size={13} />
                            )}
                          </button>
                        </div>
                      </div>
                    )}

                    {drawerAgent.installCommandHint && (
                      <div className="space-y-1">
                        <div className="text-[#71717A]">安装 / 运行参考</div>
                        <div className="flex items-center gap-1.5 rounded-[9px] bg-[#F8FAFC] border border-slate-900/[0.07] px-2.5 py-1.5">
                          <code className="flex-1 text-[12px] font-mono text-[#334155] truncate">
                            {drawerAgent.installCommandHint}
                          </code>
                          <button
                            type="button"
                            aria-label="复制安装命令"
                            onClick={() =>
                              void handleCopy(
                                "install",
                                drawerAgent.installCommandHint!
                              )
                            }
                            className="p-1 text-[#71717A] hover:text-[#141518] shrink-0"
                          >
                            {copiedKey === "install" ? (
                              <Check size={13} className="text-[#059669]" />
                            ) : (
                              <Copy size={13} />
                            )}
                          </button>
                        </div>
                      </div>
                    )}

                    {drawerAgent.supportsLoadSession && (
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <span className="text-[#71717A]">会话能力</span>
                        <span className="px-2 py-0.5 rounded-md bg-[#EEF4FF] text-[#2563EB] text-[12px] font-medium">
                          支持断点续聊
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Action feedback banner */}
                {actionBanner && (
                  <div
                    role="status"
                    className={`rounded-[10px] px-3.5 py-2.5 text-[12px] font-medium flex items-start gap-2 ${
                      actionBanner.ok
                        ? "bg-[#ECFDF5] text-[#059669]"
                        : "bg-[#FEF2F2] text-[#DC2626]"
                    }`}
                  >
                    {actionBanner.ok ? (
                      <CheckCircle2 size={14.5} className="shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle size={14.5} className="shrink-0 mt-0.5" />
                    )}
                    <span className="break-all leading-relaxed">
                      {actionBanner.message}
                    </span>
                  </div>
                )}

                {/* Uninstall Managed Agent */}
                {!drawerAgent.custom &&
                  drawerAgent.status.installSource === "managed" && (
                    <div className="pt-4 border-t border-slate-900/[0.06]">
                      {!confirmUninstall ? (
                        <button
                          type="button"
                          onClick={() => setConfirmUninstall(true)}
                          className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#DC2626] hover:text-[#B91C1C]"
                        >
                          <Trash2 size={13.5} />
                          <span>卸载应用托管版本</span>
                        </button>
                      ) : (
                        <div className="rounded-[10px] bg-[#FEF2F2] border border-[#FECACA] p-3 flex items-center justify-between gap-2">
                          <span className="text-[12px] text-[#991B1B] font-medium">
                            确认卸载托管安装包？
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setConfirmUninstall(false)}
                              className="px-2.5 py-1 rounded-md text-[12px] text-[#71717A] hover:bg-white"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={uninstallingId === drawerAgent.id}
                              onClick={() =>
                                void handleUninstallManaged(drawerAgent)
                              }
                              className="px-3 py-1 rounded-md bg-[#DC2626] text-white text-[12px] font-semibold hover:bg-[#B91C1C] disabled:opacity-60"
                            >
                              {uninstallingId === drawerAgent.id
                                ? "卸载中..."
                                : "确认卸载"}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                {/* Delete Custom Agent */}
                {drawerAgent.custom && (
                  <div className="pt-4 border-t border-slate-900/[0.06]">
                    {!confirmDelete ? (
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(true)}
                        className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#DC2626] hover:text-[#B91C1C]"
                      >
                        <Trash2 size={13.5} />
                        <span>删除此自定义 Agent</span>
                      </button>
                    ) : (
                      <div className="rounded-[10px] bg-[#FEF2F2] border border-[#FECACA] p-3 flex items-center justify-between gap-2">
                        <span className="text-[12px] text-[#991B1B] font-medium">
                          确认永久删除？
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmDelete(false)}
                            className="px-2.5 py-1 rounded-md text-[12px] text-[#71717A] hover:bg-white"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={savingConfig}
                            onClick={() => void handleDeleteCustom(drawerAgent)}
                            className="px-3 py-1 rounded-md bg-[#DC2626] text-white text-[12px] font-semibold hover:bg-[#B91C1C]"
                          >
                            确认删除
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Sticky Drawer Footer (Advanced Tab) */}
          {drawerTab === "advanced" && (
            <div className="shrink-0 px-6 py-3.5 border-t border-slate-900/[0.07] bg-[#FAFAFA] grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={savingConfig}
                onClick={() => void handleSaveConfig()}
                className="ct-btn-secondary h-[40px] text-[14px] font-medium disabled:opacity-50"
              >
                {savingConfig ? "保存中..." : t("agents.saveConfig")}
              </button>
              <button
                type="button"
                disabled={savingConfig || testingId === drawerAgent.id}
                onClick={() => void handleTestConnection(drawerAgent, true)}
                className="ct-btn-primary h-[40px] text-[14px] font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {testingId === drawerAgent.id && (
                  <Loader2 size={14} className="animate-spin" />
                )}
                <span>保存并测试连接</span>
              </button>
            </div>
          )}
        </aside>
      )}

      {/* Custom ACP Agent Registration Modal */}
      {customModalOpen && (
        <Modal
          open={customModalOpen}
          onOpenChange={setCustomModalOpen}
          title={t("agents.addCustom")}
        >
          <div className="w-full p-6 space-y-4 text-[14px]">
            <div className="flex items-center justify-between">
              <h3 className="text-[17px] font-bold text-[#141518]">
                {t("agents.addCustom")}
              </h3>
              <button
                type="button"
                onClick={() => setCustomModalOpen(false)}
                aria-label="Close"
                className="p-1.5 rounded-lg hover:bg-[#F3F4F6] text-[#71717A]"
              >
                <X size={16} />
              </button>
            </div>
            <p className="text-[13px] text-[#71717A] leading-relaxed">
              注册任意支持 ACP v1 stdio 的本地 Coding Agent；仅在用户明确触发连接或任务时启动。
            </p>

            {customError && (
              <div className="rounded-[9px] bg-[#FEF2F2] text-[#DC2626] px-3 py-2 text-[12px] font-medium flex items-center gap-2">
                <AlertTriangle size={14} className="shrink-0" />
                <span>{customError}</span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[12px] font-medium text-[#3F3F46]">
                  Agent ID（唯一标识）*
                </span>
                <input
                  type="text"
                  value={customId}
                  onChange={(e) => setCustomId(e.target.value)}
                  placeholder="my-local-acp"
                  className="w-full h-[36px] px-3 rounded-[9px] border border-slate-900/[0.12] font-mono text-[13px]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[12px] font-medium text-[#3F3F46]">
                  显示名称 *
                </span>
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="My ACP Coding Agent"
                  className="w-full h-[36px] px-3 rounded-[9px] border border-slate-900/[0.12] text-[13px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[12px] font-medium text-[#3F3F46]">
                  厂商 / 来源
                </span>
                <input
                  type="text"
                  value={customVendor}
                  onChange={(e) => setCustomVendor(e.target.value)}
                  placeholder="Custom"
                  className="w-full h-[36px] px-3 rounded-[9px] border border-slate-900/[0.12] text-[13px]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[12px] font-medium text-[#3F3F46]">
                  官方文档链接
                </span>
                <input
                  type="url"
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  placeholder="https://agentclientprotocol.com"
                  className="w-full h-[36px] px-3 rounded-[9px] border border-slate-900/[0.12] text-[12px]"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-[#3F3F46]">
                启动命令 *
              </span>
              <input
                type="text"
                value={customCmd}
                onChange={(e) => setCustomCmd(e.target.value)}
                placeholder="bun / node / my-agent-cli"
                className="w-full h-[36px] px-3 rounded-[9px] border border-slate-900/[0.12] font-mono text-[13px]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-[#3F3F46]">
                启动参数（支持引号）
              </span>
              <input
                type="text"
                value={customArgs}
                onChange={(e) => setCustomArgs(e.target.value)}
                placeholder="--acp"
                className="w-full h-[36px] px-3 rounded-[9px] border border-slate-900/[0.12] font-mono text-[13px]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-[#3F3F46]">
                简介（可选）
              </span>
              <input
                type="text"
                value={customDesc}
                onChange={(e) => setCustomDesc(e.target.value)}
                placeholder="一句话描述该 Agent 的用途或鉴权方式"
                className="w-full h-[36px] px-3 rounded-[9px] border border-slate-900/[0.12] text-[13px]"
              />
            </label>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setCustomModalOpen(false)}
                className="ct-btn-secondary h-[40px] px-4 font-medium"
              >
                取消
              </button>
              <button
                type="button"
                disabled={creatingCustom}
                onClick={() => void handleAddCustom()}
                className="ct-btn-primary h-[40px] px-5 font-semibold disabled:opacity-50"
              >
                {creatingCustom ? "添加中..." : "保存并添加"}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

const EnvSourceBadge: React.FC<{ source: AgentEnvSource }> = ({ source }) => {
  if (source === "session") {
    return (
      <span className="px-2 py-0.5 rounded-full bg-[#EEF4FF] text-[#2563EB] text-[11px] font-medium">
        本地已存
      </span>
    );
  }
  if (source === "system") {
    return (
      <span className="px-2 py-0.5 rounded-full bg-[#ECFDF5] text-[#059669] text-[11px] font-medium">
        系统环境变量
      </span>
    );
  }
  return (
    <span className="px-2 py-0.5 rounded-full bg-[#F1F5F9] text-[#71717A] text-[11px] font-medium">
      未设置
    </span>
  );
};
