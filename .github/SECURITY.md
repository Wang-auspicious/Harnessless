# Security Policy

## Reporting a Vulnerability

**请勿通过公开 Issue、Pull Request 或讨论区披露可利用的安全漏洞。**

请通过 GitHub 仓库的 **Security → Report a vulnerability** 私密通道提交，仅报告者与维护者可见。

私密安全通告仅用于真实的信任边界漏洞（公开披露会让用户在修复发布前直接面临风险）。常规加固建议、日志脱敏优化、无攻击者的普通崩溃或体验问题，请直接提交普通公开 Issue 或 PR。

### What Every Report Must Include

无法触发的纯理论推测不构成安全漏洞。每份报告必须包含：

- 受影响组件（Electron 主进程、preload/IPC、本地 HTTP/WebSocket 服务、`harnessless` CLI、worktree/Git 封装、Bot Workspace 读写边界）
- 复现所用的精确 commit hash 与操作系统环境
- **最小可复现步骤**（已在当前 `main` 构建上实测通过，不接受纯读代码猜测）
- **跨越的信任边界**：攻击者身份、初始权限，以及其额外获得了何种本不该拥有的能力

### AI-Assisted Reports

可以使用 AI 工具辅助排查，但提交前必须亲自在最新构建上复现验证，确认命中下方威胁模型中的真实信任边界，并用简洁直白的语言写清要点。禁止粘贴冗长的 AI 套话或把零散代码风格建议拆成多条安全通告。

## Threat Model & Scope

Harnessless 是本地优先的软件工程工作台，本身就会以当前操作系统用户权限运行终端、原生 CLI Agent 和 Git，并按用户授权读写指定的目标项目目录。

### In Scope

正确配置环境下跨越真实信任边界的问题：

- **Credential boundary leaks**：本地凭证、API 密钥、Secret Vault 内容或会话令牌泄露到不应获取它们的进程、日志、目标项目文件或外部端点。
- **Privilege / IPC / RPC boundary bypasses**：渲染进程、未受信任的网页内容或受限作用域的 Bot 越权调用主进程/本地服务端接口。
- **Injection from untrusted input**：恶意仓库文件名、分支名、Markdown/规格文本或任务标题触发的命令注入、参数注入或路径穿越（超出用户主动发起的正常构建与 Git 操作）。
- **Unauthenticated access**：未授权方访问仅应本机受控使用的 Harnessless 本地服务或接口。

### Out of Scope (Not Security Vulnerabilities)

- **Same-user local execution**：攻击前提已经是在本机以同一 OS 用户执行任意命令或脚本（例如直接读取当前用户拥有的文件、使用本地环境变量调用 `harnessless` CLI、或仓库自带 `.git/config` 钩子）。同用户到同用户不是权限边界。
- **Best-effort mitigations vs. hard guarantees**：启发式敏感词过滤、LLM 在用户显式授权的对话里输出它本就可见的文本。
- **Non-security bugs & UX tweaks**：无可利用路径的崩溃、普通渲染白屏或日志格式差异，请按普通缺陷提交。
- **Third-party software**：第三方 CLI（Pi / Codex / Claude）、Git 二进制或上游依赖自身漏洞（除非 Harnessless 的调用方式放大了风险），请直接向对应上游报告。

## Supported Versions & Disclosure

- **Supported versions**：安全修复直接合并至 `main`，请在最新 `main` 上验证后再报告。
- **Disclosure**：我们优先快速修复而非漫长保密期；请在公开细节前留出合理修复窗口。
