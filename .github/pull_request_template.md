## ELI5

<!-- 用最直白的大白话说明这次改动做了什么，不堆专业术语。 -->

## What Changed

<!-- 简明列出改动范围：从用户视角写清 Before 和 After，以及真正改动了哪条机制，而不是只描述表面现象。 -->

## Why

<!-- 这次改动解决什么根因问题？为什么选这个方案而不是其他备选？ -->

## Linked Issue

Fixes #

## Visual Proof

<!-- 凡涉及 UI 或交互改动，必须提供可对照的 Before / After 截图或录屏。 -->
<!-- 确实没有任何视觉或交互变化时，写 `N/A` 并用一句话说明原因。 -->
<!-- 禁止把截图直接提交进代码仓库目录。 -->

## Testing

<!-- 列出真实执行的验证步骤、命令和运行平台（Windows / macOS / Linux），确保审查者可复现。 -->

- [ ] 已在本地真实启动或通过对应命令手动验证
- [ ] 已运行 `npm run lint`、`npm run typecheck`、`npm run build`
- [ ] 如新增或修改测试，每条测试在回滚修复时都会失败，且符合 [test-antipatterns](../docs/agents-md-refs/test-antipatterns.md)

## Performance

<!-- 必填。本次改动是否增加了热路径（启动、流式渲染、输入、IPC、轮询、磁盘读写、Git/CLI 子进程）开销？ -->
<!-- 无影响时补全下面一句即可，例如：「无，因为仅在点击打开弹窗时执行一次。」 -->

无，因为

## Risk

<!-- 最容易坏在哪里？影响哪些用户或数据边界（SQLite 持久化、已有会话、Bot Home 文件、worktree、跨平台路径）？如何回滚（直接 revert，还是需要额外数据清理）？ -->

**Level:** <!-- Low / Medium / High -->

## Review

<!-- 自审结论：跨平台兼容、CLI 供应商中立性、性能、界面一致性、安全边界。 -->

## Checklist

- [ ] PR 范围单一且精简
- [ ] 已写清 ELI5、Before/After、根因机制与回滚风险
- [ ] UI 改动已附 Before/After 视觉证据，或标注 `N/A` 与原因
- [ ] 仅包含本项目原生设计与代码，未混入临时调试脚本或污染数据
- [ ] 本地 `npm run lint`、`npm run typecheck`、`npm run build` 全部通过
