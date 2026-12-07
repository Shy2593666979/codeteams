import type {
  ConversationSessionState,
  SessionConfigOptionInfo,
  SessionModeOptionInfo,
} from "@codeteams/shared";
import { tr } from "./i18n";

export type PermissionRiskTier = "plan" | "safe" | "balanced" | "danger";

export interface LocalizedApprovalDisplay {
  label: string;
  description: string;
  tier: PermissionRiskTier;
}

export type PrimaryApprovalControl =
  | {
      kind: "config";
      option: SessionConfigOptionInfo;
    }
  | {
      kind: "modes";
      currentModeId: string;
      availableModes: SessionModeOptionInfo[];
    };

export interface SplitSessionControls {
  primaryApproval: PrimaryApprovalControl | null;
  extraApprovalOptions: SessionConfigOptionInfo[];
  modelOptions: SessionConfigOptionInfo[];
}

export function isPrimaryModeConfigOption(opt: SessionConfigOptionInfo): boolean {
  const cat = (opt.category ?? "").toLowerCase();
  const id = opt.id.toLowerCase();
  return (cat === "mode" || id === "mode") && opt.type === "select";
}

export function isApprovalConfigOption(opt: SessionConfigOptionInfo): boolean {
  if (isPrimaryModeConfigOption(opt)) return true;
  const cat = (opt.category ?? "").toLowerCase();
  const id = opt.id.toLowerCase();
  return (
    cat === "sandbox" ||
    cat === "collaboration_mode" ||
    /^(sandbox|collaboration_mode|approval|permission|security|trust)/i.test(cat) ||
    /^(sandbox|collaboration_mode|approval|permission|security|trust)/i.test(id)
  );
}

export function splitSessionControls(
  sessionState: ConversationSessionState | null
): SplitSessionControls {
  const configOptions = sessionState?.configOptions ?? [];
  const modes = sessionState?.modes ?? null;

  const primaryModeOpt = configOptions.find(isPrimaryModeConfigOption) ?? null;
  const primaryApproval: PrimaryApprovalControl | null = primaryModeOpt
    ? { kind: "config", option: primaryModeOpt }
    : modes && modes.availableModes.length > 0
      ? {
          kind: "modes",
          currentModeId: modes.currentModeId,
          availableModes: modes.availableModes,
        }
      : null;

  const extraApprovalOptions: SessionConfigOptionInfo[] = [];
  const modelOptions: SessionConfigOptionInfo[] = [];

  for (const opt of configOptions) {
    if (primaryModeOpt && opt.id === primaryModeOpt.id) continue;
    if (isApprovalConfigOption(opt)) {
      extraApprovalOptions.push(opt);
    } else {
      modelOptions.push(opt);
    }
  }

  return {
    primaryApproval,
    extraApprovalOptions,
    modelOptions,
  };
}

export function classifyApprovalRiskTier(
  modeId: string,
  rawName?: string
): PermissionRiskTier {
  const key = `${modeId} ${rawName ?? ""}`.toLowerCase();
  if (/bypass|yolo|full.?access|fullaccess|danger|unrestricted|allow.?all/.test(key)) {
    return "danger";
  }
  if (/\bplan\b|read.?only|readonly/.test(key)) {
    return "plan";
  }
  if (/accept.?edit|workspace.?write|\bauto\b|\bagent\b|auto.?review/.test(key)) {
    return "balanced";
  }
  return "safe";
}

