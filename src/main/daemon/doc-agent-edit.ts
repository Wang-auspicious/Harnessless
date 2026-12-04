import {lexer, type Token} from 'marked';
import * as Y from 'yjs';

/** Agent edits share the same section headings as the rich-text editor. */
export function locateSection(doc: Y.Doc, blockId: string) {
  const fragment = doc.getXmlFragment('default');
  const elements = fragment.toArray();
  const start = elements.findIndex(
    n => n instanceof Y.XmlElement && n.getAttribute('blockId') === blockId,
  );
  if (start < 0) return null;
  let end = start + 1;
  while (end < elements.length) {
    const n = elements[end];
    if (n instanceof Y.XmlElement && n.getAttribute('blockId')) break;
    end++;
  }
  const body = elements.slice(start + 1, end);
  const texts = (el: Y.XmlElement | Y.XmlText): Y.XmlText[] =>
    el instanceof Y.XmlText
      ? [el]
      : el
          .toArray()
          .flatMap(n =>
            n instanceof Y.XmlText || n instanceof Y.XmlElement ? texts(n) : [],
          );
  const lines = body.flatMap(n =>
    n instanceof Y.XmlText || n instanceof Y.XmlElement ? texts(n) : [],
  );
  return {
    fragment,
    start: start + 1,
    count: body.length,
    signature: JSON.stringify(body.map(n => n.toJSON())),
    lines,
  };
}

function element(name: string, children: (Y.XmlElement | Y.XmlText)[] = []) {
  const out = new Y.XmlElement(name);
  if (children.length) out.insert(0, children);
  return out;
}
function richText(tokens: Token[] | undefined, fallback: string) {
  const out = new Y.XmlText();
  const delta: {insert: string; attributes?: Record<string, object>}[] = [];
  function walk(parts: Token[], marks: Record<string, object>) {
    for (const token of parts) {
      const mark = (
        {
          strong: 'bold',
          em: 'italic',
          del: 'strike',
          codespan: 'code',
        } as Record<string, string>
      )[token.type];
      let next = mark ? {...marks, [mark]: {}} : marks;
      if (
        token.type === 'link' &&
        typeof token.href === 'string' &&
        /^https?:\/\//i.test(token.href)
      ) {
        next = {
          ...next,
          link: {
            href: token.href,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
        };
      }
      if (
        'tokens' in token &&
        Array.isArray(token.tokens) &&
        token.tokens.length
      )
        walk(token.tokens, next);
      else {
        const text =
          token.type === 'br'
            ? '\n'
            : 'text' in token && typeof token.text === 'string'
              ? token.text
              : token.raw;
        if (text) delta.push({insert: text, attributes: next});
      }
    }
  }
  if (tokens?.length) walk(tokens, {});
  else if (fallback) delta.push({insert: fallback});
  out.applyDelta(delta);
  return out;
}
export function markdownNodes(markdown: string): Y.XmlElement[] {
  const result: Y.XmlElement[] = [];
  for (const t of lexer(markdown)) {
    if (t.type === 'space') continue;
    if (t.type === 'list') {
      let kind = '',
        items: Y.XmlElement[] = [];
      const flush = () => {
        if (items.length) result.push(element(kind, items));
        items = [];
      };
      for (const item of t.items) {
        const group = item.task
          ? 'taskList'
          : t.ordered
            ? 'orderedList'
            : 'bulletList';
        if (kind !== group) {
          flush();
          kind = group;
        }
        const node = element(item.task ? 'taskItem' : 'listItem', [
          element('paragraph', [richText(item.tokens, item.text)]),
        ]);
        if (item.task)
          (node as Y.XmlElement<Record<string, boolean | string>>).setAttribute(
            'checked',
            item.checked === true,
          );
        items.push(node);
      }
      flush();
    } else if (t.type === 'hr') result.push(element('horizontalRule'));
    else {
      const name =
        t.type === 'heading'
          ? 'heading'
          : t.type === 'code'
            ? 'codeBlock'
            : 'paragraph';
      const text = richText(
        'tokens' in t ? t.tokens : undefined,
        'text' in t ? t.text : t.raw,
      );
      const node = element(name, [text]);
      if (name === 'heading')
        (node as Y.XmlElement<Record<string, string | number>>).setAttribute(
          'level',
          3,
        );
      result.push(
        t.type === 'blockquote' ? element('blockquote', [node]) : node,
      );
    }
  }
  return result.length ? result : [element('paragraph')];
}

export function seedDocument(
  doc: Y.Doc,
  snapshot: {
    title: string;
    blocks: readonly {id: string; title: string; markdown: string}[];
  },
) {
  const heading = (level: number, title: string, id?: string) => {
    const node = element('heading');
    (node as Y.XmlElement<Record<string, string | number>>).setAttribute(
      'level',
      level,
    );
    if (id) node.setAttribute('blockId', id);
    node.insert(0, [new Y.XmlText(title)]);
    return node;
  };
  doc
    .getXmlFragment('default')
    .insert(0, [
      heading(1, snapshot.title),
      ...snapshot.blocks.flatMap(b => [
        heading(2, b.title, b.id),
        ...markdownNodes(b.markdown),
      ]),
    ]);
}
