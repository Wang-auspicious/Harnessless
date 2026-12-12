import {useCallback, useEffect, useState, type ReactElement} from 'react';
import type {
  AcceptanceCheckRow,
  AcceptanceDigestPayload,
  LiveAcceptanceProbeEntry,
} from '../../../../shared/acceptance-digest.ts';
import {validTestCounts} from '../../../../shared/acceptance-digest.ts';
import {v4Api, v4Fetch} from '../../api/v4-client.ts';
import {
  ImageCarouselLightbox,
  type LightboxImageItem,
} from './ImageCarouselLightbox.tsx';
import {UiMockPrototypeCard} from './UiMockPrototypeCard.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './qa-acceptance-panel.css';

type QaTabId = 'overview' | 'text' | 'visual' | 'issues';

export interface AcceptanceDigestSectionProps {
  readonly sessionId: string;
  readonly language: StudioLang;
  readonly deliveryReady?: boolean;
  readonly busy?: boolean;
  readonly showFullReport?: boolean;
  readonly onToggleFullReport?: () => void;
  readonly onConfirmDelivery: (changeId: string | null) => Promise<void>;
  readonly onOpenFile?: (
    filePath: string,
    lineStart?: number,
    lineEnd?: number,
  ) => void;
  readonly onOpenDiff?: () => void;
  readonly onOpenThread?: (threadId: string) => void;
}

function parseTestCountsFromOutput(
  output?: string,
): {readonly passed: number; readonly total: number} | null {
  if (!output) return null;
  const nodePass = /pass\s+(\d+)/i.exec(output);
  const nodeFail = /fail\s+(\d+)/i.exec(output);
  const nodeTests = /tests\s+(\d+)/i.exec(output);
  if (nodePass && nodeTests) {
    return {
      passed: Number(nodePass[1]) || 0,
      total: Number(nodeTests[1]) || Number(nodePass[1]) || 0,
    };
  }
  if (nodePass && nodeFail) {
    const p = Number(nodePass[1]) || 0;
    const f = Number(nodeFail[1]) || 0;
    return {passed: p, total: p + f};
  }
  const slash = /(\d+)\s*\/\s*(\d+)\s*(?:passed|通过|tests?)/i.exec(output);
  if (slash) {
    return {
      passed: Number(slash[1]) || 0,
      total: Number(slash[2]) || 0,
    };
  }
  return null;
}

