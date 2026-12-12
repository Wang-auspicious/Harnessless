import {
  fileTarget,
  type ConversationFileTarget,
} from '../../../../shared/conversation-files.ts';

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

export function documentFileTarget(
  documentPath: string,
  raw: string,
): ConversationFileTarget | null {
  const target = fileTarget(raw);
  if (!target || /^(?:[a-z]:)?\//i.test(target.path)) {
    return target;
  }
  const parts = documentPath.replaceAll('\\', '/').split('/').slice(0, -1);
  for (const part of target.path.split('/')) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      if (!parts.length) {
        return null;
      }
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  const path = parts.join('/');
  if (!path) {
    return null;
  }
  return {...target, path: target.path.endsWith('/') ? path + '/' : path};
}
