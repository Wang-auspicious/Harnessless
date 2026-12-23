import {useCallback, useEffect, useState, type ReactElement} from 'react';
import {v4Fetch} from '../../api/v4-client.ts';
import {t, type StudioLang} from './studioLocale.ts';

interface PrototypeScenario {
  readonly id: string;
  readonly label: string;
  readonly httpStatus: number;
  readonly latencyMs: number;
  readonly description: string;
}

interface PrototypeStagePayload {
  readonly changeId: string;
  readonly status: 'not_started' | 'drafting' | 'in_review' | 'approved';
  readonly summary: string;
  readonly prototypeRelPath: string;
  readonly customAuthored: boolean;
  readonly approvedAt?: string;
  readonly updatedAt: string;
}

interface PrototypeResponse {
  readonly persisted?: boolean;
  readonly projectName: string;
  readonly changeId: string;
  readonly prototypeRelPath: string;
  readonly customAuthored?: boolean;
  readonly stage?: PrototypeStagePayload;
  readonly extractedReqs: readonly {
    readonly id: string;
    readonly title: string;
  }[];
  readonly html: string;
  readonly scenarios: readonly PrototypeScenario[];
  readonly generatedAt: string;
}

export function UiMockPrototypeCard({
  sessionId,
  language,
  onOpenFile,
}: {
  readonly sessionId: string;
  readonly language: StudioLang;
  readonly onOpenFile?: (
    filePath: string,
    lineStart?: number,
    lineEnd?: number,
  ) => void;
}): ReactElement {
  const [proto, setProto] = useState<PrototypeResponse | null>(null);
  const [activeScenario, setActiveScenario] = useState('normal');
  const [viewportMode, setViewportMode] = useState<'desktop' | 'mobile'>(
    'desktop',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadPrototype = useCallback(
    async (scenario: string, regenerate = false) => {
      setBusy(true);
      setError('');
      try {
        const data = await v4Fetch<PrototypeResponse>(
          `/api/v4/sessions/${encodeURIComponent(sessionId)}/mock-prototype`,
          regenerate ? {method: 'POST', body: {scenario}} : {method: 'GET'},
        );
        setProto(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [sessionId],
  );

  useEffect(() => {
    void loadPrototype('normal', false);
  }, [loadPrototype]);

  const activeMeta =
    proto?.scenarios.find(s => s.id === activeScenario) ?? proto?.scenarios[0];
  const reqs = proto?.extractedReqs ?? [];
  const stage = proto?.stage;
  const isCustomProto = Boolean(proto?.customAuthored || stage?.customAuthored);

  return (
    <div className="qa-mock-card" data-testid="ui-mock-prototype-card">
      <div className="qa-mock-head">
        <div>
          <strong className="qa-mock-title">
            {isCustomProto
              ? t(language, '交互原型预览', 'Interactive Prototype Preview')
              : t(
                  language,
                  'UI Mock 交互原型（5 场景隔离沙箱）',
                  'UI Mock Prototype (5-Scenario Sandbox)',
                )}
          </strong>
          <div className="qa-mock-sub">
            {isCustomProto
              ? stage?.summary ||
                t(
                  language,
                  '支持桌面与手机视口预览；如需调整，直接在主对话里提修改意见即可',
                  'Preview desktop and mobile layouts; discuss any revisions directly in chat',
                )
              : t(
                  language,
                  '直读 PRD 需求实时切换正常 / 空态 / 超长溢出 / 403 / 504 边界态',
                  'Live interactive preview across normal, empty, overflow, 403, and 504 states',
                )}
          </div>
        </div>
        <div className="qa-mock-head-actions">
          {isCustomProto ? (
            <>
              <button
                type="button"
                className={`qa-btn-subtle${viewportMode === 'desktop' ? ' is-active' : ''}`}
                onClick={() => setViewportMode('desktop')}
              >
                {t(language, '桌面', 'Desktop')}
              </button>
              <button
                type="button"
                className={`qa-btn-subtle${viewportMode === 'mobile' ? ' is-active' : ''}`}
                onClick={() => setViewportMode('mobile')}
              >
                {t(language, '手机 390px', 'Mobile 390px')}
              </button>
            </>
          ) : null}
          {proto && proto.persisted !== false && onOpenFile ? (
            <button
              type="button"
              className="qa-btn-subtle"
              onClick={() => onOpenFile(proto.prototypeRelPath, 1, 80)}
            >
              {t(language, '打开源码', 'View HTML')}
            </button>
          ) : null}
          {!isCustomProto ? (
            <button
              type="button"
              className="qa-btn-subtle"
              data-testid="generate-mock-prototype-btn"
              disabled={busy}
              onClick={() => void loadPrototype(activeScenario, true)}
            >
              {busy
                ? t(language, '生成中…', 'Building…')
                : t(language, '重新生成原型', 'Rebuild Prototype')}
            </button>
          ) : null}
        </div>
      </div>

      {error ? <p className="qa-error-line">{error}</p> : null}

      {proto && isCustomProto ? (
        <div className="qa-mock-body">
          <div
            style={{
              display: 'flex',
              justifyContent: 'center',
              padding: 10,
              borderRadius: 'var(--cds-radius--lg)',
              border: '1px solid var(--mp-rule)',
              background: 'var(--ac-panel-bg)',
            }}
          >
            <iframe
              title={`${proto.projectName} interactive prototype`}
              srcDoc={proto.html}
              sandbox="allow-scripts"
              data-testid="visual-prototype-iframe"
              style={{
                width: viewportMode === 'mobile' ? 390 : '100%',
                height: viewportMode === 'mobile' ? 680 : 520,
                border: '1px solid var(--mp-rule)',
                borderRadius: 'var(--cds-radius)',
                background: 'var(--ac-app-bg)',
              }}
            />
          </div>

          <div className="qa-mock-foot" style={{marginTop: 8}}>
            <span>{t(language, '原型文件：', 'Prototype: ')}</span>
            <code>{proto.prototypeRelPath}</code>
            {stage?.status === 'approved' ? (
              <span style={{marginLeft: 8, fontWeight: 600}}>
                · {t(language, '已定稿', 'Confirmed')}
              </span>
            ) : null}
          </div>
        </div>
      ) : proto ? (
        <div className="qa-mock-body">
          <div className="qa-mock-pills" role="tablist">
            {proto.scenarios.map(s => (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={activeScenario === s.id}
                className={`qa-mock-pill ${activeScenario === s.id ? 'is-active' : ''}`}
                onClick={() => setActiveScenario(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>

          <div
            className="qa-mock-stage"
            data-testid="ui-mock-prototype-stage"
            data-scenario={activeScenario}
          >
            <div className="qa-mock-stage-bar">
              <span>
                <strong>{proto.projectName}</strong>
                <span className="qa-mock-change-id"> ({proto.changeId})</span>
              </span>
              {activeMeta ? (
                <code className="qa-mock-http-tag">
                  HTTP {activeMeta.httpStatus} · {activeMeta.latencyMs}ms
                </code>
              ) : null}
            </div>

            {activeMeta ? (
              <div className="qa-mock-desc">{activeMeta.description}</div>
            ) : null}

            {activeScenario === 'forbidden_403' ? (
              <div className="qa-mock-alert is-danger">
                <strong>权限拒收 (403)</strong>
                <p>
                  HTTP 403 Forbidden:
                  当前令牌无权访问该资源域，已安全拦截且未泄漏敏感堆栈。
                </p>
                <button
                  type="button"
                  className="qa-btn-subtle"
                  onClick={() => setActiveScenario('normal')}
                >
                  切回正常态 (200)
                </button>
              </div>
            ) : activeScenario === 'timeout_504' ? (
              <div className="qa-mock-alert is-warn">
                <strong>网络超时故障注入 (504)</strong>
                <p>
                  HTTP 504 Gateway Timeout: 上游依赖响应超过
                  1200ms，请重试或切换降级路径。
                </p>
                <button
                  type="button"
                  className="qa-btn-subtle"
                  onClick={() => setActiveScenario('normal')}
                >
                  重试并恢复正常态
                </button>
              </div>
            ) : activeScenario === 'empty' ? (
              <div className="qa-mock-empty">
                <strong>当前列表为空 (N=0)</strong>
                <p>
                  暂无记录。点击下方按钮初始化第一条数据，校验空态引导与防空指针。
                </p>
                <button
                  type="button"
                  className="qa-btn-subtle"
                  onClick={() => setActiveScenario('normal')}
                >
                  载入示例数据
                </button>
              </div>
            ) : (
              <div className="qa-mock-rows">
                {reqs.map(item => (
                  <div key={item.id} className="qa-mock-row">
                    <span className="qa-mock-row-title">
                      {activeScenario === 'long_text'
                        ? `${item.title} — 超长边界验证文本：验证极窄视口与多语言长路径 src/main/verification/protocol-loopback-sinks/very-long-segment-name.ts 下的自动换行与零横向溢出`
                        : item.title}
                    </span>
                    <code className="qa-mock-req-badge">{item.id}</code>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="qa-mock-foot">
            <span>{t(language, '落盘产物：', 'Artifact: ')}</span>
            <code>{proto.prototypeRelPath}</code>
          </div>
        </div>
      ) : null}
    </div>
  );
}