export function formatApprovalOptionDisplay(
  agentId: string,
  modeId: string,
  rawName: string,
  rawDescription?: string | null
): LocalizedApprovalDisplay {
  const normId = modeId.toLowerCase().replace(/[\s_]+/g, "-");
  const tier = classifyApprovalRiskTier(modeId, rawName);

  // Per-agent & cross-agent well-known mode localizations
  if (normId === "default" || normId === "manual" || normId === "ask") {
    return {
      label: tr("默认审批", "Default Approval"),
      description:
        agentId === "codebuddy-code"
          ? tr("首次使用各类工具修改或执行前弹窗确认", "Prompt for confirmation before first use of tools that edit or execute")
          : tr("修改文件或执行命令前先询问你的确认", "Ask for confirmation before editing files or running commands"),
      tier: "safe",
    };
  }

  if (normId === "read-only" || normId === "readonly") {
    return {
      label: tr("只读模式", "Read-Only"),
      description: tr("仅允许查看与分析，修改文件或联网前需审批", "View and analyze only; approval required before editing files or accessing the network"),
      tier: "plan",
    };
  }

  if (normId === "plan") {
    return {
      label: tr("规划模式", "Plan Mode"),
      description: tr("先梳理方案与实现计划，不直接修改文件或执行命令", "Draft a plan first without directly editing files or running commands"),
      tier: "plan",
    };
  }

  if (normId === "accept-edits" || normId === "acceptedits") {
    return {
      label: tr("自动接受编辑", "Auto-Accept Edits"),
      description: tr("自动放行工作区内的文件修改，终端命令仍需确认", "Auto-approve file edits in the workspace; terminal commands still require confirmation"),
      tier: "balanced",
    };
  }

  if (normId === "workspace-write") {
    return {
      label: tr("工作区可写", "Workspace Write"),
      description: tr("可直接编辑工作区文件，写外部路径或联网前需审批", "Edit workspace files directly; approval required for external paths or network access"),
      tier: "balanced",
    };
  }

  if (normId === "agent") {
    return {
      label: tr("自动审查", "Auto Review"),
      description: tr("自动放行安全操作，仅在检测到潜在风险时请求确认", "Auto-approve safe actions and only ask when potential risks are detected"),
      tier: "balanced",
    };
  }

  if (normId === "auto") {
    if (agentId === "claude-code") {
      return {
        label: tr("智能审批", "Smart Approval"),
        description: tr("由 Claude 自动判断权限决策，高风险操作前询问", "Let Claude decide permissions automatically and ask before high-risk actions"),
        tier: "balanced",
      };
    }
    if (agentId === "codebuddy-code") {
      return {
        label: tr("AI 自动审查", "AI Auto Review"),
        description: tr("由 AI 审查器自动评估风险，拦截不安全操作而不中断流程", "Evaluate risk automatically with an AI reviewer and block unsafe actions without interrupting"),
        tier: "balanced",
      };
    }
    if (agentId === "antigravity") {
      return {
        label: tr("自动模式", "Auto Mode"),
        description: tr("自动放行文件编辑与安全命令，不可逆操作前询问", "Auto-approve file edits and safe commands; ask before irreversible actions"),
        tier: "balanced",
      };
    }
    return {
      label: tr("自动审批", "Auto Approval"),
      description: tr("自动放行常规操作，高风险操作前请求确认", "Auto-approve routine actions and ask before high-risk operations"),
      tier: "balanced",
    };
  }

  if (normId === "dont-ask" || normId === "dontask") {
    return {
      label: tr("静默限制", "Don't Ask"),
      description: tr("不弹出审批窗口，仅执行已授权和安全只读操作，其余直接拒绝", "Never prompt; allow only pre-authorized and safe read-only actions, denying others"),
      tier: "safe",
    };
  }

  if (normId === "bypass-permissions" || normId === "bypasspermissions") {
    return {
      label: tr("跳过审批", "Bypass Permissions"),
      description: tr("跳过常规权限确认提示，直接执行编辑与命令", "Skip routine permission prompts and execute edits and commands directly"),
      tier: "danger",
    };
  }

  if (
    normId === "agent-full-access" ||
    normId === "full-access" ||
    normId === "fullaccess" ||
    normId === "yolo" ||
    normId === "full-auto"
  ) {
    return {
      label: tr("完全权限", "Full Access"),
      description: tr("跳过所有权限检查，无限制访问本机文件、命令与网络", "Skip all permission checks with unrestricted access to local files, commands, and network"),
      tier: "danger",
    };
  }

  return {
    label: rawName || modeId,
    description: rawDescription ?? "",
    tier,
  };
}

export function formatConfigOptionGroupTitle(opt: SessionConfigOptionInfo): string {
  const cat = (opt.category ?? "").toLowerCase();
  const id = opt.id.toLowerCase();
  if (cat === "model" || id === "model") return tr("模型", "Model");
  if (cat === "thought_level" || /effort|thought|reason/.test(id)) return tr("思考程度", "Reasoning Effort");
  if (cat === "mode" || id === "mode") return tr("权限与审批模式", "Permissions & Approval");
  if (cat === "sandbox" || id === "sandbox") return tr("运行环境", "Environment");
  if (cat === "collaboration_mode" || id === "collaboration_mode") return tr("协作方式", "Collaboration Mode");
  if (cat === "speed" || id === "fast-mode") return tr("响应速度", "Response Speed");
  if (id === "ultracode") return tr("高级工作流", "Advanced Workflow");
  if (id === "multitask") return tr("多任务协同", "Multitasking");
  return opt.name;
}

