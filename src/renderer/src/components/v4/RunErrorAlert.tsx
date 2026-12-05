import {useState, type ReactElement} from 'react';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface RunErrorAlertProps {
  readonly message: string;
  readonly language: StudioLang;
  readonly onDismiss: () => void;
}

interface ParsedError {
  readonly kind: 'config' | 'execution';
  readonly summary: string;
  readonly detail: string;
}

const CONFIG_PATTERN =
  /unauthorized|not authenticated|not logged in|invalid.?api.?key|\b401\b|\b403\b|sign-in required|not configured|configuration|missing.*key|invalid.*key/;
const RATE_PATTERN =
  /\b429\b|rate.?limit|quota|too many requests|resource.?exhausted|retry.?after/i;

function parseError(message: string): ParsedError {
  const lines = message
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const detail = lines.slice(1).join('\n') || message;
  const first = lines[0] ?? message;
  if (CONFIG_PATTERN.test(first))
    return {kind: 'config', summary: first, detail};
  if (RATE_PATTERN.test(message))
    return {
      kind: 'execution',
      summary: `Rate limit reached: ${first}`,
      detail,
    };
  return {kind: 'execution', summary: first, detail};
}

export function RunErrorAlert({
  message,
  language,
  onDismiss,
}: RunErrorAlertProps): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const parsed = parseError(message);
  const kindLabel =
    parsed.kind === 'config'
      ? t(language, '配置错误', 'Configuration error')
      : t(language, '执行错误', 'Execution error');
  return (
    <div
      className={`mpw-run-error is-${parsed.kind}`}
      role="alert"
      data-testid="run-error-alert"
    >
      <div className="mpw-run-error-head">
        <CdsIcon name="WarningCircle" size="sm" />
        <span className="mpw-run-error-kind">{kindLabel}</span>
        <span className="mpw-run-error-summary">{parsed.summary}</span>
        <button
          type="button"
          className="mpw-run-error-action"
          onClick={onDismiss}
          aria-label={t(language, '关闭', 'Dismiss')}
        >
          <CdsIcon name="X" size="xs" />
        </button>
      </div>
      {parsed.detail ? (
        <details
          className="mpw-run-error-details"
          open={expanded}
          onToggle={event => setExpanded(event.currentTarget.open)}
        >
          <summary>
            <CdsIcon name={expanded ? 'CaretDown' : 'CaretRight'} size="xs" />
            {t(language, '查看原始详情', 'View raw details')}
          </summary>
          <pre>{parsed.detail}</pre>
          <button
            type="button"
            className="mpw-run-error-action is-copy"
            onClick={() => {
              void navigator.clipboard?.writeText(message).then(
                () => setCopied(true),
                () => setCopied(false),
              );
            }}
          >
            <CdsIcon name="Copy" size="xs" />
            {copied
              ? t(language, '已复制', 'Copied')
              : t(language, '复制错误', 'Copy error')}
          </button>
        </details>
      ) : null}
    </div>
  );
}
