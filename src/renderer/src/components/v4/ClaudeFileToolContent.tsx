import {useEffect, useMemo, useState} from 'react';
import {CdsIcon} from './CdsIcon.tsx';
import {ClaudeTokenLine, highlightWorkspaceSource} from './ClaudeShell.tsx';
import {useConversationFiles} from './ConversationFileReceipts.tsx';
import {t, type StudioLang} from './studioLocale.ts';

interface CodeLine {
  text: string;
  number?: number;
  change?: 'add' | 'del' | 'gap';
  changedText?: [number, number];
}
function patchLines(patch: string, numbered: boolean): CodeLine[] {
  const result: CodeLine[] = [];
  let oldLine = 0,
    newLine = 0,
    inHunk = false;
  for (const line of patch.split(/\r?\n/)) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      if (inHunk && Number(hunk[2]) > newLine)
        result.push({text: '…', change: 'gap'});
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk || ![' ', '+', '-'].includes(line[0] ?? '')) continue;
    const sign = line[0],
      value = sign === '-' ? oldLine : newLine;
    if (sign !== '-') newLine++;
    if (sign !== '+') oldLine++;
    result.push({
      text: line.slice(1),
      number: numbered ? value : undefined,
      change: sign === '+' ? 'add' : sign === '-' ? 'del' : undefined,
    });
  }
  for (let i = 0; i < result.length; i++) {
    if (result[i]?.change !== 'del') continue;
    const deletions = i;
    while (i < result.length && result[i]?.change === 'del') i++;
    const additions = i;
    while (i < result.length && result[i]?.change === 'add') i++;
    const length = Math.min(additions - deletions, i - additions);
    for (let j = 0; j < length; j++) {
      const old = result[deletions + j]!,
        next = result[additions + j]!;
      const max = Math.min(old.text.length, next.text.length);
      let prefix = 0,
        suffix = 0;
      while (prefix < max && old.text[prefix] === next.text[prefix]) prefix++;
      while (
        prefix + suffix < max &&
        old.text.at(-suffix - 1) === next.text.at(-suffix - 1)
      )
        suffix++;
      if (prefix || suffix) {
        old.changedText = [prefix, old.text.length - suffix];
        next.changedText = [prefix, next.text.length - suffix];
      }
    }
    i--;
  }
  return result;
}

export function ClaudeFileToolContent({
  path,
  content,
  patch,
  separateText,
  firstLine = 1,
  numbered = true,
  language,
  evidence,
}: {
  path: string;
  evidence?: 'archived-base' | 'archived-diff';
  content?: string;
  patch?: string;
  separateText?: {before: string; after: string};
  firstLine?: number;
  numbered?: boolean;
  language: StudioLang;
}) {
  const ctx = useConversationFiles();
  const [copied, setCopied] = useState(false);
  const rows = useMemo(
    () =>
      patch
        ? patchLines(patch, numbered)
        : (content ?? '')
            .replace(/(?:\r?\n)+$/, '')
            .split(/\r?\n/)
            .map((text, index): CodeLine => ({
              text,
              number: firstLine + index,
            })),
    [patch, numbered, content, firstLine],
  );
  const source = useMemo(() => rows.map(row => row.text).join('\n'), [rows]);
  const [tokens, setTokens] = useState<{
    source: string;
    path: string;
    lines: Awaited<ReturnType<typeof highlightWorkspaceSource>>;
  }>();
  useEffect(() => {
    let revision = 0;
    const load = () => {
      const request = ++revision;
      void highlightWorkspaceSource(
        source,
        path,
        document.documentElement.dataset.theme === 'dark',
      )
        .then(lines => {
          if (request === revision) setTokens({source, path, lines});
        })
        .catch(() => {});
    };
    load();
    const observer = new MutationObserver(load);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => {
      revision++;
      observer.disconnect();
    };
  }, [source, path]);
  const highlighted =
    tokens?.source === source && tokens.path === path
      ? tokens.lines
      : undefined;
  const title = t(language, '复制', 'Copy');
  return (
    <div className="code-file-panel">
      <header>
        <button
          className="code-file-path"
          type="button"
          title={
            evidence === 'archived-diff'
              ? t(
                  language,
                  '基线与候选提交的实际差异',
                  'Actual difference between the base and candidate commits',
                ) +
                ' · ' +
                path
              : path
          }
          onClick={() => ctx?.openFile({path})}
        >
          {path}
        </button>
        {evidence === 'archived-base' && (
          <span className="code-file-evidence">
            {t(language, '历史基线源码', 'Historical base source')}
          </span>
        )}
        <button
          type="button"
          className="code-tool-copy"
          aria-label={title}
          title={title}
          onClick={async () => {
            if (!navigator.clipboard) return;
            try {
              await navigator.clipboard.writeText(
                separateText
                  ? separateText.after || separateText.before
                  : patch
                    ? rows
                        .filter(r => r.change !== 'del' && r.change !== 'gap')
                        .map(r => r.text)
                        .join('\n') || source
                    : source,
              );
            } catch {
              return;
            }
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          <CdsIcon name={copied ? 'Check' : 'Copy'} size="xs" />
        </button>
      </header>
      {separateText ? (
        <>
          <p className="code-many-changes">
            {t(
              language,
              '改动过多，已分别显示删除和新增的文本。',
              'Too many changes to show as a diff. Showing the removed and added text separately.',
            )}
          </p>
          {(['before', 'after'] as const).map(side => (
            <pre
              className="code-separate-text"
              data-change={side === 'before' ? 'del' : 'add'}
              key={side}
              role="group"
              tabIndex={0}
              aria-label={
                side === 'before'
                  ? t(language, '删除的文本', 'Removed text')
                  : t(language, '新增的文本', 'Added text')
              }
            >
              {separateText[side]}
            </pre>
          ))}
        </>
      ) : (
        <div
          role="group"
          aria-label={t(language, '代码', 'Code')}
          tabIndex={0}
          className="code-file-scroll"
        >
          <div
            className="code-file-lines"
            style={{gridTemplateColumns: 'max-content minmax(0,1fr)'}}
          >
            {rows.map((row, i) => (
              <div className="code-file-line" data-change={row.change} key={i}>
                <span className="code-file-number" aria-hidden="true">
                  {row.number ??
                    (row.change === 'add'
                      ? '+'
                      : row.change === 'del'
                        ? '−'
                        : '')}
                </span>
                <code>
                  <ClaudeTokenLine
                    tokens={highlighted?.[i]}
                    emphasis={row.changedText}
                    text={row.text || ' '}
                  />
                </code>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
