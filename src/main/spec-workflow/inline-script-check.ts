import {parse as parseScript} from 'acorn';
import {parse as parseHtml, type DefaultTreeAdapterMap} from 'parse5';

export function* pageElements(html: string, sourceCodeLocationInfo = false) {
  const nodes: DefaultTreeAdapterMap['node'][] = [
    parseHtml(html, {sourceCodeLocationInfo}),
  ];
  while (nodes.length) {
    const node = nodes.pop()!;
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; --i)
        nodes.push(node.childNodes[i]!);
    }
    if ('tagName' in node) yield node;
  }
}

function embeddedField(
  value: unknown,
  path: string,
  contains: (text: string) => boolean,
  depth: number,
): string | undefined {
  if (typeof value === 'string') return contains(value) ? path : undefined;
  if (depth >= 12 || !value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    const field = Array.isArray(value)
      ? '[' + key + ']'
      : /^[A-Za-z_]\w{0,47}$/.test(key)
        ? '.' + key
        : '[property]';
    const match = embeddedField(child, path + field, contains, depth + 1);
    if (match) return match;
  }
  return;
}

function jsonLocation(source: string, contains: (text: string) => boolean) {
  try {
    const field = embeddedField(JSON.parse(source), '$', contains, 0);
    return field ? 'JSON ' + field : 'JSON';
  } catch {
    return 'malformed JSON';
  }
}

export function generatedPathLocation(
  file: string,
  html: string,
  contains: (text: string) => boolean,
) {
  if (/\.json$/i.test(file)) return jsonLocation(html, contains);
  for (const node of pageElements(html, true)) {
    const line = node.sourceCodeLocation?.startLine;
    const location = line ? ' on line ' + line : '';
    if (node.attrs.some(attr => contains(attr.value)))
      return 'HTML attribute' + location;
    const text = node.childNodes.find(
      child => 'value' in child && contains(child.value),
    );
    if (!text || !('value' in text)) continue;
    if (node.tagName !== 'script') return 'page text' + location;
    const type = node.attrs
      .find(a => a.name === 'type')
      ?.value.trim()
      .toLowerCase();
    if (type === 'application/json' || type?.endsWith('+json')) {
      return 'embedded ' + jsonLocation(text.value, contains) + location;
    }
    return 'inline script' + location;
  }
  return 'generated markup';
}

export function checkInlineScripts(file: string, html: string) {
  let index = 0;
  let executable = false;
  for (const node of pageElements(html)) {
    if (node.tagName !== 'script') continue;
    ++index;
    const type =
      node.attrs
        .find(attr => attr.name === 'type')
        ?.value.trim()
        .toLowerCase() ?? '';
    if (
      type &&
      type !== 'module' &&
      !/^(?:text|application)\/(?:java|ecma)script$/.test(type)
    )
      continue;
    executable = true;
    if (node.attrs.some(attr => attr.name === 'src')) continue;
    const text = node.childNodes
      .map(child => ('value' in child ? child.value : ''))
      .join('');
    try {
      parseScript(text, {
        ecmaVersion: 'latest',
        sourceType: type === 'module' ? 'module' : 'script',
      });
    } catch (error) {
      throw Error(
        file +
          ' inline script ' +
          index +
          ': ' +
          (error instanceof SyntaxError
            ? error.message
            : 'Unable to parse script.'),
      );
    }
  }
  return executable;
}
