import {appendFileSync, existsSync, readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
export function makeExtension(helper, slot, policyFile, journal) {
  return async pi => {
    const {productGuestTools} = await import(helper);
    const defs = await productGuestTools(slot);
    const expected = ['bash', 'edit', 'read', 'write'];
    if (
      defs
        .map(t => t.name)
        .sort()
        .join(',') !== expected.join(',')
    )
      throw Error('Unapproved tool registry');
    let count = existsSync(journal)
      ? readFileSync(journal, 'utf8')
          .split('\n')
          .filter(l => l && JSON.parse(l).event === 'start').length
      : 0;
    const record = entry =>
      appendFileSync(
        journal,
        JSON.stringify({...entry, at: Date.now()}) + '\n',
        {mode: 0o600},
      );
    for (const tool of defs) {
      pi.registerTool({
        ...tool,
        async execute(id, args, signal, onUpdate, ctx) {
          const policy = JSON.parse(readFileSync(policyFile, 'utf8'));
          const ms = Math.min(
            policy.deadline - Date.now(),
            policy.shellSeconds * 1000,
          );
          if (
            policy.slot !== slot ||
            ms <= 0 ||
            (policy.maxToolCalls !== null && count >= policy.maxToolCalls)
          )
            throw Error('Shared trial budget exhausted');
          count++;
          record({
            event: 'start',
            id,
            tool: tool.name,
            argumentDigest: createHash('sha256')
              .update(JSON.stringify(args))
              .digest('hex'),
          });
          try {
            const active = (await productGuestTools(slot)).find(
              t => t.name === tool.name,
            );
            const bounded =
              tool.name === 'bash'
                ? {
                    ...args,
                    timeout: Math.min(
                      args.timeout ?? policy.shellSeconds,
                      Math.max(1, Math.floor(ms / 1000)),
                    ),
                  }
                : args;
            const timeout = globalThis.AbortSignal.timeout(ms);
            const actual = signal
              ? globalThis.AbortSignal.any([signal, timeout])
              : timeout;
            const result = await active.execute(
              id,
              bounded,
              actual,
              onUpdate,
              ctx,
            );
            record({event: 'end', id, ok: true});
            return result;
          } catch (e) {
            record({event: 'end', id, ok: false});
            throw e;
          }
        },
      });
    }
    pi.on('session_start', () => {
      pi.setActiveTools(expected);
      if (pi.getActiveTools().sort().join(',') !== expected.join(','))
        throw Error('Unexpected active Pi tools');
      record({event: 'registry', slot, active: expected});
    });
  };
}
