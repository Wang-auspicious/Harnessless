import {ForgeError} from '../../../shared/errors.ts';

export function parseCommandChain(line: string) {
  const steps: {executable: string; args: string[]}[] = [];
  let tokens: string[] = [];
  let token = '';
  let started = false;
  let quote = '';

  function finishToken() {
    if (started) tokens.push(token);
    token = '';
    started = false;
  }

  function finishStep() {
    finishToken();
    const [executable, ...args] = tokens;
    if (!executable?.trim())
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Each step separated by && needs an executable.',
        400,
      );
    if (/^[A-Za-z_]\w*=/.test(executable))
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Inline environment assignments require a shell. Start with the executable and use its flags or a project script.',
        400,
      );
    steps.push({executable, args});
    tokens = [];
  }

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      const next = line[i + 1];
      if (quote === '"' && ch === '\\' && (next === '"' || next === '\\')) {
        token += next;
        i++;
      } else if (ch === quote) {
        quote = '';
      } else {
        token += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (ch === '|') {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'A direct command cannot use shell pipes. Quote literal | characters or use a project script.',
        400,
      );
    } else if (ch === '&' && line[i + 1] === '&') {
      finishStep();
      i++;
    } else if (/\s/.test(ch)) {
      finishToken();
    } else {
      token += ch;
      started = true;
    }
  }
  if (quote)
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Unterminated quote in command.',
      400,
    );
  finishStep();
  return steps;
}
