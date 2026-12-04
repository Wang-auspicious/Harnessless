import {Extension, Mark, mergeAttributes, type Editor} from '@tiptap/core';
import Heading from '@tiptap/extension-heading';
import {Plugin, PluginKey, TextSelection} from '@tiptap/pm/state';
import type {CollabDocSnapshot} from '../../api/v4-types.ts';
import {
  localizeDocTitle,
  localizeSectionTitle,
  type StudioLang,
} from './studioLocale.ts';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    paragraphIndent: {
      indentParagraph: () => ReturnType;
      outdentParagraph: () => ReturnType;
    };
    commentHighlight: {
      setCommentHighlight: (commentId: string) => ReturnType;
      unsetCommentHighlight: (commentId: string) => ReturnType;
    };
  }
}

/** Heading node supporting `data-block-id` so continuous Google Docs map back to Spec sections. */
export const SectionHeading = Heading.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      blockId: {
        default: null,
        parseHTML: element => element.getAttribute('data-block-id'),
        renderHTML: attributes =>
          attributes['blockId']
            ? {'data-block-id': String(attributes['blockId'])}
            : {},
      },
      lineHeight: {
        default: null,
        parseHTML: element => element.style.lineHeight || null,
        renderHTML: attributes =>
          attributes['lineHeight']
            ? {style: `line-height: ${String(attributes['lineHeight'])}`}
            : {},
      },
    };
  },
});

/** Adds Google Docs style indent levels (36px increments) on paragraphs and headings. */
export const ParagraphIndent = Extension.create({
  name: 'paragraphIndent',

  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'heading'],
        attributes: {
          indent: {
            default: 0,
            parseHTML: element => {
              const raw = element.style.marginLeft;
              if (!raw) return 0;
              const px = Number.parseFloat(raw);
              return Number.isFinite(px) && px > 0
                ? Math.min(6, Math.round(px / 36))
                : 0;
            },
            renderHTML: attributes => {
              const lvl = Number(attributes['indent'] ?? 0);
              return lvl > 0 ? {style: `margin-left: ${lvl * 36}px`} : {};
            },
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      indentParagraph:
        () =>
        ({state, tr, dispatch}) => {
          const {from, to} = state.selection;
          let updated = false;
          state.doc.nodesBetween(from, to, (node, pos) => {
            if (
              node.type.name === 'paragraph' ||
              node.type.name === 'heading'
            ) {
              const cur = Number(node.attrs['indent'] ?? 0);
              const next = Math.min(6, cur + 1);
              if (next !== cur) {
                tr.setNodeMarkup(pos, undefined, {...node.attrs, indent: next});
                updated = true;
              }
            }
          });
          if (updated && dispatch) dispatch(tr);
          return updated;
        },
      outdentParagraph:
        () =>
        ({state, tr, dispatch}) => {
          const {from, to} = state.selection;
          let updated = false;
          state.doc.nodesBetween(from, to, (node, pos) => {
            if (
              node.type.name === 'paragraph' ||
              node.type.name === 'heading'
            ) {
              const cur = Number(node.attrs['indent'] ?? 0);
              const next = Math.max(0, cur - 1);
              if (next !== cur) {
                tr.setNodeMarkup(pos, undefined, {...node.attrs, indent: next});
                updated = true;
              }
            }
          });
          if (updated && dispatch) dispatch(tr);
          return updated;
        },
    };
  },
});

/** Anchored yellow highlight mark linking selected text spans to comment cards. */
export const CommentHighlight = Mark.create({
  name: 'commentHighlight',
  inclusive: false,

  addAttributes() {
    return {
      commentId: {
        default: null,
        parseHTML: element => element.getAttribute('data-comment-id'),
        renderHTML: attributes =>
          attributes['commentId']
            ? {'data-comment-id': String(attributes['commentId'])}
            : {},
      },
    };
  },

  parseHTML() {
    return [{tag: 'mark[data-comment-id]'}];
  },

  renderHTML({HTMLAttributes}) {
    return [
      'mark',
      mergeAttributes({class: 'gdocs-comment-mark'}, HTMLAttributes),
      0,
    ];
  },

  addCommands() {
    return {
      setCommentHighlight:
        (commentId: string) =>
        ({commands}) =>
          commands.setMark(this.name, {commentId}),
      unsetCommentHighlight:
        (commentId: string) =>
        ({state, tr, dispatch}) => {
          const markType = state.schema.marks[this.name];
          if (!markType) return false;
          let changed = false;
          state.doc.descendants((node, pos) => {
            for (const mk of node.marks) {
              if (mk.type === markType && mk.attrs['commentId'] === commentId) {
                tr.removeMark(pos, pos + node.nodeSize, mk);
                changed = true;
              }
            }
          });
          if (changed && dispatch) dispatch(tr);
          return changed;
        },
    };
  },
});