function CheckStatusGlyph({
  status,
}: {
  readonly status: AcceptanceCheckRow['status'];
}): ReactElement {
  if (status === 'passed') {
    return (
      <span className="qa-check-icon is-passed" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
          <circle
            cx="8"
            cy="8"
            r="6.5"
            stroke="currentColor"
            strokeWidth="1.4"
          />
          <path
            d="M5.2 8.1 7.1 10l3.7-4"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }
  if (status === 'confirm_required') {
    return (
      <span className="qa-check-icon is-confirm" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
          <circle
            cx="8"
            cy="8"
            r="6.5"
            stroke="currentColor"
            strokeWidth="1.4"
          />
          <circle cx="8" cy="8" r="2.8" fill="currentColor" />
        </svg>
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="qa-check-icon is-failed" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
          <circle
            cx="8"
            cy="8"
            r="6.5"
            stroke="currentColor"
            strokeWidth="1.4"
          />
          <path
            d="m5.5 5.5 5 5m0-5-5 5"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      </span>
    );
  }
  return (
    <span className="qa-check-icon is-pending" aria-hidden="true">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
        <circle
          cx="8"
          cy="8"
          r="6.5"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeDasharray="2.5 2"
        />
      </svg>
    </span>
  );
}

export function AcceptanceDigestSection({
  sessionId,
  language,
  deliveryReady = false,
  busy = false,
  showFullReport = false,
  onToggleFullReport,
  onConfirmDelivery,

  onOpenFile,
  onOpenDiff,
}: AcceptanceDigestSectionProps): ReactElement {
  const [selection, setSelection] = useState('');
  const [saving, setSaving] = useState(false);
  const [digest, setDigest] = useState<AcceptanceDigestPayload | null>(null);
  const [activeTab, setActiveTab] = useState<QaTabId>('overview');
  const [liveResults, setLiveResults] = useState<
    Readonly<Record<string, LiveAcceptanceProbeEntry>>
  >({});
  const [runningProbeId, setRunningProbeId] = useState<string | null>(null);
  const [visualImages, setVisualImages] = useState<
    Readonly<Record<string, string>>
  >({});
  const [lightbox, setLightbox] = useState<{
    readonly images: LightboxImageItem[];
    readonly index: number;
  } | null>(null);
  const [showPrototypePanel, setShowPrototypePanel] = useState(false);
  const [showReturnBox, setShowReturnBox] = useState(false);
  const [returnNote, setReturnNote] = useState('');
  const [humanConfirmed, setHumanConfirmed] = useState(false);
  const [actionMsg, setActionMsg] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const apiBase = `/api/v4/sessions/${encodeURIComponent(sessionId)}/acceptance-digest`;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await v4Fetch<AcceptanceDigestPayload>(
        apiBase +
          (selection ? '?changeId=' + encodeURIComponent(selection) : ''),
      );
      setDigest(data);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [apiBase, selection]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (activeTab !== 'visual' || !digest?.visualArtifacts.length) return;
    let current = true;
    void Promise.all(
      digest.visualArtifacts.map(async art => {
        try {
          const res = await v4Fetch<{base64: string; mediaType: string}>(
            apiBase + '/image?path=' + encodeURIComponent(art.relPath),
          );
          return [
            art.relPath,
            'data:' + res.mediaType + ';base64,' + res.base64,
          ] as const;
        } catch {
          return [art.relPath, ''] as const;
        }
      }),
    ).then(entries => {
      if (current) {
        setVisualImages(Object.fromEntries(entries));
      }
    });
    return () => {
      current = false;
    };
  }, [activeTab, apiBase, digest?.visualArtifacts]);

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

  async function runAllProbes(): Promise<void> {
    if (!digest) return;
    for (const probe of digest.runnableProbes) {
      await runProbe(probe.id);
    }
  }

  if (loading && !digest) {
    return (
      <div className="qa-shell" data-testid="acceptance-digest-loading">
        <span style={{fontSize: 12.5, color: 'var(--cds-ink-muted)'}}>
          {t(
            language,
            '正在汇总 QA 验收总览与实机证据…',
            'Loading QA acceptance overview and evidence…',
          )}
        </span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="qa-shell">
        <p className="qa-error-line">{error}</p>
        <button
          type="button"
          className="qa-btn"
          onClick={() => (selection ? setSelection('') : void load())}
        >
          {t(language, '重新读取', 'Reload')}
        </button>
      </div>
    );
  }

  if (!digest) return <></>;

  // Merge live probe runs into overview checks
  const effectiveChecks: AcceptanceCheckRow[] = digest.overviewChecks.map(
    row => {
      if (row.id === 'human_visual' && humanConfirmed) {
        return {...row, status: 'passed', statusText: '已确认'};
      }
      if (row.status !== 'failed' && row.probeId && liveResults[row.probeId]) {
        const r = liveResults[row.probeId]!;
        return {
          ...row,
          status: r.status === 'passed' ? 'passed' : 'failed',
          statusText:
            r.status === 'passed'
              ? `通过 (${r.durationMs ?? 0}ms)`
              : `失败 (exit ${r.exitCode ?? 1})`,
        };
      }
      return row;
    },
  );

  const failedLiveProbes = Object.values(liveResults).filter(
    r => r.status === 'failed',
  );
  const totalBlockers = digest.openBlockers.length + failedLiveProbes.length;

  // Dynamic test count from live `npm test` if run, else server summary
  const counts = parseTestCountsFromOutput(
    liveResults['script-test']?.outputExcerpt,
  );
  const liveTestCounts =
    counts && validTestCounts(counts.passed, counts.total) ? counts : null;
  const autoPassed = liveTestCounts?.passed ?? digest.autoTestSummary.passed;
  const autoTotal = liveTestCounts?.total ?? digest.autoTestSummary.total;

  const objectiveRows = effectiveChecks.filter(c => c.id !== 'human_visual');
  const objectivePassedCount = objectiveRows.filter(
    c => c.status === 'passed',
  ).length;
  const objectiveTotalCount = objectiveRows.length;

  const statusTone =
    totalBlockers > 0 ? 'is-blocked' : humanConfirmed ? 'is-ok' : 'is-pending';
  const statusLabel =
    totalBlockers > 0
      ? t(language, `存在 ${totalBlockers} 项阻断`, `${totalBlockers} Blocking`)
      : humanConfirmed
        ? t(language, '已确认交付', 'Approved')
        : t(language, '待人工确认', 'Awaiting Confirmation');

  const needsChange = !digest.changeId && digest.changeIds.length > 1;
  const unavailable = busy || saving || loading || !!runningProbeId;
  const canConfirm =
    deliveryReady &&
    !humanConfirmed &&
    !unavailable &&
    !totalBlockers &&
    !needsChange;
  const changeId = digest.changeId;
  async function saveAction(action: () => Promise<void>) {
    if (unavailable) {
      return;
    }
    setActionMsg('');
    setSaving(true);
    try {
      await action();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmClick(): Promise<void> {
    if (!canConfirm) {
      return;
    }
    await saveAction(async () => {
      await onConfirmDelivery(changeId);
      setHumanConfirmed(true);
      setActionMsg(t(language, '已确认交付。', 'Delivery confirmed.'));
    });
  }

  async function handleSubmitReturn(): Promise<void> {
    const promptText = returnNote.trim();
    if (!promptText || needsChange) {
      return;
    }
    await saveAction(async () => {
      const {pin} = await v4Api.createPin(sessionId, {
        surfaceType: 'html_verify',
        anchorJson: JSON.stringify({changeId}),
        promptText,
      });
      if (!pin?.id) {
        throw new Error(
          t(language, '未收到修订记录。', 'Missing revision receipt.'),
        );
      }
      setHumanConfirmed(false);
      setShowReturnBox(false);
      setReturnNote('');
      setActiveTab('issues');
      await load();
      setActionMsg(
        t(language, '已退回修改并记录修订意见。', 'Returned for revision.'),
      );
    });
  }

  function openLightboxAt(path: string): void {
    const loaded =
      digest?.visualArtifacts.flatMap(art => {
        const src = visualImages[art.relPath];
        return src
          ? [{src, alt: art.caption, fileName: art.fileName, path: art.relPath}]
          : [];
      }) ?? [];
    const index = loaded.findIndex(image => image.path === path);
    if (index >= 0) {
      setLightbox({images: loaded, index});
    }
  }

  return (
    <section className="qa-shell" data-testid="acceptance-digest-section">
      {/* Header */}
      <header className="qa-header">
        <div className="qa-header-left">
          <span className="qa-header-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
              <rect
                x="4"
                y="3.5"
                width="12"
                height="14"
                rx="2.2"
                stroke="currentColor"
                strokeWidth="1.5"
              />
              <path
                d="M7.5 3.5V2.8A1.3 1.3 0 0 1 8.8 1.5h2.4a1.3 1.3 0 0 1 1.3 1.3v.7"
                stroke="currentColor"
                strokeWidth="1.5"
              />
              <path
                d="m7.2 10.7 1.8 1.8 3.8-4"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <div>
            <h3 className="qa-header-title">
              QA验收Bot · {digest.projectName}
            </h3>
            <div className="qa-header-sub">
              {t(language, '交付候选版本', 'Release Candidate')} ·{' '}
              {digest.changeId ?? `${digest.branch} · ${digest.headSha}`}
            </div>
          </div>
        </div>
        <span
          className={`qa-status-badge ${statusTone}`}
          data-testid="acceptance-doc-gate-pill"
        >
          {statusLabel}
        </span>
      </header>

      {digest.changeIds.length > 1 && (
        <select
          className="qa-btn"
          aria-label={t(language, '验收变更包', 'Change package')}
          value={digest.changeId ?? ''}
          disabled={unavailable || !!returnNote}
          onChange={e => {
            setSelection(e.target.value);
            setDigest(null);
            setLoading(true);
            setHumanConfirmed(false);
            setActionMsg('');
            setVisualImages({});
            setLiveResults({});
            setLightbox(null);
          }}
        >
          <option value="" disabled>
            {t(language, '选择要验收的变更包', 'Select a change package')}
          </option>
          {digest.changeIds.map(id => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      )}
      <nav className="qa-tabs" role="tablist" aria-label="QA 验收视图">
        {(
          [
            ['overview', '验收总览', 'Overview'],
            ['text', '文本证据', 'Text Evidence'],
            ['visual', '视觉证据', 'Visual Evidence'],
            ['issues', '未解决问题', 'Open Issues'],
          ] as const
        ).map(([id, zh, en]) => (
          <button
            key={id}
            type="button"
            role="tab"
            data-testid={`qa-tab-${id}`}
            aria-selected={activeTab === id}
            className={`qa-tab-btn ${activeTab === id ? 'is-active' : ''}`}
            onClick={() => setActiveTab(id)}
          >
            <span>{t(language, zh, en)}</span>
            {id === 'issues' && totalBlockers > 0 ? (
              <span className="qa-tab-count">{totalBlockers}</span>
            ) : null}
          </button>
        ))}
      </nav>

      {/* TAB 1: 验收总览 */}
      {activeTab === 'overview' ? (
        <div
          style={{display: 'flex', flexDirection: 'column', gap: 14}}
          data-testid="qa-panel-overview"
        >
          <div className="qa-kpi-grid">
            <div className="qa-kpi-item">
              <span className="qa-kpi-label">
                {t(language, '自动化测试', 'Automated Tests')}
              </span>
              <span
                className={`qa-kpi-value ${autoTotal > 0 && autoPassed === autoTotal ? 'is-green' : ''}`}
              >
                {autoTotal > 0 ? `${autoPassed}/${autoTotal}` : '待实跑'}
              </span>
            </div>
            <div className="qa-kpi-item">
              <span className="qa-kpi-label">
                {t(language, '客观验收标准', 'Objective Criteria')}
              </span>
              <span
                className={`qa-kpi-value ${objectivePassedCount > 0 ? 'is-green' : ''}`}
              >
                {objectivePassedCount}/{objectiveTotalCount}
              </span>
            </div>
            <div className="qa-kpi-item">
              <span className="qa-kpi-label">
                {t(language, '阻断缺陷', 'Blocking Defects')}
              </span>
              <span
                className={`qa-kpi-value ${totalBlockers > 0 ? 'is-danger' : ''}`}
              >
                {totalBlockers}
              </span>
            </div>
          </div>

          <hr className="qa-divider" />

          <div className="qa-check-list">
            {effectiveChecks.map(row => {
              const isRunning =
                Boolean(row.probeId) && runningProbeId === row.probeId;
              return (
                <div key={row.id} className="qa-check-row">
                  <span className="qa-check-left">
                    <CheckStatusGlyph status={row.status} />
                    <span>{row.label}</span>
                  </span>
                  <span className="qa-check-right">
                    {row.probeId && row.status === 'pending' ? (
                      <button
                        type="button"
                        className="qa-btn-subtle"
                        disabled={unavailable}
                        onClick={() => void runProbe(row.probeId!)}
                      >
                        {isRunning ? '运行中…' : '▶ 实跑'}
                      </button>
                    ) : null}
                    <span>{row.statusText}</span>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* TAB 2: 文本证据 */}
      {activeTab === 'text' ? (
        <div
          style={{display: 'flex', flexDirection: 'column', gap: 14}}
          data-testid="qa-panel-text"
        >
          <div className="qa-doc-list">
            {digest.evidenceDocs.map(doc => (
              <button
                key={doc.id}
                type="button"
                className="qa-doc-item"
                onClick={() => onOpenFile?.(doc.filePath, 1, 80)}
              >
                <span className="qa-doc-icon" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                    <rect
                      x="3"
                      y="2"
                      width="10"
                      height="12"
                      rx="1.6"
                      stroke="currentColor"
                      strokeWidth="1.3"
                    />
                    <path
                      d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3.5"
                      stroke="currentColor"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                    />
                  </svg>
                </span>
                <div>
                  <div className="qa-doc-title">{doc.title}</div>
                  <div className="qa-doc-sub">{doc.subtitle}</div>
                </div>
              </button>
            ))}

            <button
              type="button"
              className="qa-doc-item"
              onClick={() => {
                if (onOpenDiff) {
                  onOpenDiff();
                } else {
                  const first = digest.groups[0]?.items[0];
                  if (first) {
                    onOpenFile?.(
                      first.filePath,
                      first.lineStart,
                      first.lineEnd,
                    );
                  }
                }
              }}
            >
              <span className="qa-doc-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <rect
                    x="3"
                    y="2"
                    width="10"
                    height="12"
                    rx="1.6"
                    stroke="currentColor"
                    strokeWidth="1.3"
                  />
                  <path
                    d="M5.5 6h5M5.5 9h3.5"
                    stroke="currentColor"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
              <div>
                <div className="qa-doc-title">Git Diff</div>
                <div className="qa-doc-sub">
                  {t(
                    language,
                    `候选版本代码变更（${digest.totalFiles} 个文件 · ${digest.sourceLabel}）`,
                    `Candidate code diff (${digest.totalFiles} files)`,
                  )}
                </div>
              </div>
            </button>
          </div>

          {/* CI 流水线门禁与执行结果 */}
          <div
            className="qa-exec-box"
            data-testid="acceptance-live-testbed-card"
          >
            <div className="qa-exec-head">
              <span>
                {digest.ciSummary
                  ? `${digest.ciSummary.pipelineName} · Commit ${digest.ciSummary.commitSha}`
                  : t(language, '执行结果', 'Execution Results')}
              </span>
              {digest.runnableProbes.length > 0 ? (
                <button
                  type="button"
                  className="qa-btn-subtle"
                  disabled={unavailable}
                  onClick={() => void runAllProbes()}
                >
                  {runningProbeId
                    ? t(language, '实跑中…', 'Running…')
                    : t(language, '▶ 全部实跑验证', '▶ Run All Probes')}
                </button>
              ) : null}
            </div>

            {digest.ciSummary?.jobs.length ? (
              <div
                style={{display: 'flex', flexDirection: 'column', gap: 6}}
                data-testid="acceptance-ci-jobs-list"
              >
                {digest.ciSummary.jobs.map(job => (
                  <div
                    key={job.id}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                      paddingBottom: 6,
                      borderBottom:
                        '1px solid var(--cds-hairline, rgba(0,0,0,0.06))',
                    }}
                  >
                    <div className="qa-exec-row">
                      <span>
                        <code className="qa-exec-cmd">{job.command}</code>
                      </span>
                      <span
                        style={{
                          fontSize: 11.5,
                          color:
                            job.status === 'passed'
                              ? 'var(--yj-green, #15803d)'
                              : 'var(--yj-red, #dc2626)',
                          fontWeight: 600,
                        }}
                      >
                        Exit code: {job.exitCode ?? '?'} · {job.durationMs}ms ·{' '}
                        {job.ranAt}
                      </span>
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: 'var(--cds-ink-muted, #71717a)',
                      }}
                    >
                      {job.name} — {job.summary}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            {digest.runnableProbes.length > 0 ? (
              digest.runnableProbes.map(probe => {
                const res = liveResults[probe.id];
                const isRunning = runningProbeId === probe.id;
                return (
                  <div key={probe.id}>
                    <div className="qa-exec-row">
                      <span>
                        <code className="qa-exec-cmd">{probe.command}</code>
                        <span style={{marginLeft: 8}}>
                          —{' '}
                          {res
                            ? `Exit code: ${res.exitCode ?? '?'} (${res.durationMs ?? 0}ms)`
                            : isRunning
                              ? '运行中…'
                              : '未实跑'}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="qa-btn-subtle"
                        data-testid={`run-live-probe-${probe.id}`}
                        disabled={unavailable}
                        onClick={() => void runProbe(probe.id)}
                      >
                        {isRunning ? '运行中…' : res ? '重跑' : '▶ 运行'}
                      </button>
                    </div>
                    {res?.outputExcerpt ? (
                      <pre
                        className="qa-exec-output"
                        data-testid={`live-probe-result-${probe.id}`}
                      >
                        {res.outputExcerpt}
                      </pre>
                    ) : null}
                  </div>
                );
              })
            ) : !digest.ciSummary?.jobs.length ? (
              <div style={{fontSize: 12, color: 'var(--cds-ink-muted)'}}>
                {t(
                  language,
                  '当前工作区为规格/原型阶段（未检测到 package.json 可执行脚本）。进入编码后将自动挂载实机测试命令与 CI 门禁。',
                  'No package.json scripts yet (spec/prototype phase).',
                )}
              </div>
            ) : null}
          </div>

          {/* 自然语言变更摘要 */}
          {digest.groups.length > 0 ? (
            <div
              className="qa-digest-block"
              data-testid="acceptance-change-digest-card"
            >
              <div className="qa-digest-heading">
                <span>
                  {t(
                    language,
                    '自然语言变更摘要（点击行号直达源码）',
                    'Natural-Language Change Digest',
                  )}
                </span>
                <span>{digest.totalFiles} files</span>
              </div>
              {digest.groups.map(group => (
                <div key={group.category}>
                  <div
                    style={{
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: 'var(--cds-ink-muted)',
                      marginBottom: 4,
                    }}
                  >
                    {group.category}（{group.items.length}）
                  </div>
                  <ul className="qa-digest-list">
                    {group.items.map(item => {
                      const anchor = `${item.filePath}#L${item.lineStart}${item.lineEnd > item.lineStart ? `-L${item.lineEnd}` : ''}`;
                      return (
                        <li key={item.filePath}>
                          <button
                            type="button"
                            className="qa-file-anchor"
                            onClick={() =>
                              onOpenFile?.(
                                item.filePath,
                                item.lineStart,
                                item.lineEnd,
                              )
                            }
                          >
                            {anchor}
                          </button>
                          <span>{item.summary}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* TAB 3: 视觉证据 */}
      {activeTab === 'visual' ? (
        <div
          style={{display: 'flex', flexDirection: 'column', gap: 14}}
          data-testid="qa-panel-visual"
        >
          {digest.visualArtifacts.length > 0 ? (
            <>
              <div className="qa-visual-grid">
                {digest.visualArtifacts.map(art => {
                  const dataUrl = visualImages[art.relPath];
                  return (
                    <button
                      key={art.id}
                      type="button"
                      className="qa-visual-tile"
                      onClick={() => openLightboxAt(art.relPath)}
                      title={art.relPath}
                    >
                      <div className="qa-visual-frame">
                        {dataUrl ? (
                          <img src={dataUrl} alt={art.caption} />
                        ) : (
                          <span
                            style={{
                              fontSize: 11.5,
                              color: 'var(--cds-ink-muted)',
                            }}
                          >
                            {art.relPath in visualImages
                              ? t(language, '截图加载失败', 'Image unavailable')
                              : t(
                                  language,
                                  '加载实机截图中…',
                                  'Loading image…',
                                )}
                          </span>
                        )}
                      </div>
                      <div className="qa-visual-caption">{art.caption}</div>
                    </button>
                  );
                })}
              </div>

              <div>
                <button
                  type="button"
                  className="qa-btn-subtle"
                  onClick={() => setShowPrototypePanel(v => !v)}
                >
                  {showPrototypePanel
                    ? '收起 UI Mock 5 场景原型沙箱'
                    : '展开 UI Mock 5 场景原型沙箱'}
                </button>
                {showPrototypePanel ? (
                  <div style={{marginTop: 10}}>
                    <UiMockPrototypeCard
                      sessionId={sessionId}
                      language={language}
                      onOpenFile={onOpenFile}
                    />
                  </div>
                ) : null}
              </div>
            </>
          ) : (
            <UiMockPrototypeCard
              sessionId={sessionId}
              language={language}
              onOpenFile={onOpenFile}
            />
          )}
        </div>
      ) : null}

      {/* TAB 4: 未解决问题 */}
      {activeTab === 'issues' ? (
        <div
          style={{display: 'flex', flexDirection: 'column', gap: 14}}
          data-testid="qa-panel-issues"
        >
          {totalBlockers === 0 ? (
            <div className="qa-issue-ok">
              <CheckStatusGlyph status="passed" />
              <span>
                {t(
                  language,
                  '无未解决的阻断级缺陷',
                  'No unresolved blocking defects',
                )}
              </span>
            </div>
          ) : (
            <div className="qa-blocker-list">
              {digest.openBlockers.map(b => {
                const anchor =
                  b.filePath && b.lineStart
                    ? `${b.filePath}#L${b.lineStart}${b.lineEnd && b.lineEnd > b.lineStart ? `-L${b.lineEnd}` : ''}`
                    : b.filePath;
                return (
                  <div key={b.id} className="qa-blocker-item">
                    <div className="qa-blocker-meta">
                      <span className="qa-status-badge is-blocked">
                        {b.severity.toUpperCase()}
                      </span>
                      <strong>{b.author}</strong>
                      {anchor && b.filePath ? (
                        <button
                          type="button"
                          className="qa-file-anchor"
                          onClick={() =>
                            onOpenFile?.(b.filePath!, b.lineStart, b.lineEnd)
                          }
                        >
                          {anchor}
                        </button>
                      ) : null}
                    </div>
                    <div>{b.title}</div>
                    {b.revisionPinId && (
                      <button
                        className="qa-btn"
                        type="button"
                        disabled={unavailable}
                        onClick={() =>
                          void saveAction(async () => {
                            await v4Api.updatePin(sessionId, b.id, {
                              status: 'resolved',
                            });
                            await load();
                          })
                        }
                      >
                        {t(language, '标记已解决', 'Mark resolved')}
                      </button>
                    )}
                  </div>
                );
              })}
              {failedLiveProbes.map(fp => (
                <div key={fp.id} className="qa-blocker-item">
                  <div className="qa-blocker-meta">
                    <span className="qa-status-badge is-blocked">
                      PROBE FAIL
                    </span>
                    <strong>{fp.title}</strong>
                    <code>exit {fp.exitCode ?? 1}</code>
                  </div>
                  <div>{fp.outputExcerpt?.split('\n').slice(-2).join(' ')}</div>
                </div>
              ))}
            </div>
          )}

          <hr className="qa-divider" />

          <div className="qa-confirm-section">
            <div className="qa-confirm-heading">
              {t(language, '需要用户确认', 'Requires User Confirmation')}
            </div>
            {digest.humanConfirmItems.map(item => (
              <p key={item} className="qa-confirm-text">
                {item}
              </p>
            ))}
          </div>
        </div>
      ) : null}

      {/* Inline Return Note Input */}
      {showReturnBox ? (
        <div className="qa-return-box">
          <textarea
            className="qa-return-input"
            placeholder={t(
              language,
              '填写需要退回修改的具体问题与预期效果…',
              'Describe required revisions…',
            )}
            value={returnNote}
            disabled={saving}
            maxLength={4000}
            onChange={e => setReturnNote(e.target.value)}
          />
          <div style={{display: 'flex', justifyContent: 'flex-end', gap: 8}}>
            <button
              type="button"
              className="qa-btn"
              onClick={() => setShowReturnBox(false)}
            >
              {t(language, '取消', 'Cancel')}
            </button>
            <button
              type="button"
              className="qa-btn is-primary"
              disabled={!returnNote.trim() || unavailable || needsChange}
              onClick={() => void handleSubmitReturn()}
            >
              {t(language, '提交退回意见', 'Submit Revision Note')}
            </button>
          </div>
        </div>
      ) : null}

      {actionMsg ? (
        <div style={{fontSize: 12, color: 'var(--cds-ink-secondary)'}}>
          {actionMsg}
        </div>
      ) : null}

      <hr className="qa-divider" />

      {/* Footer Actions — matches reference screenshots */}
      <footer className="qa-footer">
        {onToggleFullReport ? (
          <button
            type="button"
            className="qa-btn"
            data-testid="qa-toggle-full-report-btn"
            onClick={onToggleFullReport}
          >
            {showFullReport
              ? t(language, '收起完整报告', 'Hide Full Report')
              : t(language, '查看完整报告', 'View Full Report')}
          </button>
        ) : null}
        <button
          type="button"
          className="qa-btn"
          disabled={unavailable || needsChange}
          onClick={() => setShowReturnBox(v => !v)}
        >
          {t(language, '退回修改', 'Return for Revision')}
        </button>
        <button
          type="button"
          className="qa-btn is-primary"
          data-testid="qa-confirm-delivery-btn"
          disabled={!canConfirm}
          title={
            !deliveryReady
              ? t(
                  language,
                  '请先生成交付分支',
                  'Generate the delivery branch first',
                )
              : totalBlockers > 0
                ? t(
                    language,
                    '存在未解决的阻断项，请先在「未解决问题」中清零后再确认交付',
                    'Resolve all blocking items before confirming delivery',
                  )
                : undefined
          }
          onClick={() => void handleConfirmClick()}
        >
          {humanConfirmed
            ? t(language, '已确认交付', 'Delivered')
            : t(language, '确认交付', 'Confirm Delivery')}
        </button>
      </footer>

      {lightbox ? (
        <ImageCarouselLightbox
          images={lightbox.images}
          activeIndex={lightbox.index}
          language={language}
          onClose={() => setLightbox(null)}
          onChangeIndex={idx =>
            setLightbox(prev => (prev ? {...prev, index: idx} : null))
          }
        />
      ) : null}
    </section>
  );
}
