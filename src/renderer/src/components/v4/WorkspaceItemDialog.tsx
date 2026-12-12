import {useEffect, useRef, useState} from 'react';
import {t, type StudioLang} from './studioLocale.ts';
import './message-actions.css';

export interface WorkspaceItem {
  kind: 'project' | 'conversation' | 'thread';
  id: string;
  name: string;
}

export function WorkspaceItemDialog({
  item,
  language,
  busy,
  onClose,
  onSave,
}: {
  item: WorkspaceItem;
  language: StudioLang;
  busy: boolean;
  onClose: () => void;
  onSave: (name?: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [name, setName] = useState(item.name);
  const thread = item.kind === 'thread';
  const [removing, setRemoving] = useState(thread);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = busy || saving;
  const project = item.kind === 'project';
  const remove = thread
    ? t(language, '删除子线程', 'Delete thread')
    : project
      ? t(language, '删除项目', 'Delete project')
      : t(language, '删除对话', 'Delete conversation');
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    if (removing) cancel.current?.focus();
  }, [removing]);
  return (
    <dialog
      ref={dialog}
      className="history-dialog"
      aria-labelledby="workspace-item-title"
      onClose={onClose}
      onCancel={event => {
        if (saving) event.preventDefault();
      }}
    >
      <form
        className="history-dialog-content"
        onSubmit={event => {
          event.preventDefault();
          const title = name.trim();
          if (disabled || (!removing && (!title || title === item.name))) {
            return;
          }
          setSaving(true);
          setError(null);
          void onSave(removing ? undefined : title)
            .catch(reason => {
              setError(
                reason instanceof Error ? reason.message : String(reason),
              );
            })
            .finally(() => setSaving(false));
        }}
      >
        <h2 id="workspace-item-title">
          {removing
            ? remove
            : project
              ? t(language, '管理项目', 'Manage project')
              : t(language, '管理对话', 'Manage conversation')}
        </h2>
        {removing ? (
          <p>
            {thread
              ? t(
                  language,
                  '从当前列表和历史记录中删除子线程「' +
                    item.name +
                    '」？主聊天、其他线程、项目文件和原生 CLI 记录都会保留。',
                  'Remove “' +
                    item.name +
                    '” from the thread list and history? The main chat, other threads, project files and native CLI records will be kept.',
                )
              : project
                ? t(
                    language,
                    `删除工作区中的「${item.name}」及其对话？本地文件会保留。`,
                    `Delete “${item.name}” and its conversations from the workspace? Local files will be kept.`,
                  )
                : t(
                    language,
                    `删除工作区中的对话「${item.name}」？`,
                    `Delete the conversation “${item.name}” from the workspace?`,
                  )}
          </p>
        ) : (
          <input
            className="mpw-rename-input"
            aria-label={t(language, '名称', 'Name')}
            autoFocus
            disabled={disabled}
            maxLength={200}
            value={name}
            onFocus={event => event.target.select()}
            onChange={event => setName(event.target.value)}
          />
        )}
        {error ? (
          <p className="workspace-item-error" role="alert">
            {error}
          </p>
        ) : null}
        <footer>
          {!removing && (
            <button
              type="button"
              disabled={disabled}
              className="workspace-item-delete"
              onClick={() => {
                setError(null);
                setRemoving(true);
              }}
            >
              {remove}…
            </button>
          )}
          <button
            ref={cancel}
            type="button"
            disabled={saving}
            onClick={onClose}
          >
            {t(language, '取消', 'Cancel')}
          </button>
          <button
            type="submit"
            className={removing ? 'workspace-item-delete' : 'history-confirm'}
            disabled={
              disabled ||
              (!removing && (!name.trim() || name.trim() === item.name))
            }
          >
            {removing ? remove : t(language, '保存名称', 'Save name')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