export function formatConfigChoiceDisplay(
  opt: SessionConfigOptionInfo,
  value: string,
  rawName: string,
  rawDescription?: string | null
): { label: string; description: string } {
  const cat = (opt.category ?? "").toLowerCase();
  const id = opt.id.toLowerCase();
  const v = value.toLowerCase();

  if (cat === "sandbox" || id === "sandbox") {
    if (v === "true") {
      return {
        label: tr("沙箱隔离", "Sandboxed"),
        description: tr("终端命令运行在隔离沙箱内，访问宿主机需提权", "Run terminal commands inside an isolated sandbox; host access requires elevation"),
      };
    }
    if (v === "false") {
      return {
        label: tr("本机环境", "Host Environment"),
        description: tr("直接以当前用户权限在本机执行命令", "Run commands directly on the host with current user permissions"),
      };
    }
  }

  if (cat === "collaboration_mode" || id === "collaboration_mode") {
    if (v === "default") {
      return {
        label: tr("直接执行", "Direct Execution"),
        description: tr("按当前权限策略正常对话并直接推进任务", "Chat normally and proceed directly under the current permission policy"),
      };
    }
    if (v === "plan") {
      return {
        label: tr("先规划再改", "Plan First"),
        description: tr("修改代码前先输出执行计划并与你确认", "Output an execution plan and confirm with you before editing code"),
      };
    }
  }

  if (cat === "thought_level" || /effort|thought|reason/.test(id)) {
    const map: Record<string, { label: string; description: string }> = {
      default: { label: tr("默认", "Default"), description: tr("使用模型默认思考深度", "Use the model's default reasoning depth") },
      enabled: { label: tr("开启（默认）", "On (Default)"), description: tr("使用模型默认深度思考", "Use the model's default deep reasoning") },
      off: { label: tr("关闭", "Off"), description: tr("关闭深度思考以最快速度响应", "Disable deep reasoning for fastest responses") },
      minimal: { label: tr("极速", "Minimal"), description: tr("极简思考，响应最快", "Minimal reasoning for the fastest response") },
      low: { label: tr("低", "Low"), description: tr("轻量推理，响应更快", "Light reasoning for quicker responses") },
      medium: { label: tr("中", "Medium"), description: tr("兼顾响应速度与推理深度", "Balanced speed and reasoning depth") },
      high: { label: tr("高", "High"), description: tr("更深度的推理，适合复杂问题", "Deeper reasoning for complex problems") },
      xhigh: { label: tr("极高", "Extra High"), description: tr("超深度推理，适合高难度任务", "Very deep reasoning for hard tasks") },
      max: { label: tr("最高", "Max"), description: tr("最大推理深度，攻克最难问题", "Maximum reasoning depth for the toughest problems") },
      ultra: { label: tr("极致", "Ultra"), description: tr("最高推理深度并自动拆分任务", "Maximum reasoning depth with automatic task breakdown") },
    };
    if (map[v]) return map[v]!;
  }

  if (cat === "speed" || id === "fast-mode") {
    if (v === "off") return { label: tr("标准速度", "Standard Speed"), description: tr("默认速度与常规额度消耗", "Default speed and standard usage") };
    if (v === "on") return { label: tr("极速模式", "Fast Mode"), description: tr("约 1.5 倍输出速度，额度消耗增加", "About 1.5x output speed with higher usage") };
  }

  if (id === "ultracode") {
    if (v === "off") return { label: tr("关闭", "Off"), description: tr("常规单步响应", "Standard single-step response") };
    if (v === "on") return { label: tr("开启", "On"), description: tr("对每个任务启用动态增强工作流", "Enable dynamic enhanced workflow for each task") };
  }

  return {
    label: rawName || value,
    description: rawDescription ?? "",
  };
}

export function getApprovalTriggerBadgeSuffix(
  extraOptions: SessionConfigOptionInfo[]
): string {
  const tags: string[] = [];
  for (const opt of extraOptions) {
    const cat = (opt.category ?? "").toLowerCase();
    const id = opt.id.toLowerCase();
    const val = String(opt.currentValue ?? "").toLowerCase();
    if ((cat === "collaboration_mode" || id === "collaboration_mode") && val === "plan") {
      tags.push(tr("先规划", "Plan"));
    } else if ((cat === "sandbox" || id === "sandbox") && val === "true") {
      tags.push(tr("沙箱", "Sandbox"));
    }
  }
  return tags.join(" · ");
}

/**
 * Extracts a compact credit/multiplier subtitle (e.g. WorkBuddy's `"x0.29 credits"`,
 * `"x0.00 credits"`) from an ACP model option description, while ignoring verbose
 * prose descriptions from other agents.
 */
export function formatModelCreditSubtitle(
  description?: string | null
): { text: string; isFree: boolean } | null {
  if (!description) return null;
  const trimmed = description.trim();
  if (!trimmed) return null;
  if (/^free$/i.test(trimmed)) {
    return { text: tr("免费", "Free"), isFree: true };
  }
  const match =
    trimmed.match(/^x?\s*(\d+(?:\.\d+)?)\s*x?\s*credits?$/i) ??
    trimmed.match(/^x(\d+(?:\.\d+)?)$/i) ??
    trimmed.match(/^(\d+(?:\.\d+)?)x$/i);
  if (!match) return null;
  const num = Number.parseFloat(match[1]!);
  if (!Number.isFinite(num)) return null;
  if (num === 0) {
    return { text: tr("免费", "Free"), isFree: true };
  }
  const cleanNum = Number(num.toFixed(2)).toString();
  return { text: `${cleanNum}x`, isFree: false };
}