export const SuggestionInsert = Mark.create({
  name: 'suggestionInsert',
  inclusive: true,

  addAttributes() {
    return {
      suggestionId: {
        default: null,
        parseHTML: el => el.getAttribute('data-suggestion-id'),
        renderHTML: attrs =>
          attrs['suggestionId']
            ? {'data-suggestion-id': String(attrs['suggestionId'])}
            : {},
      },
      author: {
        default: 'Editor',
        parseHTML: el => el.getAttribute('data-author'),
        renderHTML: attrs =>
          attrs['author'] ? {'data-author': String(attrs['author'])} : {},
      },
    };
  },

  parseHTML() {
    return [{tag: 'ins[data-suggestion-id]'}, {tag: 'ins.gdocs-sug-insert'}];
  },

  renderHTML({HTMLAttributes}) {
    return [
      'ins',
      mergeAttributes({class: 'gdocs-sug-insert'}, HTMLAttributes),
      0,
    ];
  },
});

export const SuggestionDelete = Mark.create({
  name: 'suggestionDelete',
  inclusive: false,

  addAttributes() {
    return {
      suggestionId: {
        default: null,
        parseHTML: el => el.getAttribute('data-suggestion-id'),
        renderHTML: attrs =>
          attrs['suggestionId']
            ? {'data-suggestion-id': String(attrs['suggestionId'])}
            : {},
      },
      author: {
        default: 'Editor',
        parseHTML: el => el.getAttribute('data-author'),
        renderHTML: attrs =>
          attrs['author'] ? {'data-author': String(attrs['author'])} : {},
      },
    };
  },

  parseHTML() {
    return [{tag: 'del[data-suggestion-id]'}, {tag: 'del.gdocs-sug-delete'}];
  },

  renderHTML({HTMLAttributes}) {
    return [
      'del',
      mergeAttributes({class: 'gdocs-sug-delete'}, HTMLAttributes),
      0,
    ];
  },
});

const SUGGESTION_PLUGIN_KEY = new PluginKey('suggestingTracker');

export interface SuggestingTrackerOptions {
  readonly isSuggesting: () => boolean;
  readonly getAuthor: () => string;
}

