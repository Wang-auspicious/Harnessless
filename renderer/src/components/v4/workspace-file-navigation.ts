import type {ConversationFileTarget} from '../../../../src/shared/conversation-files.ts';

export interface WorkspaceFileRequest extends ConversationFileTarget {
  sessionId: string;
  threadId?: string;
  attachment?: {
    id: string;
    content: string;
    format: 'html' | 'text';
    save?: (content: string) => Promise<void>;
  };
}

export const workspaceFileEvent = 'forge:open-workspace-file';

export function openWorkspaceFile(request: WorkspaceFileRequest): boolean {
  return !window.dispatchEvent(
    new CustomEvent(workspaceFileEvent, {detail: request, cancelable: true}),
  );
}
