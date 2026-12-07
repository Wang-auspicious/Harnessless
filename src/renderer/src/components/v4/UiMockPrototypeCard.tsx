import {useRef, useState, type ReactElement} from 'react';
import {v4Fetch} from '../../api/v4-client.ts';
import {t, type StudioLang} from './studioLocale.ts';

interface PrototypeResponse {
  readonly projectName: string;
  readonly changeId: string;
  readonly prototypeRelPath: string;
  readonly html: string;
  readonly scenarios: readonly {
    readonly id: string;
    readonly label: string;
  }[];
  readonly generatedAt: string;
}

export function UiMockPrototypeCard({
  sessionId,
  language,
}: {
  readonly sessionId: string;
  readonly language: StudioLang;
}): ReactElement {
  const [proto, setProto] = useState<PrototypeResponse | null>(null);
  const [activeScenario, setActiveScenario] = useState('normal');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  async function generatePrototype(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const data = await v4Fetch<PrototypeResponse>(
        `/api/v4/sessions/${encodeURIComponent(sessionId)}/mock-prototype`,
        {method: 'POST', body: {scenario: activeScenario}},
      );
      setProto(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function switchScenario(id: string): void {
    setActiveScenario(id);
    iframeRef.current?.contentWindow?.postMessage(
      {type: 'SET_MOCK_SCENARIO', scenario: id},
      '*',
    );
  }

  return (
    <div
      className="sd-card"
      style={{padding: '12px 14px'}}
      data-testid="ui-mock-prototype-card"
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
              'UI Mock 原型自动预览 & API 场景 Mock',
              'UI Mock Prototype Auto-Preview & API Scenario Mock',
            )}
          </strong>
          <div style={{fontSize: 11, color: 'var(--mp-text-muted, #64748b)'}}>
            {t(
              language,
              '在隔离沙箱中一键切换正常 / 空态 / 超长溢出 / 403 / 504 场景，30 秒确认交互方向',
              'Switch normal / empty / overflow / 403 / 504 states live in a sandboxed preview',
            )}
          </div>
        </div>
        <button
          type="button"
          className="cds-btn is-sm is-primary"
          data-testid="generate-mock-prototype-btn"
          disabled={busy}
          onClick={() => void generatePrototype()}
        >
          {busy
            ? t(language, '生成中…', 'Building…')
            : proto
              ? t(language, '刷新原型', 'Refresh Prototype')
              : t(
                  language,
                  '▶ 生成并预览 Mock 原型',
                  '▶ Build & Preview Mock Prototype',
                )}
        </button>
      </div>

      {error ? (
        <p
          style={{
            margin: '4px 0',
            fontSize: 12,
            color: 'var(--mp-status-danger, #dc2626)',
          }}
        >
          {error}
        </p>
      ) : null}

      {proto ? (
        <div>
          <div
            style={{display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8}}
          >
            {proto.scenarios.map(s => (
              <button
                key={s.id}
                type="button"
                className={`cds-btn is-sm ${activeScenario === s.id ? 'is-primary' : ''}`}
                onClick={() => switchScenario(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>
          <iframe
            ref={iframeRef}
            title={`Mock Prototype ${proto.changeId}`}
            sandbox="allow-scripts"
            srcDoc={proto.html}
            style={{
              width: '100%',
              height: 290,
              border: '1px solid var(--mp-border-subtle, #e2e8f0)',
              borderRadius: 8,
              background: '#ffffff',
            }}
          />
          <div
            style={{
              marginTop: 6,
              fontSize: 11,
              color: 'var(--mp-text-muted, #64748b)',
            }}
          >
            {t(language, '落盘产物：', 'Artifact: ')}
            <code>{proto.prototypeRelPath}</code>
          </div>
        </div>
      ) : null}
    </div>
  );
}