/** Intercepts typing & deletion when Suggesting Mode is active and records green/red track changes. */
export const SuggestingTracker = Extension.create<SuggestingTrackerOptions>({
  name: 'suggestingTracker',

  addOptions() {
    return {
      isSuggesting: () => false,
      getAuthor: () => 'Eng Lead',
    };
  },

  addProseMirrorPlugins() {
    const opts = this.options;
    return [
      new Plugin({
        key: SUGGESTION_PLUGIN_KEY,
        props: {
          handleTextInput(view, from, to, text) {
            if (!opts.isSuggesting()) {
              return false;
            }
            const {state} = view;
            const insMark = state.schema.marks['suggestionInsert'];
            const delMark = state.schema.marks['suggestionDelete'];
            if (!insMark) return false;

            const sugId = `sug-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
            const author = opts.getAuthor();
            const tr = state.tr;
            if (from < to && delMark) {
              tr.addMark(
                from,
                to,
                delMark.create({suggestionId: sugId, author}),
              );
            }
            const insertAt = to;
            const textNode = state.schema.text(text, [
              insMark.create({suggestionId: sugId, author}),
            ]);
            tr.insert(insertAt, textNode);
            tr.setSelection(
              TextSelection.create(tr.doc, insertAt + text.length),
            );
            view.dispatch(tr);
            return true;
          },
          handleKeyDown(view, event) {
            if (!opts.isSuggesting()) {
              return false;
            }
            if (event.key !== 'Backspace' && event.key !== 'Delete') {
              return false;
            }
            const {state} = view;
            const delMark = state.schema.marks['suggestionDelete'];
            const insMark = state.schema.marks['suggestionInsert'];
            if (!delMark) return false;

            const {from, to, empty, $from} = state.selection;
            const author = opts.getAuthor();
            const sugId = `sug-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

            if (!empty) {
              const tr = state.tr.addMark(
                from,
                to,
                delMark.create({suggestionId: sugId, author}),
              );
              tr.setSelection(TextSelection.create(tr.doc, from));
              view.dispatch(tr);
              return true;
            }

            if (event.key === 'Backspace' && $from.parentOffset > 0) {
              const delFrom = from - 1;
              const delTo = from;
              // If deleting our own unsaved insertion, delete normally
              const slice = state.doc.slice(delFrom, delTo);
              const firstChild = slice.content.firstChild;
              if (
                insMark &&
                firstChild &&
                firstChild.marks.some(m => m.type === insMark)
              ) {
                view.dispatch(state.tr.delete(delFrom, delTo));
                return true;
              }
              const tr = state.tr.addMark(
                delFrom,
                delTo,
                delMark.create({suggestionId: sugId, author}),
              );
              tr.setSelection(TextSelection.create(tr.doc, delFrom));
              view.dispatch(tr);
              return true;
            }

            if (
              event.key === 'Delete' &&
              $from.parentOffset < $from.parent.content.size
            ) {
              const delFrom = from;
              const delTo = from + 1;
              const tr = state.tr.addMark(
                delFrom,
                delTo,
                delMark.create({suggestionId: sugId, author}),
              );
              tr.setSelection(TextSelection.create(tr.doc, delTo));
              view.dispatch(tr);
              return true;
            }

            return false;
          },
        },
      }),
    ];
  },
});

export interface TrackedSuggestionItem {
  readonly id: string;
  readonly kind: 'insert' | 'delete' | 'replace';
  readonly author: string;
  readonly insertedText: string;
  readonly deletedText: string;
}

export function listTrackedSuggestions(
  editor: Editor | null,
): readonly TrackedSuggestionItem[] {
  if (!editor) return [];
  const map = new Map<
    string,
    {author: string; inserted: string[]; deleted: string[]}
  >();
  editor.state.doc.descendants(node => {
    if (!node.isText || !node.text) return;
    for (const mk of node.marks) {
      if (
        mk.type.name === 'suggestionInsert' ||
        mk.type.name === 'suggestionDelete'
      ) {
        const sid = String(mk.attrs['suggestionId'] ?? '');
        if (!sid) continue;
        const entry = map.get(sid) ?? {
          author: String(mk.attrs['author'] ?? 'Editor'),
          inserted: [],
          deleted: [],
        };
        if (mk.type.name === 'suggestionInsert') {
          entry.inserted.push(node.text);
        } else {
          entry.deleted.push(node.text);
        }
        map.set(sid, entry);
      }
    }
  });
  return Array.from(map.entries()).map(([id, entry]) => {
    const ins = entry.inserted.join('');
    const del = entry.deleted.join('');
    return {
      id,
      kind: ins && del ? 'replace' : ins ? 'insert' : 'delete',
      author: entry.author,
      insertedText: ins,
      deletedText: del,
    };
  });
}

