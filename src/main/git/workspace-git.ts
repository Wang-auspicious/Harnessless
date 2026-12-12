import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {WorkspaceTreeEntry} from '../../shared/workspace-browser.ts';

const exec = promisify(execFile);
export async function workspaceGit(
  root: string,
  args: string[],
  maxBuffer = 8 * 1024 * 1024,
) {
  const {stdout} = await exec(
    'git',
    [
      '--no-optional-locks',
      '--no-replace-objects',
      '--no-pager',
      '-C',
      root,
      ...args,
    ],
    {
      encoding: 'buffer',
      timeout: 7000,
      maxBuffer,
      windowsHide: true,
      env: {...process.env, LC_ALL: 'C'},
    },
  );
  return stdout;
}

export function workspaceChangeStatus(
  state: string,
): NonNullable<WorkspaceTreeEntry['status']> {
  if (state === '??') {
    return 'U';
  }
  if (state.includes('U') || state === 'AA' || state === 'DD') {
    return 'C';
  }
  if (state.includes('D')) {
    return 'D';
  }
  if (state.includes('A')) {
    return 'A';
  }
  return 'M';
}
