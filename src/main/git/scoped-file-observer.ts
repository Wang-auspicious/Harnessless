import {lstatSync, watch, type FSWatcher} from 'node:fs';
import {join} from 'node:path';
import {setImmediate} from 'node:timers/promises';

export async function observeScopedFiles<T>(
  checkout: string,
  paths: readonly string[],
  run: () => Promise<T>,
): Promise<{result: T; touched: boolean}> {
  const directories = new Map<string, Map<string, 'file' | 'directory'>>();
  const key = (name: string) =>
    process.platform === 'win32' ? name.toLowerCase() : name;
  for (const path of paths) {
    let directory = checkout;
    const segments = path.split('/');
    for (const [index, part] of segments.entries()) {
      const children =
        directories.get(directory) ?? new Map<string, 'file' | 'directory'>();
      children.set(
        key(part),
        index === segments.length - 1 ? 'file' : 'directory',
      );
      directories.set(directory, children);
      directory = join(directory, part);
      if (!lstatSync(directory, {throwIfNoEntry: false})?.isDirectory()) break;
    }
  }
  let touched = false;
  const monitors: FSWatcher[] = [];
  try {
    for (const [directory, children] of directories) {
      const monitor = watch(directory, {persistent: false}, (event, name) => {
        const child = name ? children.get(key(name)) : undefined;
        // On Windows, building a sibling can change the timestamp of a watched ancestor.
        if (
          !name ||
          child === 'file' ||
          (child === 'directory' && event === 'rename')
        )
          touched = true;
      });
      monitor.on('error', () => {
        touched = true;
      });
      monitors.push(monitor);
    }
    const result = await run();
    await setImmediate();
    return {result, touched};
  } finally {
    for (const monitor of monitors) monitor.close();
  }
}