export function resolveTrackedSuggestion(
  editor: Editor | null,
  suggestionId: string,
  decision: 'accept' | 'reject',
): boolean {
  if (!editor) return false;
  const {state} = editor;
  const insMark = state.schema.marks['suggestionInsert'];
  const delMark = state.schema.marks['suggestionDelete'];
  const tr = state.tr;
  const deletions: Array<{from: number; to: number}> = [];
  let touched = false;

  state.doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (const mk of node.marks) {
      const sid = String(mk.attrs['suggestionId'] ?? '');
      if (sid !== suggestionId) continue;
      if (mk.type === insMark) {
        touched = true;
        if (decision === 'accept') {
          tr.removeMark(pos, pos + node.nodeSize, mk);
        } else {
          deletions.push({from: pos, to: pos + node.nodeSize});
        }
      } else if (mk.type === delMark) {
        touched = true;
        if (decision === 'accept') {
          deletions.push({from: pos, to: pos + node.nodeSize});
        } else {
          tr.removeMark(pos, pos + node.nodeSize, mk);
        }
      }
    }
  });

  if (!touched) return false;
  deletions.sort((a, b) => b.from - a.from);
  for (const span of deletions) {
    tr.delete(span.from, span.to);
  }
  editor.view.dispatch(tr);
  return true;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function inlineMarkdownToHtml(text: string): string {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
  );
  return out;
}

export function markdownBlockToHtml(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const parts: string[] = [];
  let inUl = false;
  let inOl = false;
  let inTask = false;
  let inCode = false;
  const codeLines: string[] = [];

  const closeLists = (): void => {
    if (inUl) {
      parts.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      parts.push('</ol>');
      inOl = false;
    }
    if (inTask) {
      parts.push('</ul>');
      inTask = false;
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      closeLists();
      if (inCode) {
        parts.push(
          `<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`,
        );
        codeLines.length = 0;
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      closeLists();
      continue;
    }

    const taskMatch = /^[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(trimmed);
    if (taskMatch) {
      if (inUl || inOl) closeLists();
      if (!inTask) {
        parts.push('<ul data-type="taskList">');
        inTask = true;
      }
      const checked = taskMatch[1]!.toLowerCase() === 'x';
      parts.push(
        `<li data-type="taskItem" data-checked="${checked ? 'true' : 'false'}"><label><input type="checkbox" ${checked ? 'checked="checked"' : ''} /><span></span></label><div><p>${inlineMarkdownToHtml(taskMatch[2]!)}</p></div></li>`,
      );
      continue;
    }

    const ulMatch = /^[-*]\s+(.*)$/.exec(trimmed);
    if (ulMatch) {
      if (inOl || inTask) closeLists();
      if (!inUl) {
        parts.push('<ul>');
        inUl = true;
      }
      parts.push(`<li><p>${inlineMarkdownToHtml(ulMatch[1]!)}</p></li>`);
      continue;
    }

    const olMatch = /^\d+\.\s+(.*)$/.exec(trimmed);
    if (olMatch) {
      if (inUl || inTask) closeLists();
      if (!inOl) {
        parts.push('<ol>');
        inOl = true;
      }
      parts.push(`<li><p>${inlineMarkdownToHtml(olMatch[1]!)}</p></li>`);
      continue;
    }

    closeLists();

    if (trimmed.startsWith('### ')) {
      parts.push(`<h3>${inlineMarkdownToHtml(trimmed.slice(4))}</h3>`);
    } else if (trimmed.startsWith('## ')) {
      parts.push(`<h3>${inlineMarkdownToHtml(trimmed.slice(3))}</h3>`);
    } else if (trimmed.startsWith('# ')) {
      parts.push(`<h3>${inlineMarkdownToHtml(trimmed.slice(2))}</h3>`);
    } else if (trimmed.startsWith('> ')) {
      parts.push(
        `<blockquote><p>${inlineMarkdownToHtml(trimmed.slice(2))}</p></blockquote>`,
      );
    } else {
      parts.push(`<p>${inlineMarkdownToHtml(trimmed)}</p>`);
    }
  }

  closeLists();
  if (inCode && codeLines.length > 0) {
    parts.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  }
  return parts.length > 0 ? parts.join('') : '<p></p>';
}

export function collabDocToGoogleDocsHtml(
  doc: CollabDocSnapshot,
  language: StudioLang,
): string {
  const titleHtml = `<h1>${escapeHtml(localizeDocTitle(doc.title, language))}</h1>`;
  const blocksHtml = doc.blocks
    .map(blk => {
      const heading = localizeSectionTitle(blk.sectionKey, blk.title, language);
      return `<h2 data-block-id="${escapeHtml(blk.id)}">${escapeHtml(heading)}</h2>${markdownBlockToHtml(blk.markdown)}`;
    })
    .join('');
  return `${titleHtml}${blocksHtml}`;
}

function elementToInlineMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? '';
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return '';
  }
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (tag === 'del' || el.classList.contains('gdocs-sug-delete')) {
    return '';
  }
  const inner = Array.from(el.childNodes).map(elementToInlineMarkdown).join('');
  if (tag === 'strong' || tag === 'b') return `**${inner}**`;
  if (tag === 'em' || tag === 'i') return `*${inner}*`;
  if (tag === 'code') return `\`${inner}\``;
  if (tag === 'a') {
    const href = el.getAttribute('href') ?? '';
    return href ? `[${inner}](${href})` : inner;
  }
  if (tag === 'br') return '\n';
  return inner;
}

