import {useCallback, useEffect, useState, type ReactElement} from 'react';
import type {
  AcceptanceDigestPayload,
  LiveAcceptanceProbeEntry,
} from '../../../../shared/acceptance-digest.ts';
import {v4Fetch} from '../../api/v4-client.ts';
import {ProjectAcceptanceCards} from './QualityAcceptanceCard.tsx';
import {UiMockPrototypeCard} from './UiMockPrototypeCard.tsx';
import {Phase3AdvancedVerificationCard} from './Phase3AdvancedVerificationCard.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface AcceptanceDigestSectionProps {
  readonly sessionId: string;
  readonly language: StudioLang;
  readonly onOpenFile?: (
    filePath: string,
    lineStart?: number,
    lineEnd?: number,
  ) => void;
  readonly onOpenThread?: (threadId: string) => void;
}

export function AcceptanceDigestSection({
  sessionId,
  language,
  onOpenFile,
  onOpenThread,
}: AcceptanceDigestSectionProps): ReactElement {
  const [digest, setDigest] = useState<AcceptanceDigestPayload | null>(null);
  const [liveResults, setLiveResults] = useState<
    Readonly<Record<string, LiveAcceptanceProbeEntry>>
  >({});
  const [runningProbeId, setRunningProbeId] = useState<string | null>(null);
  const [showTemplate, setShowTemplate] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const apiBase = `/api/v4/sessions/${encodeURIComponent(sessionId)}/acceptance-digest`;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await v4Fetch<AcceptanceDigestPayload>(apiBase);
      setDigest(data);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [apiBase]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runProbe(probeId: string): Promise<void> {
    setRunningProbeId(probeId);
    try {
      const res = await v4Fetch<{result: LiveAcceptanceProbeEntry}>(
        `${apiBase}/run-probe`,
        {
          method: 'POST',
          body: {probeId},
        },
      );
      setLiveResults(prev => ({...prev, [probeId]: res.result}));
    } catch (err) {
      setLiveResults(prev => ({
        ...prev,
        [probeId]: {
          id: probeId,
          title: probeId,
          kind: 'cli_api',
          status: 'failed',
          exitCode: 1,
          outputExcerpt: err instanceof Error ? err.message : String(err),
          ranAt: new Date().toISOString(),
        },
      }));
    } finally {
      setRunningProbeId(null);
    }
  }

  if (loading && !digest) {
    return (
      <div className="sd-card" data-testid="acceptance-digest-loading">
        <p
          style={{
            margin: 0,
            fontSize: 12,
            color: 'var(--mp-text-muted, #64748b)',
          }}
        >
          {t(
            language,
            '正在加载变更账单与实机验收环境…',
            'Loading change digest and live testbed…',
          )}
        </p>
      </div>
    );
  }

  if (error && !digest) {
    return (
      <div className="sd-card">
        <p
          style={{
            margin: 0,
            fontSize: 12,
            color: 'var(--mp-status-danger, #dc2626)',
          }}
        >
          {error}
        </p>
      </div>
    );
  }

  if (!digest) return <></>;

  const gateOk = digest.annotationGate.ok;
  const blockers =
    digest.annotationGate.openBlockingCount +
    digest.annotationGate.openVetoCount;

  return (
    <div
      data-testid="acceptance-digest-section"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        marginBottom: 14,
      }}
    >
      {/* 1. Gate & Live Testbed Overview */}
      <div className="sd-card" style={{padding: '12px 14px'}}>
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
                '30 秒实机验收与变更账单',
                '30s Live Acceptance & Change Digest',
              )}
            </strong>
            <span
              className={`sd-pill ${gateOk ? 'is-success' : 'is-danger'}`}
              data-testid="acceptance-doc-gate-pill"
            >
              {gateOk
                ? t(language, '文档批注门禁通过', 'Doc Review Gate OK')
                : t(
                    language,
                    `${blockers} 条文档批注未决议（拦截审批）`,
                    `${blockers} Blocking Annotation(s) Open`,
                  )}
            </span>
          </div>
          <div style={{display: 'flex', gap: 6}}>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => setShowTemplate(v => !v)}
            >
              {showTemplate
                ? t(language, '收起账单模板', 'Hide Template')
                : t(language, '账单规范模板', 'Digest Template')}
            </button>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => void load()}
            >
              {t(language, '刷新', 'Refresh')}
            </button>
          </div>
        </div>

        <div
          style={{
            fontSize: 12,
            color: 'var(--mp-text-muted, #64748b)',
            display: 'flex',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <span>
            {t(language, '来源：', 'Source: ')}
            <strong>{digest.sourceLabel}</strong>
          </span>
          <span>
            {t(language, '分支/基线：', 'Ref: ')}
            <code>
              {digest.branch} · {digest.headSha}
            </code>
          </span>
          <span>
            {t(language, '涉及文件：', 'Files: ')}
            <strong>{digest.totalFiles}</strong>
          </span>
        </div>

        {showTemplate ? (
          <pre
            data-testid="acceptance-changelog-template"
            style={{
              marginTop: 10,
              padding: '10px 12px',
              borderRadius: 8,
              background: 'var(--mp-surface-subtle, #f8fafc)',
              border: '1px solid var(--mp-border-subtle, #e2e8f0)',
              fontSize: 11,
              lineHeight: 1.55,
              whiteSpace: 'pre-wrap',
              overflowX: 'auto',
            }}
          >
            {digest.markdownTemplate}
          </pre>
        ) : null}
      </div>

      {/* 2. Natural-Language File-Level Change Digest */}
      <div
        className="sd-card"
        style={{padding: '12px 14px'}}
        data-testid="acceptance-change-digest-card"
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 8,
          }}
        >
          <strong style={{fontSize: 13}}>
            {t(
              language,
              '自然语言变更摘要（按文件与行号索引）',
              'Natural-Language Change Digest',
            )}
          </strong>
          <span style={{fontSize: 11, color: 'var(--mp-text-muted, #64748b)'}}>
            {t(
              language,
              '点击行号索引直达对应源码',
              'Click line anchor to open file',
            )}
          </span>
        </div>

        {digest.groups.length === 0 ? (
          <p
            style={{
              margin: 0,
              fontSize: 12,
              color: 'var(--mp-text-muted, #64748b)',
            }}
          >
            {t(
              language,
              '当前工作区暂无可摘要的文件改动或变更包。',
              'No recent file changes detected in this workspace.',
            )}
          </p>
        ) : (
          <div style={{display: 'flex', flexDirection: 'column', gap: 10}}>
            {digest.groups.map(group => (
              <div key={group.category}>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: 'var(--mp-text-secondary, #475569)',
                    marginBottom: 4,
                  }}
                >
                  {group.category}（{group.items.length}）
                </div>
                <ul
                  style={{
                    margin: 0,
                    paddingLeft: 16,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    fontSize: 12,
                    lineHeight: 1.5,
                  }}
                >
                  {group.items.map(item => {
                    const anchor = `${item.filePath}#L${item.lineStart}${item.lineEnd > item.lineStart ? `-L${item.lineEnd}` : ''}`;
                    return (
                      <li key={item.filePath}>
                        {onOpenFile ? (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenFile(
                                item.filePath,
                                item.lineStart,
                                item.lineEnd,
                              )
                            }
                            style={{
                              background: 'none',
                              border: 'none',
                              padding: 0,
                              marginRight: 6,
                              cursor: 'pointer',
                              color: 'var(--mp-accent, #2563eb)',
                              fontFamily: 'var(--mp-font-mono, monospace)',
                              fontSize: 11,
                              textDecoration: 'underline',
                              textAlign: 'left',
                              wordBreak: 'break-all',
                            }}
                          >
                            {anchor}
                          </button>
                        ) : (
                          <code style={{marginRight: 6, fontSize: 11}}>
                            {anchor}
                          </code>
                        )}
                        <span>{item.summary}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Live Runtime Testbed Execution & Probes */}
      <div
        className="sd-card"
        style={{padding: '12px 14px'}}
        data-testid="acceptance-live-testbed-card"
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 8,
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <strong style={{fontSize: 13}}>
            {t(
              language,
              '实机运行环境与探针验证（非静态看代码）',
              'Live Runtime Testbed & Probes',
            )}
          </strong>
          <span style={{fontSize: 11, color: 'var(--mp-text-muted, #64748b)'}}>
            {t(
              language,
              '真实拉起隔离环境执行测试/交互，校验退出码与输出',
              'Boots real isolated runtime and captures exit code + output',
            )}
          </span>
        </div>

        {digest.runnableProbes.length > 0 ? (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 6,
              marginBottom: 10,
            }}
          >
            {digest.runnableProbes.map(probe => {
              const isRunning = runningProbeId === probe.id;
              const res = liveResults[probe.id];
              return (
                <button
                  key={probe.id}
                  type="button"
                  className={`cds-btn is-sm ${res?.status === 'passed' ? 'is-primary' : ''}`}
                  data-testid={`run-live-probe-${probe.id}`}
                  disabled={Boolean(runningProbeId)}
                  onClick={() => void runProbe(probe.id)}
                >
                  {isRunning
                    ? t(
                        language,
                        `正在实跑 ${probe.command}…`,
                        `Running ${probe.command}…`,
                      )
                    : res
                      ? `${res.status === 'passed' ? '✓' : '✗'} ${probe.label}`
                      : `▶ ${probe.label}`}
                </button>
              );
            })}
          </div>
        ) : (
          <p
            style={{
              margin: '0 0 8px',
              fontSize: 12,
              color: 'var(--mp-text-muted, #64748b)',
            }}
          >
            {t(
              language,
              '当前目录未检测到 package.json 可执行脚本；请通过 QA 验收 Bot 按 test.md 搭建对应语言/Agent 的隔离运行环境。',
              'No package.json scripts found; invoke QA Bot to boot the custom isolated runtime from test.md.',
            )}
          </p>
        )}

        {Object.values(liveResults).map(res => (
          <div
            key={res.id}
            data-testid={`live-probe-result-${res.id}`}
            style={{
              marginBottom: 8,
              padding: '8px 10px',
              borderRadius: 8,
              border: '1px solid var(--mp-border-subtle, #e2e8f0)',
              background: 'var(--mp-surface-subtle, #f8fafc)',
              fontSize: 11,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                marginBottom: 4,
              }}
            >
              <strong>
                {res.status === 'passed' ? '✅ PASS' : '❌ FAIL'} · {res.title}
              </strong>
              <code>
                exit {res.exitCode ?? '?'} · {res.durationMs ?? 0}ms
              </code>
            </div>
            {res.outputExcerpt ? (
              <pre
                style={{
                  margin: 0,
                  whiteSpace: 'pre-wrap',
                  maxHeight: 160,
                  overflowY: 'auto',
                  fontFamily: 'var(--mp-font-mono, monospace)',
                  fontSize: 11,
                }}
              >
                {res.outputExcerpt}
              </pre>
            ) : null}
          </div>
        ))}

        {digest.liveProbes.length > 0 ? (
          <div style={{marginTop: 6}}>
            <div
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: 'var(--mp-text-secondary, #475569)',
                marginBottom: 4,
              }}
            >
              {t(
                language,
                '规格声明的实机验收探针清单',
                'Declared Acceptance Probes (test.md / evidence.md)',
              )}
            </div>
            <div style={{display: 'flex', flexDirection: 'column', gap: 4}}>
              {digest.liveProbes.map(p => (
                <div
                  key={p.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 12,
                    padding: '4px 8px',
                    borderRadius: 6,
                    background: 'var(--mp-surface-subtle, #f8fafc)',
                  }}
                >
                  <span>
                    <code style={{marginRight: 6}}>{p.id}</code>
                    {p.title}
                  </span>
                  <span
                    className={`sd-pill ${
                      p.status === 'passed'
                        ? 'is-success'
                        : p.status === 'failed'
                          ? 'is-danger'
                          : ''
                    }`}
                  >
                    {p.status === 'passed'
                      ? '已通过'
                      : p.status === 'failed'
                        ? '失败'
                        : '待运行'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {/* 3b. UI Mock Prototype Auto-Preview & API Scenario Mock Studio */}
      <UiMockPrototypeCard sessionId={sessionId} language={language} />

      {/* 3c. Protocol Loopback Sinks + Regret-Free Regression Feedback Loop */}
      <Phase3AdvancedVerificationCard
        sessionId={sessionId}
        language={language}
      />

      {/* 4. Candidate Acceptance Evidence Cards (Screenshots & Human Sign-Off) */}
      <ProjectAcceptanceCards
        sessionId={sessionId}
        language={language}
        onOpenThread={id => onOpenThread?.(id)}
      />
    </div>
  );
}
