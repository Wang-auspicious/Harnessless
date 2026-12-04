type Registry = Readonly<Record<string, string>>;

// Some common extensionless files are identified by their full basename.
const specialNames: Registry = {
  '.bash_profile': 'shellscript',
  '.bashrc': 'shellscript',
  '.profile': 'shellscript',
  '.zprofile': 'shellscript',
  '.zshrc': 'shellscript',
  'cargo.lock': 'toml',
  containerfile: 'docker',
  jenkinsfile: 'groovy',
  'cmakelists.txt': 'cmake',
  'tsconfig.json': 'jsonc',
  'jsconfig.json': 'jsonc',
};

const bundled = new Set([
  'shellscript',
  'typescript',
  'tsx',
  'javascript',
  'python',
  'sql',
  'json',
  'css',
  'html',
  'go',
  'rust',
]);

function lookup(table: Registry, name: string): string | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

interface GrammarModule {
  default?: readonly object[];
  n?: {default: readonly object[]};
}

export async function workspaceSyntax(
  path: string,
  assetBase: string,
): Promise<
  | {
      lang: string;
      registration?: readonly object[];
    }
  | undefined
> {
  const {
    default: {modules, aliases, fileTypes},
  } = await import('./assets/claude-grammar-catalog.json', {
    with: {type: 'json'},
  });
  const basename = path.split(/[\\/]/).at(-1) ?? '';
  const lower = basename.toLowerCase();
  const suffix = lower.includes('.')
    ? lower.slice(lower.lastIndexOf('.') + 1)
    : lower;
  const compound = lower.match(/\.([^.]+\.[^.]+)$/)?.[1];
  const candidate =
    lookup(specialNames, lower) ??
    (lower.startsWith('.env.') ? 'dotenv' : undefined) ??
    lookup(fileTypes, basename) ??
    lookup(fileTypes, lower) ??
    (compound && lookup(fileTypes, compound)) ??
    lookup(fileTypes, suffix) ??
    lookup(aliases, suffix) ??
    suffix;
  const lang = lookup(aliases, candidate) ?? candidate;
  const file = lookup(modules, lang);
  if (!file) return;
  if (bundled.has(lang)) return {lang};

  // The shipped registry exports either a default array or a namespace with that array.
  // Each imported module includes the dependencies and grammar fixes wired by Claude.
  const url = new URL('claude-grammars/' + file, assetBase);
  const grammar: GrammarModule = await import(/* @vite-ignore */ url.href);
  const registration = grammar.default ?? grammar.n?.default;
  return registration && {lang, registration};
}
