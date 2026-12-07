import {useCallback, useEffect, useState, type ReactElement} from 'react';
import {v4Fetch} from '../../api/v4-client.ts';
import {t, type StudioLang} from './studioLocale.ts';

interface SinkCapture {
  readonly id: string;
  readonly protocol: 'http_webhook' | 'smtp' | 'websocket';
  readonly summary: string;
  readonly faultApplied: string;
  readonly receivedAt: string;
}

interface SinkStatus {
  readonly running: boolean;
  readonly faultMode: 'none' | 'http_503' | 'timeout_delay' | 'malformed_json';
  readonly httpWebhookUrl: string | null;
  readonly smtpEndpoint: string | null;
  readonly websocketUrl: string | null;
  readonly captures: readonly SinkCapture[];
}

interface RegretMetrics {
  readonly totalDeliveries: number;
  readonly regressedDeliveries: number;
  readonly regretFreeRatePct: number;
  readonly autonomyLevel: 'Strict' | 'Supervised' | 'Guided';
  readonly recentRegressions: readonly {
    readonly regressionId: string;
    readonly attributedChangeId: string | null;
    readonly attributedCommitSha: string | null;
    readonly symptom: string;
    readonly generatedSignalId: string;
  }[];
}

export function Phase3AdvancedVerificationCard({
  sessionId,
  language,
}: {
  readonly sessionId: string;
  readonly language: StudioLang;
}): ReactElement {
  const [sinks, setSinks] = useState<SinkStatus | null>(null);
  const [metrics, setMetrics] = useState<RegretMetrics | null>(null);
  const [busy, setBusy] = useState(false);
  const [symptom, setSymptom] = useState('');
  const [reproCmd, setReproCmd] = useState('npm test');
  const [showRegForm, setShowRegForm] = useState(false);
  const [error, setError] = useState('');

  const regBase = `/api/v4/sessions/${encodeURIComponent(sessionId)}/verification/regression-loop`;

  const loadAll = useCallback(async () => {
    try {
      const [s, m] = await Promise.all([
        v4Fetch<SinkStatus>('/api/v4/verification/sinks'),
        v4Fetch<RegretMetrics>(regBase),
      ]);
      setSinks(s);
      setMetrics(m);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [regBase]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function sinkAction(
    action: 'start' | 'stop' | 'self-test' | 'clear' | 'set-fault',
    faultMode?: SinkStatus['faultMode'],
  ): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const res = await v4Fetch<{status: SinkStatus}>(
        '/api/v4/verification/sinks',
        {method: 'POST', body: {action, faultMode}},
      );
      setSinks(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitRegression(): Promise<void> {
    if (!symptom.trim()) return;
    setBusy(true);
    setError('');
    try {
      await v4Fetch(regBase, {
        method: 'POST',
        body: {
          action: 'record-regression',
          symptom: symptom.trim(),
          reproductionCommand: reproCmd.trim() || 'npm test',
        },
      });
      setSymptom('');
      setShowRegForm(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{display: 'flex', flexDirection: 'column', gap: 12}}>
      {error ? (
        <p
          style={{
            margin: 0,
            fontSize: 12,
            color: 'var(--mp-status-danger, #dc2626)',
          }}
        >
          {error}
        </p>
      ) : null}

      {/* Protocol Loopback Sinks Card */}
      <div
        className="sd-card"
        style={{padding: '12px 14px'}}
        data-testid="protocol-loopback-sinks-card"
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            marginBottom: 8,
          }}
        >
          <div>
            <strong style={{fontSize: 13}}>
              {t(
                language,
                '本地协议回环 Sink（HTTP Webhook · SMTP · WebSocket）',
                'Hermetic Protocol Loopback Sinks (HTTP · SMTP · WS)',
              )}
            </strong>
            <div style={{fontSize: 11, color: 'var(--mp-text-muted, #64748b)'}}>
              {t(
                language,
                '真实监听本地动态端口拦截外部副作用，支持 503 / 超时 / 畸形载荷故障注入',
                'Captures real local HTTP/SMTP/WS traffic with zero external leaks and fault injection',
              )}
            </div>
          </div>
          <div style={{display: 'flex', gap: 6, flexWrap: 'wrap'}}>
            <button
              type="button"
              className={`cds-btn is-sm ${sinks?.running ? '' : 'is-primary'}`}
              data-testid="toggle-loopback-sinks-btn"
              disabled={busy}
              onClick={() => void sinkAction(sinks?.running ? 'stop' : 'start')}
            >
              {sinks?.running
                ? t(language, '停止回环服务', 'Stop Sinks')
                : t(language, '▶ 启动三协议回环', '▶ Start Loopback Sinks')}
            </button>
            <button
              type="button"
              className="cds-btn is-sm is-primary"
              data-testid="selftest-loopback-sinks-btn"
              disabled={busy}
              onClick={() => void sinkAction('self-test')}
            >
              {t(
                language,
                '⚡ 实发三协议探针',
                '⚡ Fire Live 3-Protocol Probe',
              )}
            </button>
          </div>
        </div>

        {sinks?.running ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              marginBottom: 8,
              padding: '8px 10px',
              borderRadius: 8,
              background: 'var(--mp-surface-subtle, #f8fafc)',
              fontSize: 11,
            }}
          >
            <div>
              <strong>HTTP Webhook:</strong> <code>{sinks.httpWebhookUrl}</code>
            </div>
            <div>
              <strong>SMTP Capture:</strong> <code>{sinks.smtpEndpoint}</code>
            </div>
            <div>
              <strong>WebSocket:</strong> <code>{sinks.websocketUrl}</code>
            </div>
            <div
              style={{display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4}}
            >
              {(
                [
                  ['none', '正常响应'],
                  ['http_503', '注入 503'],
                  ['timeout_delay', '注入延迟超时'],
                  ['malformed_json', '注入畸形 JSON'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  className={`cds-btn is-sm ${sinks.faultMode === mode ? 'is-primary' : ''}`}
                  disabled={busy}
                  onClick={() => void sinkAction('set-fault', mode)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {sinks && sinks.captures.length > 0 ? (
          <div style={{display: 'flex', flexDirection: 'column', gap: 4}}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: 11,
                color: 'var(--mp-text-secondary, #475569)',
              }}
            >
              <strong>
                {t(
                  language,
                  `实时捕获报文 (${sinks.captures.length})`,
                  `Captured Traffic (${sinks.captures.length})`,
                )}
              </strong>
              <button
                type="button"
                className="cds-btn is-sm"
                onClick={() => void sinkAction('clear')}
              >
                {t(language, '清空', 'Clear')}
              </button>
            </div>
            {sinks.captures.slice(0, 6).map(cap => (
              <div
                key={cap.id}
                style={{
                  fontSize: 11,
                  padding: '5px 8px',
                  borderRadius: 6,
                  background: 'var(--mp-surface-subtle, #f8fafc)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <span>
                  <code style={{marginRight: 6}}>
                    {cap.protocol.toUpperCase()}
                  </code>
                  {cap.summary}
                </span>
                {cap.faultApplied !== 'none' ? (
                  <code style={{color: 'var(--mp-status-warning, #b45309)'}}>
                    fault:{cap.faultApplied}
                  </code>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {/* Regret-Free Merge Rate & Post-Merge Regression Attribution */}
      <div
        className="sd-card"
        style={{padding: '12px 14px'}}
        data-testid="regression-feedback-card"
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            marginBottom: 8,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <strong style={{fontSize: 13}}>
              {t(
                language,
                '无悔合入率与线上回归自动回溯',
                'Regret-Free Merge Rate & Regression Attribution',
              )}
            </strong>
            {metrics ? (
              <span className="sd-pill is-success">
                {metrics.regretFreeRatePct}% · 自治等级 {metrics.autonomyLevel}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() => setShowRegForm(v => !v)}
          >
            {showRegForm
              ? t(language, '取消', 'Cancel')
              : t(language, '+ 登记线上回归回溯', '+ Report Regression')}
          </button>
        </div>

        {metrics ? (
          <div
            style={{
              fontSize: 12,
              color: 'var(--mp-text-muted, #64748b)',
              marginBottom: 6,
            }}
          >
            {t(
              language,
              `已跟踪合入 ${metrics.totalDeliveries} 次 · 触发回归 ${metrics.regressedDeliveries} 次（回归自动归因原变更、派发修复 Signal 并固化防线至 CONSTRAINTS.md）`,
              `Tracked ${metrics.totalDeliveries} deliveries · ${metrics.regressedDeliveries} regressions`,
            )}
          </div>
        ) : null}

        {showRegForm ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              marginTop: 8,
            }}
          >
            <input
              type="text"
              className="sd-input"
              value={symptom}
              onChange={e => setSymptom(e.target.value)}
              placeholder={t(
                language,
                '描述线上故障现象或回滚原因…',
                'Describe post-merge failure symptom…',
              )}
            />
            <input
              type="text"
              className="sd-input"
              value={reproCmd}
              onChange={e => setReproCmd(e.target.value)}
              placeholder={t(
                language,
                '复现命令（如 npm test）',
                'Reproduction command',
              )}
            />
            <div>
              <button
                type="button"
                className="cds-btn is-sm is-primary"
                disabled={busy || !symptom.trim()}
                onClick={() => void submitRegression()}
              >
                {t(
                  language,
                  '执行自动回溯并生成修复 Signal',
                  'Attribute & Emit Remediation Signal',
                )}
              </button>
            </div>
          </div>
        ) : null}

        {metrics && metrics.recentRegressions.length > 0 ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              marginTop: 6,
            }}
          >
            {metrics.recentRegressions.slice(0, 4).map(r => (
              <div
                key={r.regressionId}
                style={{
                  fontSize: 11,
                  padding: '6px 8px',
                  borderRadius: 6,
                  background: 'rgba(220, 38, 38, 0.06)',
                }}
              >
                <strong>{r.regressionId}</strong> · 归因{' '}
                <code>{r.attributedChangeId ?? 'unknown'}</code> @{' '}
                <code>{r.attributedCommitSha ?? 'HEAD'}</code> → 已生成{' '}
                <code>{r.generatedSignalId}</code>：{r.symptom}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