function elementBlockToMarkdown(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (tag === 'p') {
    return elementToInlineMarkdown(el).trim();
  }
  if (tag === 'h3' || tag === 'h4') {
    return `### ${elementToInlineMarkdown(el).trim()}`;
  }
  if (tag === 'blockquote') {
    return `> ${elementToInlineMarkdown(el).trim()}`;
  }
  if (tag === 'pre') {
    return `\`\`\`\n${el.textContent ?? ''}\n\`\`\``;
  }
  if (tag === 'ul') {
    const isTask = el.getAttribute('data-type') === 'taskList';
    return Array.from(el.children)
      .map(li => {
        if (isTask || li.getAttribute('data-type') === 'taskItem') {
          const checked = li.getAttribute('data-checked') === 'true';
          return `- [${checked ? 'x' : ' '}] ${elementToInlineMarkdown(li).trim()}`;
        }
        return `- ${elementToInlineMarkdown(li).trim()}`;
      })
      .join('\n');
  }
  if (tag === 'ol') {
    return Array.from(el.children)
      .map((li, idx) => `${idx + 1}. ${elementToInlineMarkdown(li).trim()}`)
      .join('\n');
  }
  if (tag === 'table') {
    const rows = Array.from(el.querySelectorAll('tr'));
    return rows
      .map(tr =>
        Array.from(tr.children)
          .map(cell => elementToInlineMarkdown(cell).trim())
          .join(' | '),
      )
      .join('\n');
  }
  return elementToInlineMarkdown(el).trim();
}

/**
 * Extracts per-block markdown updates by matching `<h2 data-block-id="...">` boundaries
 * in the WYSIWYG Tiptap HTML back to backend `CollabDocSnapshot.blocks`.
 */
export function extractSectionsFromHtml(
  html: string,
  doc: CollabDocSnapshot,
): ReadonlyMap<string, string> {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const sections = new Map<string, string[]>();
  let currentBlockId: string | null = null;

  for (const child of Array.from(parsed.body.children)) {
    const tag = child.tagName.toLowerCase();
    const blockAttr = child.getAttribute('data-block-id');
    if (tag === 'h1') {
      continue;
    }
    if (tag === 'h2' && blockAttr) {
      currentBlockId = blockAttr;
      if (!sections.has(currentBlockId)) {
        sections.set(currentBlockId, []);
      }
      continue;
    }
    if (tag === 'h2') {
      // Fallback: try matching localized heading title against existing blocks
      const text = (child.textContent ?? '').trim();
      const matched = doc.blocks.find(
        b => text.includes(b.title) || b.title.includes(text),
      );
      if (matched) {
        currentBlockId = matched.id;
        if (!sections.has(currentBlockId)) {
          sections.set(currentBlockId, []);
        }
        continue;
      }
    }
    if (!currentBlockId) continue;
    const mdLine = elementBlockToMarkdown(child);
    if (mdLine) {
      sections.get(currentBlockId)!.push(mdLine);
    }
  }

  const out = new Map<string, string>();
  for (const [blockId, lines] of sections.entries()) {
    out.set(blockId, lines.join('\n'));
  }
  return out;
}

export function triggerFileDownload(
  filename: string,
  content: string,
  mimeType: string,
): void {
  const blob = new Blob([content], {type: mimeType});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
