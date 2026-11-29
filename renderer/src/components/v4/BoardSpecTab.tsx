import type {ReactElement} from 'react';
import type {
  ArtifactPin,
  BoardSceneDoc,
  QuantizationResult,
  SpecIRContract,
} from '../../api/v4-types.ts';
import {ExcalidrawBoard} from './ExcalidrawBoard.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface BoardSpecTabProps {
  readonly sessionId: string;
  readonly board: BoardSceneDoc;
  readonly specIR: SpecIRContract;
  readonly quantization: QuantizationResult | null;
  readonly pins: readonly ArtifactPin[];
  readonly theme: 'light' | 'dark';
  readonly language?: StudioLang;
  readonly busy: boolean;
  readonly onSaveBoard: (nextBoard: BoardSceneDoc) => Promise<void>;
  readonly onCreatePin: (input: {
    readonly surfaceType: 'board' | 'spec_ir';
    readonly anchorJson: string;
    readonly specNodeId?: string;
    readonly promptText: string;
  }) => Promise<void>;
  readonly onResolvePin: (pinId: string, askAgent: boolean) => Promise<void>;
  readonly onRunQuantize: () => Promise<void>;
}

export function BoardSpecTab({
  sessionId,
  board,
  specIR,
  pins,
  theme,
  language = 'zh-CN',
  busy,
  onSaveBoard,
  onCreatePin,
  onResolvePin,
}: BoardSpecTabProps): ReactElement {
  const openPins = pins.filter(
    p =>
      (p.surfaceType === 'board' || p.surfaceType === 'spec_ir') &&
      p.status !== 'resolved',
  );

  return (
    <div className="sd-pane sd-pane-fullboard">
      <div className="sd-pane-head">
        <div className="sd-pane-title-group">
          <h3>{t(language, '架构与原型白板', 'Architecture Canvas')}</h3>
          <p>
            Canvas Rev {board.revision} · Spec Rev {specIR.revision}
            {openPins.length > 0
              ? ` · ${openPins.length} ${t(language, '条标注', 'open')}`
              : ''}
          </p>
        </div>
      </div>

      <ExcalidrawBoard
        sessionId={sessionId}
        board={board}
        pins={pins}
        theme={theme}
        language={language}
        busy={busy}
        onSaveBoard={onSaveBoard}
        onCreatePin={input => onCreatePin(input)}
        onResolvePin={onResolvePin}
      />
    </div>
  );
}
