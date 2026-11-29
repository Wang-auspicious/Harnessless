import type {ReactElement} from 'react';
import type {WorkspaceProjectReference} from '../../../../src/shared/v4-types.ts';
import type {CollabPostRecord} from '../../api/v4-types.ts';
import {t, type StudioLang} from './studioLocale.ts';

export type OpenProjectReference = (
  target: WorkspaceProjectReference,
  sourceChannelId: string,
) => void;

export function BotProjectReferences({
  post,
  language,
  onOpenProject,
}: {
  readonly post: CollabPostRecord;
  readonly language: StudioLang;
  readonly onOpenProject?: OpenProjectReference;
}): ReactElement | null {
  if (!onOpenProject || post.authorKind !== 'agent') return null;
  const items = post.attachments.filter(
    attachment =>
      attachment.kind === 'workspace_project' && attachment.workspaceProject,
  );
  if (items.length === 0) return null;
  return (
    <ul
      aria-label={t(
        language,
        '登记工程的现有会话',
        'Existing project conversations',
      )}
    >
      {items.map(attachment => {
        const target = attachment.workspaceProject;
        if (!target) return null;
        return (
          <li key={attachment.id}>
            <button
              type="button"
              className="sd-btn"
              data-testid="bot-project-reference"
              data-session-id={target.sessionId}
              aria-label={`${attachment.title} · ${target.workspacePath}`}
              disabled={target.sessionId === post.sessionId}
              onClick={() => onOpenProject(target, post.channelId)}
            >
              {t(language, '打开工程会话', 'Open project conversation')} ·{' '}
              {attachment.title}
            </button>
            <div>
              <code style={{overflowWrap: 'anywhere'}}>
                {target.workspacePath}
              </code>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
