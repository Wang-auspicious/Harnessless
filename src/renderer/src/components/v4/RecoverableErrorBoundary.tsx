import {
  Component,
  type ErrorInfo,
  type ReactElement,
  type ReactNode,
} from 'react';
import {isLazyChunkLoadError} from '../../lib/lazy-with-retry.ts';
import {t, type StudioLang} from './studioLocale.ts';

export interface RecoverableErrorBoundaryProps {
  readonly boundaryId: string;
  readonly children: ReactNode;
  readonly language?: StudioLang;
  readonly resetKey?: string | number | boolean | null;
  readonly compact?: boolean;
  readonly title?: string;
  readonly description?: string;
  readonly onReset?: () => void;
}

interface RecoverableErrorBoundaryState {
  readonly error: Error | null;
  readonly resetKey: RecoverableErrorBoundaryProps['resetKey'];
  readonly retryNonce: number;
}

export class RecoverableErrorBoundary extends Component<
  RecoverableErrorBoundaryProps,
  RecoverableErrorBoundaryState
> {
  override state: RecoverableErrorBoundaryState = {
    error: null,
    resetKey: this.props.resetKey,
    retryNonce: 0,
  };

  static getDerivedStateFromProps(
    props: RecoverableErrorBoundaryProps,
    state: RecoverableErrorBoundaryState,
  ): Partial<RecoverableErrorBoundaryState> | null {
    if (props.resetKey !== state.resetKey) {
      return {error: null, resetKey: props.resetKey};
    }
    return null;
  }

  static getDerivedStateFromError(
    error: Error,
  ): Partial<RecoverableErrorBoundaryState> {
    return {error};
  }

  override componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error(
      `[RecoverableErrorBoundary:${this.props.boundaryId}] contained render crash`,
      error,
      errorInfo,
    );
  }

  private readonly handleRetry = (): void => {
    this.setState(prev => ({error: null, retryNonce: prev.retryNonce + 1}));
    this.props.onReset?.();
  };

  private readonly handleReloadApp = (): void => {
    try {
      window.location.reload();
    } catch {
      this.handleRetry();
    }
  };

  override render(): ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }
    const language: StudioLang = this.props.language ?? 'zh-CN';
    const chunkFailure = isLazyChunkLoadError(this.state.error);
    const title =
      this.props.title ??
      (chunkFailure
        ? t(
            language,
            '界面模块资源已更新或加载失败',
            'View module failed to load',
          )
        : t(
            language,
            '当前局部视图发生异常',
            'This view hit a rendering error',
          ));
    const description =
      this.props.description ??
      (chunkFailure
        ? t(
            language,
            '本地构建资源可能已更新。点击刷新界面即可加载最新版本，其余对话数据不受影响。',
            'Local assets may have updated. Reload the window to restore this view.',
          )
        : t(
            language,
            '其余界面仍在正常运行。可以重试该区域或切换到其他视图。',
            'The rest of the app is still running. Retry this surface or switch views.',
          ));
    const detail = this.state.error.message?.trim();

    return (
      <div
        role="alert"
        data-testid={`error-boundary-${this.props.boundaryId}`}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          padding: this.props.compact ? '18px 16px' : '40px 24px',
          minHeight: this.props.compact ? 120 : 240,
          height: '100%',
          textAlign: 'center',
          color: 'var(--text-secondary, #52525b)',
        }}
      >
        <div
          style={{
            fontSize: 14,
            fontWeight: 600,
            color: 'var(--text-primary, #18181b)',
          }}
        >
          {title}
        </div>
        <div style={{fontSize: 12.5, maxWidth: 420, lineHeight: 1.55}}>
          {description}
        </div>
        {detail && !chunkFailure ? (
          <code
            style={{
              fontSize: 11,
              maxWidth: 460,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              padding: '3px 8px',
              borderRadius: 6,
              background: 'var(--bg-subtle, rgba(0,0,0,0.04))',
              color: 'var(--text-tertiary, #71717a)',
            }}
            title={detail}
          >
            {detail}
          </code>
        ) : null}
        <div style={{display: 'flex', gap: 8, marginTop: 4}}>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={this.handleRetry}
          >
            {t(language, '重试当前视图', 'Retry view')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={this.handleReloadApp}
          >
            {t(language, '刷新窗口', 'Reload window')}
          </button>
        </div>
      </div>
    );
  }
}

export function PaneLoadingFallback({
  language = 'zh-CN',
  label,
}: {
  readonly language?: StudioLang;
  readonly label?: string;
}): ReactElement {
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        minHeight: 120,
        padding: 24,
        fontSize: 12.5,
        color: 'var(--text-tertiary, #71717a)',
      }}
    >
      {label ?? t(language, '正在加载视图…', 'Loading view…')}
    </div>
  );
}
