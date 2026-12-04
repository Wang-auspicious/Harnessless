import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import {setTranscriptView, useTranscriptView} from './transcript-view.ts';

export function TranscriptViewMenu({
  language,
  onClose,
}: {
  language: StudioLang;
  onClose: () => void;
}) {
  const selected = useTranscriptView();
  return (
    <>
      {(['normal', 'thinking', 'verbose'] as const).map(mode => {
        const label =
          mode === 'normal'
            ? t(language, '标准', 'Normal')
            : mode === 'thinking'
              ? t(language, '含思考过程', 'Thinking')
              : t(language, '完整明细', 'Verbose');
        return (
          <button
            key={mode}
            role="menuitemradio"
            aria-checked={selected === mode}
            className="mp-session-menu-row"
            type="button"
            onClick={() => {
              setTranscriptView(mode);
              onClose();
            }}
          >
            <span>{label}</span>
            {selected === mode && <CdsIcon name="Check" size="xs" />}
          </button>
        );
      })}
    </>
  );
}
