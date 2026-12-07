import {useCallback, useEffect, useState, type ReactElement} from 'react';
import type {
  DocAnnotationGateStatus,
  DocAnnotationRole,
  DocAnnotationSeverity,
  DocAnnotationsResponse,
  DocReviewAnnotation,
} from '../../../../shared/doc-review-annotations.ts';
import {v4Fetch} from '../../api/v4-client.ts';
import {t, type StudioLang} from './studioLocale.ts';

const ROLE_LABELS: Readonly<Record<DocAnnotationRole, [string, string]>> = {
  human: ['人类', 'Human'],
  chief: ['主 Bot', 'Chief'],
  pm: ['PM', 'PM'],
  architect: ['架构', 'Architect'],
  critic: ['审校', 'Critic'],
  qa: ['QA', 'QA'],
};

const STANCE_LABELS: Readonly<Record<'agree' | 'revise' | 'disagree', string>> =
  {
    agree: '同意',
    revise: '需修订',
    disagree: '反对',
  };

export function DocAnnotationsBanner({
  sessionId,
  filePath,
  language,
}: {
  readonly sessionId: string;
  readonly filePath: string;
  readonly language: StudioLang;
}): ReactElement {
  const [items, setItems] = useState<readonly DocReviewAnnotation[]>([]);
  const [gate, setGate] = useState<DocAnnotationGateStatus | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [adding, setAdding] = useState(false);
  const [lineRange, setLineRange] = useState('1');
  const [severity, setSeverity] = useState<DocAnnotationSeverity>('blocking');
  const [claim, setClaim] = useState('');
  const [proposedFix, setProposedFix] = useState('');
  const [resolveTargetId, setResolveTargetId] = useState<string | null>(null);
  const [resolveNote, setResolveNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const apiBase = `/api/v4/sessions/${encodeURIComponent(sessionId)}/doc-annotations`;

  const load = useCallback(async () => {
    try {
      const res = await v4Fetch<DocAnnotationsResponse>(
        `${apiBase}?file=${encodeURIComponent(filePath)}`,
      );
      setItems(res.annotations);
      setGate(res.gate);
      if (res.annotations.some(a => a.status === 'open')) {
        setExpanded(true);
      }
      setError('');
    } catch {
      // Non-workspace or unavailable session: keep silent.
    }
  }, [apiBase, filePath]);

  useEffect(() => {
    void load();
  }, [load]);

  const openBlockers = items.filter(
    i =>
      i.status === 'open' &&
      (i.severity === 'blocking' || i.severity === 'veto'),
  );

  async function handleCreate(): Promise<void> {
    if (!claim.trim()) return;
    setBusy(true);
    setError('');
    try {
      const parts = lineRange.split(/[-~:]/).map(s => Number(s.trim()));
      const lineStart =
        Number.isFinite(parts[0]) && parts[0]! > 0 ? parts[0]! : 1;
      const lineEnd =
        parts[1] && Number.isFinite(parts[1]) && parts[1] >= lineStart
          ? parts[1]
          : lineStart;
      await v4Fetch(apiBase, {
        method: 'POST',
        body: {
          filePath,
          lineStart,
          lineEnd,
          severity,
          raisedById: 'human',
          raisedByName: t(language, '人类评审', 'Human Reviewer'),
          claim: claim.trim(),
          proposedFix: proposedFix.trim(),
        },
      });
      setClaim('');
      setProposedFix('');
      setAdding(false);
      setExpanded(true);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleVote(
    annId: string,
    role: DocAnnotationRole,
    stance: 'agree' | 'revise' | 'disagree',
  ): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await v4Fetch(`${apiBase}/${encodeURIComponent(annId)}/vote`, {
        method: 'POST',
        body: {
          actorId: role,
          actorName: ROLE_LABELS[role][language === 'en' ? 1 : 0],
          role,
          stance,
          note: '',
        },
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleResolve(
    annId: string,
    status: 'resolved' | 'rejected',
  ): Promise<void> {
    if (!resolveNote.trim()) {
      setError(
        t(
          language,
          '关闭批注前必须写一句决议留痕说明。',
          'Resolution note is required.',
        ),
      );
      return;
    }
    setBusy(true);
    setError('');
    try {
      await v4Fetch(`${apiBase}/${encodeURIComponent(annId)}/resolve`, {
        method: 'POST',
        body: {
          status,
          resolvedBy: t(language, '人类负责人', 'Human Owner'),
          actorRole: 'human',
          resolutionNote: resolveNote.trim(),
        },
      });
      setResolveTargetId(null);
      setResolveNote('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      data-testid="doc-annotations-banner"
      style={{
        marginBottom: 14,
        padding: '8px 12px',
        borderRadius: 10,
        border: '1px solid var(--mp-border-subtle, #e2e8f0)',
        background: 'var(--mp-surface-subtle, #f8fafc)',
        fontSize: 12,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            background: 'none',
            border: 'none',
            padding: 0,
            cursor: 'pointer',
            color: 'var(--mp-text-primary, #111827)',
            fontWeight: 600,
            fontSize: 12,
          }}
        >
          <span
            style={{
              display: 'inline-block',
              width: 8,
              height: 8,
              borderRadius: '50%',
              background:
                openBlockers.length > 0
                  ? 'var(--mp-status-danger, #dc2626)'
                  : 'var(--mp-status-success, #16a34a)',
            }}
          />
          {openBlockers.length > 0
            ? t(
                language,
                `文档评审门禁：${openBlockers.length} 条阻塞批注待全员决议（未决议不可通过审批）`,
                `Review gate: ${openBlockers.length} blocking marker(s) pending consensus`,
              )
            : t(
                language,
                `文档评审门禁通过 · 历史批注 ${items.length} 条`,
                `Review gate passed · ${items.length} annotation(s)`,
              )}
          {gate && !gate.ok && openBlockers.length === 0 ? (
            <span
              style={{
                color: 'var(--mp-status-warning, #d97706)',
                fontWeight: 500,
              }}
            >
              {t(
                language,
                `（本项目其他文档尚有 ${gate.openBlockingCount + gate.openVetoCount} 条阻塞项）`,
                `(${gate.openBlockingCount + gate.openVetoCount} open in other docs)`,
              )}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          className="cds-btn is-sm"
          data-testid="doc-annotation-add-btn"
          onClick={() => {
            setAdding(v => !v);
            setExpanded(true);
          }}
          style={{whiteSpace: 'nowrap', flexShrink: 0}}
        >
          {adding
            ? t(language, '取消', 'Cancel')
            : t(language, '+ 标记批注', '+ Mark Issue')}
        </button>
      </div>

      {error ? (
        <p
          style={{margin: '6px 0 0', color: 'var(--mp-status-danger, #dc2626)'}}
        >
          {error}
        </p>
      ) : null}

      {adding ? (
        <div
          style={{
            marginTop: 10,
            paddingTop: 10,
            borderTop: '1px solid var(--mp-border-subtle, #e2e8f0)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{display: 'flex', gap: 8, alignItems: 'center'}}>
            <input
              type="text"
              className="sd-input"
              style={{width: 110}}
              value={lineRange}
              onChange={e => setLineRange(e.target.value)}
              placeholder="L12-18"
              aria-label={t(language, '行号范围', 'Line range')}
            />
            <select
              className="sd-input"
              style={{width: 130}}
              value={severity}
              onChange={e =>
                setSeverity(e.target.value as DocAnnotationSeverity)
              }
              aria-label={t(language, '严重度', 'Severity')}
            >
              <option value="blocking">BLOCKING（阻塞审批）</option>
              <option value="veto">VETO（须人类拍板）</option>
              <option value="advisory">ADVISORY（建议项）</option>
            </select>
          </div>
          <input
            type="text"
            className="sd-input"
            value={claim}
            onChange={e => setClaim(e.target.value)}
            placeholder={t(
              language,
              '指出具体问题或反例（必填）',
              'Describe the concrete defect or counterexample',
            )}
          />
          <input
            type="text"
            className="sd-input"
            value={proposedFix}
            onChange={e => setProposedFix(e.target.value)}
            placeholder={t(
              language,
              '最小修订建议（选填）',
              'Minimal proposed fix (optional)',
            )}
          />
          <div>
            <button
              type="button"
              className="cds-btn is-sm is-primary"
              disabled={busy || !claim.trim()}
              onClick={() => void handleCreate()}
            >
              {t(language, '提交批注并触发决议门禁', 'Add Review Marker')}
            </button>
          </div>
        </div>
      ) : null}

      {expanded && items.length > 0 ? (
        <div
          style={{
            marginTop: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {items.map(item => {
            const votedRoles = new Set(item.votes.map(v => v.role));
            const missingRoles = item.requiredRoles.filter(
              r => !votedRoles.has(r),
            );
            const isOpen = item.status === 'open';
            return (
              <div
                key={item.id}
                data-testid={`doc-annotation-${item.id}`}
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--mp-border-subtle, #e2e8f0)',
                  background: 'var(--mp-surface-card, #ffffff)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    marginBottom: 4,
                  }}
                >
                  <span style={{fontWeight: 600}}>
                    <code style={{marginRight: 6}}>
                      {item.severity.toUpperCase()}
                    </code>
                    <code style={{marginRight: 6}}>
                      L{item.lineStart}
                      {item.lineEnd > item.lineStart ? `-L${item.lineEnd}` : ''}
                    </code>
                    {item.raisedByName}
                  </span>
                  <span
                    style={{
                      fontSize: 11,
                      padding: '1px 6px',
                      borderRadius: 999,
                      background: isOpen
                        ? 'rgba(220, 38, 38, 0.1)'
                        : 'rgba(22, 163, 74, 0.12)',
                      color: isOpen
                        ? 'var(--mp-status-danger, #b91c1c)'
                        : 'var(--mp-status-success, #15803d)',
                    }}
                  >
                    {item.status === 'open'
                      ? t(language, '待决议', 'Open')
                      : item.status === 'resolved'
                        ? t(language, '已采纳关闭', 'Resolved')
                        : t(language, '已驳回留痕', 'Rejected')}
                  </span>
                </div>

                <div style={{marginBottom: 4, lineHeight: 1.5}}>
                  {item.claim}
                </div>
                {item.proposedFix ? (
                  <div
                    style={{
                      fontSize: 11,
                      color: 'var(--mp-text-muted, #64748b)',
                      marginBottom: 6,
                    }}
                  >
                    {t(language, '建议：', 'Fix: ')}
                    {item.proposedFix}
                  </div>
                ) : null}

                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 6,
                    alignItems: 'center',
                    marginBottom: isOpen ? 6 : 0,
                  }}
                >
                  {item.votes.map(v => (
                    <span
                      key={v.role}
                      style={{
                        fontSize: 11,
                        padding: '1px 6px',
                        borderRadius: 6,
                        background: 'var(--mp-surface-subtle, #f1f5f9)',
                      }}
                    >
                      {ROLE_LABELS[v.role][language === 'en' ? 1 : 0]} ·{' '}
                      {STANCE_LABELS[v.stance]}
                    </span>
                  ))}
                  {isOpen && missingRoles.length > 0 ? (
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--mp-status-warning, #b45309)',
                      }}
                    >
                      {t(language, '待表态：', 'Pending: ')}
                      {missingRoles
                        .map(r => ROLE_LABELS[r][language === 'en' ? 1 : 0])
                        .join(' / ')}
                    </span>
                  ) : null}
                </div>

                {item.resolutionNote ? (
                  <div
                    style={{
                      fontSize: 11,
                      color: 'var(--mp-text-muted, #475569)',
                      marginTop: 4,
                    }}
                  >
                    {t(language, '决议留痕：', 'Decision: ')}
                    {item.resolutionNote}（{item.resolvedBy}）
                  </div>
                ) : null}

                {isOpen ? (
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 6,
                      marginTop: 6,
                    }}
                  >
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      disabled={busy}
                      onClick={() => void handleVote(item.id, 'human', 'agree')}
                    >
                      {t(language, '表态：同意修订', 'Vote: Agree')}
                    </button>
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      disabled={busy}
                      onClick={() =>
                        setResolveTargetId(
                          resolveTargetId === item.id ? null : item.id,
                        )
                      }
                    >
                      {t(language, '拍板决议关闭…', 'Finalize Decision…')}
                    </button>
                  </div>
                ) : null}

                {isOpen && resolveTargetId === item.id ? (
                  <div
                    style={{
                      marginTop: 8,
                      display: 'flex',
                      gap: 6,
                      alignItems: 'center',
                    }}
                  >
                    <input
                      type="text"
                      className="sd-input"
                      style={{flex: 1}}
                      value={resolveNote}
                      onChange={e => setResolveNote(e.target.value)}
                      placeholder={t(
                        language,
                        '填写一句话最终决议留痕…',
                        'One-line final decision note…',
                      )}
                    />
                    <button
                      type="button"
                      className="cds-btn is-sm is-primary"
                      disabled={busy || !resolveNote.trim()}
                      onClick={() => void handleResolve(item.id, 'resolved')}
                    >
                      {t(language, '采纳关闭', 'Resolve')}
                    </button>
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      disabled={busy || !resolveNote.trim()}
                      onClick={() => void handleResolve(item.id, 'rejected')}
                    >
                      {t(language, '驳回留痕', 'Reject')}
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
