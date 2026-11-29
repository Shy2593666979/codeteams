<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/images/logo-light.svg" />
  <img src="./docs/images/logo-light.svg" alt="CodeTeams Logo" width="76" height="76" />
</picture>

# CodeTeams

**Your agents. Your team. Your workflow.**

一个开源、本地优先的 AI Coding Agent 协作桌面工作台。  
基于标准 **Agent Client Protocol（ACP v1 / stdio）**，将本机多个 Coding Agent 统一接入同一工作区，支持单 Agent 深度对话与多 Agent 团队协同编排。

[![ACP v1](https://img.shields.io/badge/Protocol-ACP%20v1-2563EB?style=flat-square)](https://agentclientprotocol.com)
[![Runtime](https://img.shields.io/badge/Core-Bun%20%2B%20SQLite-141518?style=flat-square)](https://bun.sh)
[![Desktop](https://img.shields.io/badge/Desktop-Electron%20%2B%20React%2019-0EA5E9?style=flat-square)](https://www.electronjs.org)
[![License](https://img.shields.io/badge/License-MIT-10B981?style=flat-square)](#license)

<br />

<img src="./docs/images/screenshot-home.png" alt="CodeTeams 主工作台" width="92%" />

</div>

---

## 核心特性

- **极简主工作台**：打开即对话，支持 **单 Agent** 与 **多 Agent 团队** 一键切换；支持图片与代码文件附件、上下文占用实时监测与 0ms 乐观发送。
- **20 个内置 Coding Agent，按需零多余下载**：
  - 首次启动仅检测本机已安装的 CLI，**绝不静默下载未安装组件**；
  - 支持 **14 个主流 Agent 一键安装 / 原地更新**（隔离托管于本机目录，无 `npx` 重复拉取开销），实时检测新版本并展示 `待更新` 标记；
  - 全部 20 个内置 Agent 均配备净化后的官方矢量 / 品牌 Logo，也支持注册任意自定义 ACP v1 Agent。
- **无感登录与原生能力适配**：
  - 集成浏览器 OAuth 授权、API Key 本地直填与终端交互登录，自动区分 `已就绪` / `待登录` 状态；
  - 针对不同 Agent 自动适配各自原生权限档位（默认审批 / 沙箱 / 计划模式 / 完全权限）、模型列表、积分倍数与**按模型动态匹配的思考深度**。
- **Coding Agent 专用团队编排画布**：
  - 全屏节点画布仅面向 Coding Agent 成员，支持串行流水线与并行分支（DAG）、自动布局、撤销/重做；
  - 自动上下文交接（Context Handoff），在节点提交检查点后将原始目标、项目规则、记忆与真实代码变更无损传递给下一位 Agent。
- **本地优先与安全可靠**：
  - 独立 Bun Core 单写入者管理 `bun:sqlite`（WAL + 外键 + 事务迁移 + 在线 `VACUUM INTO` 备份），中断重启自动对账与断点恢复；
  - Electron 启用 `contextIsolation`、`sandbox` 与严格 CSP；文件访问内置路径遍历与符号链接逃逸拦截。

---

## 界面一览

### Agents 管理与按需安装
自动识别本机已安装 Agent，清晰展示 `已就绪`、`待登录` 与 `待更新` 状态；「发现更多 Agents」仅呈现未安装成员，支持一键安装或跳转官网。

<div align="center">
  <img src="./docs/images/screenshot-agents.png" alt="CodeTeams Agents 管理页面" width="92%" />
</div>

### 多 Agent 团队编排画布
像组建真实研发团队一样自由编排「架构规划 → 编码实现 → 代码审查」或并行协作流水线，一次下达需求，自动接力交付。

<div align="center">
  <img src="./docs/images/screenshot-workflow.png" alt="CodeTeams 团队工作流编排画布" width="92%" />
</div>

---

## 内置支持的 20 个 Coding Agents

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

> 此外可在 **Agents → 添加 Agent** 中注册任意兼容 ACP v1 stdio 协议的自定义 Coding Agent。

---

## 快速开始

### 前置依赖
- **Bun** `>= 1.4`
- **Node.js** `>= 22`（用于运行基于 npm 分发的 Agent）
- **Git**

### 本地开发与构建

```bash
# 1. 安装依赖（国内网络如需加速 Electron 下载可配置 ELECTRON_MIRROR）
bun install

# 2. 启动桌面开发环境（Electron Forge + Vite + Bun Core）
bun run dev

# 3. 仅启动独立 Bun Core（JSON-RPC 2.0 over stdio）
bun run dev:core

# 4. 全仓库 TypeScript 类型检查
bun run typecheck

# 5. 运行单元测试与集成测试
bun test

# 6. 构建核心单文件二进制（bun build --compile）与桌面端产物
bun run build

# 7. 运行 Electron 端到端测试
bun run test:e2e

# 8. 打包当前平台桌面安装包（输出至 apps/desktop/out/）
bun run package
```

---

## 工程结构

```text
codeteams/
├── apps/
│   ├── desktop/              # Electron Main / Preload / React 19 + Vite + React Flow Renderer
│   └── core/                 # 独立 Bun App Server（JSON-RPC 2.0 over stdio）
├── packages/
│   ├── shared/               # 共享类型、Zod Schemas、RPC 协议合同、20 个 Agent 预设
│   ├── acp/                  # ACP v1 stdio Client、路径守卫、进程管理与环境探测
│   ├── engine/               # 工作流 DAG 调度器、Context Engine、托管安装器、权限代理、Git 管理
│   └── storage/              # bun:sqlite + Drizzle ORM Schema、事务迁移与在线备份
├── resources/
│   ├── agents/               # 20 个官方净化 Logo、manifest.json 与 ACP Registry 快照
│   ├── brand/                # CodeTeams 品牌矢量 Logo 资产
│   └── templates/            # 默认工作流模板
├── docs/
│   └── images/               # README 品牌图标与产品截图
├── scripts/                  # Core 单文件编译与官方资产同步脚本
└── tests/                    # Mock ACP Server、单元、集成与 Electron Playwright E2E
```

---

## 使用与合规提示

- **按需授权**：所有代码编辑与命令执行默认遵循对应 Agent 的审批模式，也可按需在对话底部快速切换。
- **服务条款合规**：ACP 仅作为本地标准传输协议；使用各类第三方 Coding Agent 时，请遵守各自厂商账号及自动化调用条款。

---

## License

MIT
