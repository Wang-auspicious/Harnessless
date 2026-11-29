import {
  createContext,
  useContext,
  type ReactNode,
  type RefCallback,
} from 'react';

const ToolbarHost = createContext<RefCallback<HTMLSpanElement> | null>(null);

export function WorkspaceMain({
  children,
  setQuickChatHost,
}: {
  readonly children: ReactNode;
  readonly setQuickChatHost: RefCallback<HTMLSpanElement>;
}) {
  return (
    <main className="mpw-center-col">
      <ToolbarHost.Provider value={setQuickChatHost}>
        {children}
      </ToolbarHost.Provider>
    </main>
  );
}

export function QuickChatToolbarSlot({
  className = '',
}: {
  readonly className?: string;
}) {
  const attach = useContext(ToolbarHost);
  return attach ? (
    <span
      ref={attach}
      className={`suite-quick-chat-slot ${className}`.trim()}
    />
  ) : null;
}
