import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

export function existingChange(
  workspace: string,
  id: string,
  requirements: readonly string[],
) {
  const dir = join(workspace, 'docs', 'changes', id);
  mkdirSync(dir, {recursive: true});
  const write = (name: string, body: string, parent?: string) => {
    const header = [
      '---',
      'id: ' + id + '-' + name,
      'project: fixture',
      'type: ' + name,
      'version: 1.0.0',
      'owner: ' + (name === 'prd' ? 'pm-analyst' : 'architect-lead'),
      'status: draft',
      parent ? 'depends_on:\n  - ' + parent + '@1.0.0' : 'depends_on: []',
      'updated_at: 2026-04-12',
      '---',
      '',
    ];
    writeFileSync(join(dir, name + '.md'), [...header, body, ''].join('\n'));
  };
  const ids = requirements.map(
    (_, i) => 'REQ-' + String(i + 1).padStart(2, '0'),
  );
  write('proposal', requirements.join('\n'));
  write(
    'prd',
    requirements.map((s, i) => ids[i] + ' SHALL ' + s).join('\n'),
    'proposal',
  );
  write('design', requirements.join('\n'), 'prd');
  write('spec', requirements.map((s, i) => ids[i] + ' ' + s).join('\n'), 'prd');
  write(
    'tasks',
    requirements
      .map(
        (s, i) =>
          '- [ ] **T' +
          (i + 1) +
          '** ' +
          s +
          ' <!-- id:T' +
          (i + 1) +
          ' req:' +
          ids[i] +
          ' owner:core-builder -->',
      )
      .join('\n'),
    'spec',
  );
  write(
    'test',
    '# Runtime environment\nRun node --test in an isolated project.\n' +
      ids.join('\n'),
    'spec',
  );
}
