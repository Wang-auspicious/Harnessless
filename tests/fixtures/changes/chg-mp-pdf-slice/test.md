---
id: chg-mp-pdf-slice-test
project: Magic-Pointer
type: test
status: approved
version: 1.1.0
write_policy: verifier-only
depends_on:
  - chg-mp-pdf-slice-spec@1.1.0
updated_at: 2026-12-03T12:15:00Z
---

# 真实环境验收契约：PDF跨页批注切片引擎

- 隔离拓扑：动态端口 `{{FREE_PORT}}` + 本地 `http-webhook-sink` + 503 故障注入器
- `PROBE-01`：输入跨第 10-11 页双栏学术 PDF 选区 -> 断言剥离页眉并生成单一连续批注卡片
- `PROBE-02`：连续注入两次 HTTP 503 -> 断言 3 次真实重传幂等键恒定且零丢包
