import type {ReactNode, RefCallback} from 'react';

export function WorkspaceMain({
  children,
  className = 'mpw-center-col',
  taskDrawerPinned = false,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly taskDrawerPinned?: boolean;
  readonly setQuickChatHost?: RefCallback<HTMLSpanElement>;
  readonly onOpenQuickChat?: () => void;
}) {
  return (
    <main
      className={className}
      data-task-drawer-pinned={taskDrawerPinned ? 'true' : undefined}
    >
      {children}
    </main>
  );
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
