import type {ReactElement} from 'react';
import type {CollabPostRecord} from '../../api/v4-types.ts';
import {t, type StudioLang} from './studioLocale.ts';

export function HistoricalQueryAction({
  post,
  language,
  busy,
  onRecover,
}: {
  readonly post: CollabPostRecord;
  readonly language: StudioLang;
  readonly busy: boolean;
  readonly onRecover?: (failedId: string) => Promise<void>;
}): ReactElement | null {
  const recovery = post.historicalFailure;
  if (!recovery?.sourceQueryId || !onRecover) return null;
  return (
    <button
      type="button"
      className="cds-btn is-sm"
      disabled={busy}
      onClick={() => {
        if (recovery.answerId) {
          document
            .querySelector(
              `[data-testid="collab-post-${CSS.escape(recovery.answerId)}"]`,
            )
            ?.scrollIntoView({block: 'center'});
        } else void onRecover(post.id);
      }}
    >
      {recovery.answerId
        ? t(language, '查看补查结果', 'View updated answer')
        : t(language, '重新查询项目', 'Check projects again')}
    </button>
  );
}
