<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/images/logo-light.svg" />
  <img src="./docs/images/logo-light.svg" alt="CodeTeams Logo" width="76" height="76" />
</picture>

# CodeTeams

**Your agents. Your team. Your workflow.**

一个开源、本地优先的 AI Coding Agent 协作桌面工作台。  
基于标准 **Agent Client Protocol（ACP v1 / stdio）**，将本机多个 Coding Agent 统一接入同一工作区，支持单 Agent 深度开发、跨 Agent 增量接力与多 Agent 团队协同交付。

[![ACP v1](https://img.shields.io/badge/Protocol-ACP%20v1-18181B?style=flat-square)](https://agentclientprotocol.com)
[![Core](https://img.shields.io/badge/Core-Bun%20%2B%20SQLite-27272A?style=flat-square)](https://bun.sh)
[![Desktop](https://img.shields.io/badge/Desktop-Electron%20%2B%20React%2019-3F3F46?style=flat-square)](https://www.electronjs.org)
[![Theme](https://img.shields.io/badge/Theme-Light%20%26%20Obsidian%20Dark-52525B?style=flat-square)](#浅色与黑曜石暗黑双主题)
[![i18n](https://img.shields.io/badge/i18n-中文%20%2F%20English-71717A?style=flat-square)](#核心特性)
[![License](https://img.shields.io/badge/License-MIT-10B981?style=flat-square)](#license)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/screenshot-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/images/screenshot-home.png" />
  <img src="./docs/images/screenshot-home.png" alt="CodeTeams 主工作台" width="96%" />
</picture>

<sub>自动适配 GitHub 浅色 / 暗黑主题 · 极简黑白灰工业设计 · 多标签页对话与工作区联动</sub>

</div>

---

## 核心特性

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>多 Agent 团队协作内核</h3>
      <ul>
        <li><strong>负责人自主决策</strong>：团队模式下由 Leader 根据语义自主判断直接回复或拆解 DAG 分工，不再用僵硬规则误触重型流程。</li>
        <li><strong>并行隔离与独立复核</strong>：多写任务自动分配独立 Git Worktree、写入范围审计（Write Scope）与只读独立审查，不通过自动定向返工。</li>
        <li><strong>实时协作流视图</strong>：对话右侧同步呈现任务依赖图（DAG）、进度条与节点执行详情，一目了然。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>单对话多 Agent 流畅工作台</h3>
      <ul>
        <li><strong>无感跨 Agent 接力</strong>：同一会话中随时切换不同 Agent，基于增量上下文与工作态自动交接，亦可导入本机 CLI 历史会话。</li>
        <li><strong>原生级桌面体验</strong>：Chrome 风格多标签页、<code>@</code> 引用团队 / Agent / 项目文件、<code>/</code> 斜杠命令、Mermaid 图表与 Windows 语音键入。</li>
        <li><strong>工作区一体化</strong>：右侧抽屉集成文件树、代码 Diff 审阅、内置终端、产物列表与团队协作图。</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>20 个内置 Coding Agents</h3>
      <ul>
        <li><strong>零多余静默下载</strong>：首次启动仅探测本机已安装 CLI，不擅自拉取无关组件。</li>
        <li><strong>14 个主流 Agent 一键托管</strong>：隔离安装与原地版本更新，实时标识 <code>已就绪</code> / <code>待登录</code> / <code>有更新</code>。</li>
        <li><strong>原生能力全适配</strong>：自动适配各 Agent 权限档位、模型列表、思考深度与 OAuth / API Key / 终端鉴权，并支持自定义 ACP v1 Agent。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>本地工具箱 & 安全架构</h3>
      <ul>
        <li><strong>内置自动化工具箱</strong>：支持 WorkBuddy / TRAE 每日自动领积分，内置 <strong>Codex 5 小时额度助手</strong>（定时提前开启窗口 + 额度恢复提醒）。</li>
        <li><strong>完整双主题与双语</strong>：纯净黑白灰浅色 + 黑曜石暗黑模式，全页面支持简体中文 / English 实时切换。</li>
        <li><strong>本地优先 & 严格安全</strong>：独立 Bun Core + <code>bun:sqlite</code>（WAL / 事务迁移 / 在线备份），Electron 启用沙箱、<code>contextIsolation</code> 与路径逃逸拦截。</li>
      </ul>
    </td>
  </tr>
</table>

---

## 界面一览

### 多 Agent 实时团队协作
在对话中直接 `@日常开发团队` 或点名多位成员协作：后端与前端任务并行推进，完成后自动交接给独立只读审查员验收；右侧「协作」标签页实时绘制完整 DAG 流程。

<div align="center">
  <img src="./docs/images/screenshot-collab.png" alt="CodeTeams 多 Agent 团队协作与实时任务图" width="96%" />
</div>

### 浅色与黑曜石暗黑双主题
告别混杂的冷蓝灰，全界面统一采用克制的中性黑白灰色阶，提供 **浅色 / 暗黑 / 跟随系统** 三档切换，代码块、Diff 与工具调用记录均保持高对比度清晰可读。

<div align="center">
  <img src="./docs/images/screenshot-dark.png" alt="CodeTeams 黑曜石暗黑模式" width="96%" />
</div>

### 团队编排工作流画布
既支持开箱即用的 **负责人调度（Lead Dispatch）**，也支持可视化 **固定流程画布（Fixed Flow）**——像组建真实研发团队一样配置成员职责、读写权限与上下游输入交接。

<div align="center">
  <img src="./docs/images/screenshot-workflow.png" alt="CodeTeams 团队工作流编排画布" width="96%" />
</div>

### 极简工具箱 & Codex 额度助手
在一个清爽页面管理日常本地自动化任务：每日定时签到、Codex 五小时窗口剩余额度监测与提前开启调度，所有配置统一收纳于右侧分组抽屉，执行记录一目了然。

<div align="center">
  <img src="./docs/images/screenshot-toolkit.png" alt="CodeTeams 工具箱与 Codex 额度助手" width="96%" />
</div>

### Agents 管理与按需安装
自动识别本机已安装 Agent，清晰呈现就绪与更新状态；「发现更多 Agents」支持主流 CLI 一键安装或直达官网。

<div align="center">
  <img src="./docs/images/screenshot-agents.png" alt="CodeTeams Agents 管理页面" width="96%" />
</div>

---

## 内置支持的 20 个 Coding Agents

<details open>
<summary>查看完整 20 个内置 Agent 列表（支持在 <b>Agents → 添加 Agent</b> 中扩展任意 ACP v1 stdio Agent）</summary>

<br />

| # | Agent | 厂商 / 来源 | 安装方式 | 鉴权方式 |
|---:|---|---|---|---|
| 1 | **Codex** | OpenAI | 应用内一键安装 | ChatGPT 账号登录 / `OPENAI_API_KEY` |
| 2 | **Claude Code** | Anthropic | 应用内一键安装 | Claude 订阅账号 / `ANTHROPIC_API_KEY` |
| 3 | **Antigravity** | Google | 官网安装（`agy`） | 本机登录态 / Google 账号 / `GEMINI_API_KEY` |
| 4 | **WorkBuddy** | Tencent | 应用内一键安装 | 微信 / Google / GitHub / 企业 iOA / API Key |
| 5 | **OpenCode** | Open Source | 应用内一键安装 | BYOK（多模型供应商 / API Key） |
| 6 | **Cursor Agent** | Anysphere | 官网安装（`cursor-agent`） | Cursor 账号登录 / `CURSOR_API_KEY` |
| 7 | **DeepSeek Harness** | DeepSeek | 官网安装（`dsh`） | `DEEPSEEK_API_KEY` |
| 8 | **TRAE CLI** | ByteDance | 官网安装（`traecli`） | TRAE 账号登录 / `TRAE_API_KEY` |
| 9 | **Qwen Code** | Alibaba | 应用内一键安装 | Qwen 账号登录 / `DASHSCOPE_API_KEY` |
| 10 | **Qoder CLI** | Alibaba | 应用内一键安装 | Qoder 账号登录 / `QODER_API_KEY` |
| 11 | **Kimi Code** | Moonshot AI | 应用内一键安装 | Kimi 账号登录 / `MOONSHOT_API_KEY` |
| 12 | **GLM Agent** | Zhipu AI | 应用内一键安装 | `ZHIPU_API_KEY` |
| 13 | **Gemini CLI** | Google | 应用内一键安装 | Google 账号登录 / `GEMINI_API_KEY` |
| 14 | **GitHub Copilot CLI** | GitHub | 应用内一键安装 | GitHub OAuth / `GITHUB_TOKEN` |
| 15 | **Cline** | Open Source | 应用内一键安装 | Cline 账号 / BYOK API Key |
| 16 | **MiniMax Code** | MiniMax | 应用内一键安装 | MiniMax 账号登录 / API Key |
| 17 | **Grok Build** | xAI | 应用内一键安装 | Grok 账号 / `XAI_API_KEY` |
| 18 | **iFlow CLI** | iFlow | 应用内一键安装 | iFlow 账号登录 / `IFLOW_API_KEY` |
| 19 | **Kiro CLI** | AWS | 官网安装（`kiro-cli`） | AWS Builder ID / IAM Identity Center |
| 20 | **Goose** | Open Source | 官网安装（`goose`） | BYOK（多模型供应商 / API Key） |

</details>

---

## 快速开始

### 环境要求

- **Bun** `>= 1.4`
- **Node.js** `>= 22`（运行基于 npm 分发的 Agent）
- **Git**

### 开发与构建命令

```bash
# 1. 安装依赖（国内网络如需加速 Electron 下载可配置 ELECTRON_MIRROR）
bun install

# 2. 启动桌面开发环境（Electron Forge + Vite + Bun Core）
bun run dev

# 3. 全仓库 TypeScript 类型检查
bun run typecheck

# 4. 运行单元测试与集成测试
bun test

# 5. 构建核心单文件二进制（bun build --compile）与桌面端产物
bun run build

# 6. 运行 Electron Playwright 端到端测试
bun run test:e2e

# 7. 打包当前平台桌面安装包（输出至 apps/desktop/out/）
bun run package
```

---

## 工程架构

```text
codeteams/
├── apps/
│   ├── desktop/              # Electron Main / Preload / React 19 + Vite + React Flow Renderer
│   └── core/                 # 独立 Bun App Server（JSON-RPC 2.0 over stdio）
├── packages/
│   ├── shared/               # 共享类型、Zod Schemas、RPC 协议、20 个 Agent 预设与协作契约
│   ├── acp/                  # ACP v1 stdio Client、路径守卫、进程管理与环境探测
│   ├── engine/               # TeamKernel 协作内核、DAG 调度、质量门禁、Context/WorkingState、CLI 历史导入
│   └── storage/              # bun:sqlite + Drizzle ORM Schema、事务迁移与在线 VACUUM 备份
├── resources/
│   ├── agents/               # 20 个官方净化 Logo、manifest.json 与 ACP Registry 快照
│   ├── brand/                # CodeTeams 品牌矢量 Logo 资产
│   └── templates/            # 默认团队工作流模板
├── docs/
│   └── images/               # README 品牌图标与产品实机截图
├── scripts/                  # Core 编译、语音模块构建与官方资产同步脚本
└── tests/                    # Mock ACP Server、单元、集成与 Electron Playwright E2E
```

---

## 使用与合规提示

- **按需授权**：代码编辑与命令执行默认遵循对应 Agent 的审批模式，可在对话底部随时切换。
- **本地隐私**：所有会话记录、项目记忆与凭据均保存在本机；签到与额度助手令牌仅在主进程内存中使用，不写入日志。
- **服务条款合规**：ACP 仅作为本地标准传输协议；使用各类第三方 Coding Agent 时，请遵守对应厂商账号与自动化调用条款。

---

## License

MIT
