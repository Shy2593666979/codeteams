import type {
  ConversationSessionState,
  SessionConfigOptionInfo,
  SessionModeOptionInfo,
} from "@codeteams/shared";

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
      label: "默认审批",
      description:
        agentId === "codebuddy-code"
          ? "首次使用各类工具修改或执行前弹窗确认"
          : "修改文件或执行命令前先询问你的确认",
      tier: "safe",
    };
  }

  if (normId === "read-only" || normId === "readonly") {
    return {
      label: "只读模式",
      description: "仅允许查看与分析，修改文件或联网前需审批",
      tier: "plan",
    };
  }

  if (normId === "plan") {
    return {
      label: "规划模式",
      description: "先梳理方案与实现计划，不直接修改文件或执行命令",
      tier: "plan",
    };
  }

  if (normId === "accept-edits" || normId === "acceptedits") {
    return {
      label: "自动接受编辑",
      description: "自动放行工作区内的文件修改，终端命令仍需确认",
      tier: "balanced",
    };
  }

  if (normId === "workspace-write") {
    return {
      label: "工作区可写",
      description: "可直接编辑工作区文件，写外部路径或联网前需审批",
      tier: "balanced",
    };
  }

  if (normId === "agent") {
    return {
      label: "自动审查",
      description: "自动放行安全操作，仅在检测到潜在风险时请求确认",
      tier: "balanced",
    };
  }

  if (normId === "auto") {
    if (agentId === "claude-code") {
      return {
        label: "智能审批",
        description: "由 Claude 自动判断权限决策，高风险操作前询问",
        tier: "balanced",
      };
    }
    if (agentId === "codebuddy-code") {
      return {
        label: "AI 自动审查",
        description: "由 AI 审查器自动评估风险，拦截不安全操作而不中断流程",
        tier: "balanced",
      };
    }
    if (agentId === "antigravity") {
      return {
        label: "自动模式",
        description: "自动放行文件编辑与安全命令，不可逆操作前询问",
        tier: "balanced",
      };
    }
    return {
      label: "自动审批",
      description: "自动放行常规操作，高风险操作前请求确认",
      tier: "balanced",
    };
  }

  if (normId === "dont-ask" || normId === "dontask") {
    return {
      label: "静默限制",
      description: "不弹出审批窗口，仅执行已授权和安全只读操作，其余直接拒绝",
      tier: "safe",
    };
  }

  if (normId === "bypass-permissions" || normId === "bypasspermissions") {
    return {
      label: "跳过审批",
      description: "跳过常规权限确认提示，直接执行编辑与命令",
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
      label: "完全权限",
      description: "跳过所有权限检查，无限制访问本机文件、命令与网络",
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
  if (cat === "model" || id === "model") return "模型";
  if (cat === "thought_level" || /effort|thought|reason/.test(id)) return "思考程度";
  if (cat === "mode" || id === "mode") return "权限与审批模式";
  if (cat === "sandbox" || id === "sandbox") return "运行环境";
  if (cat === "collaboration_mode" || id === "collaboration_mode") return "协作方式";
  if (cat === "speed" || id === "fast-mode") return "响应速度";
  if (id === "ultracode") return "高级工作流";
  if (id === "multitask") return "多任务协同";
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
        label: "沙箱隔离",
        description: "终端命令运行在隔离沙箱内，访问宿主机需提权",
      };
    }
    if (v === "false") {
      return {
        label: "本机环境",
        description: "直接以当前用户权限在本机执行命令",
      };
    }
  }

  if (cat === "collaboration_mode" || id === "collaboration_mode") {
    if (v === "default") {
      return {
        label: "直接执行",
        description: "按当前权限策略正常对话并直接推进任务",
      };
    }
    if (v === "plan") {
      return {
        label: "先规划再改",
        description: "修改代码前先输出执行计划并与你确认",
      };
    }
  }

  if (cat === "thought_level" || /effort|thought|reason/.test(id)) {
    const map: Record<string, { label: string; description: string }> = {
      default: { label: "默认", description: "使用模型默认思考深度" },
      enabled: { label: "开启（默认）", description: "使用模型默认深度思考" },
      off: { label: "关闭", description: "关闭深度思考以最快速度响应" },
      minimal: { label: "极速", description: "极简思考，响应最快" },
      low: { label: "低", description: "轻量推理，响应更快" },
      medium: { label: "中", description: "兼顾响应速度与推理深度" },
      high: { label: "高", description: "更深度的推理，适合复杂问题" },
      xhigh: { label: "极高", description: "超深度推理，适合高难度任务" },
      max: { label: "最高", description: "最大推理深度，攻克最难问题" },
      ultra: { label: "极致", description: "最高推理深度并自动拆分任务" },
    };
    if (map[v]) return map[v]!;
  }

  if (cat === "speed" || id === "fast-mode") {
    if (v === "off") return { label: "标准速度", description: "默认速度与常规额度消耗" };
    if (v === "on") return { label: "极速模式", description: "约 1.5 倍输出速度，额度消耗增加" };
  }

  if (id === "ultracode") {
    if (v === "off") return { label: "关闭", description: "常规单步响应" };
    if (v === "on") return { label: "开启", description: "对每个任务启用动态增强工作流" };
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
      tags.push("先规划");
    } else if ((cat === "sandbox" || id === "sandbox") && val === "true") {
      tags.push("沙箱");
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
    return { text: "免费", isFree: true };
  }
  const match =
    trimmed.match(/^x?\s*(\d+(?:\.\d+)?)\s*x?\s*credits?$/i) ??
    trimmed.match(/^x(\d+(?:\.\d+)?)$/i) ??
    trimmed.match(/^(\d+(?:\.\d+)?)x$/i);
  if (!match) return null;
  const num = Number.parseFloat(match[1]!);
  if (!Number.isFinite(num)) return null;
  if (num === 0) {
    return { text: "免费", isFree: true };
  }
  const cleanNum = Number(num.toFixed(2)).toString();
  return { text: `${cleanNum}x`, isFree: false };
}
