import {parse as parseScript} from 'acorn';
import {parse as parseHtml, type DefaultTreeAdapterMap} from 'parse5';

export function checkInlineScripts(file: string, html: string) {
  const nodes: DefaultTreeAdapterMap['node'][] = [parseHtml(html)];
  let index = 0;
  let executable = false;
  while (nodes.length) {
    const node = nodes.pop()!;
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; --i)
        nodes.push(node.childNodes[i]!);
    }
    if (!('tagName' in node) || node.tagName !== 'script') continue;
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
