---
id: chg-mp-pdf-slice-evidence
project: Magic-Pointer
type: evidence
status: verified
version: 1.1.0
signed_by: deterministic-e2e-verifier
depends_on:
  - chg-mp-pdf-slice-test@1.1.0
updated_at: 2026-12-03T12:25:00Z
---

# 沙箱实测回执：PDF跨页批注切片引擎

- `PROBE-01`：跨双页选区合并准确，页眉干扰剔除率 100%。
- `PROBE-02`：本地回环捕获完整 HMAC 报文，503×2 恢复后 SQLite 零重复记录。
