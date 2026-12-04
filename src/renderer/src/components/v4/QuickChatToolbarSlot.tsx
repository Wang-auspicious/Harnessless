import type {ReactNode, RefCallback} from 'react';

export function WorkspaceMain({
  children,
  className = 'mpw-center-col',
}: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly setQuickChatHost?: RefCallback<HTMLSpanElement>;
  readonly onOpenQuickChat?: () => void;
}) {
  return <main className={className}>{children}</main>;
}

/**
 * Quick-chat toolbar button removed per workspace streamlining specification.
 * Kept as a zero-DOM no-op export so existing page imports remain clean.
 */
export function QuickChatToolbarSlot(_props: {
  readonly className?: string;
}): null {
  return null;
}
