import {lstatSync, realpathSync, statSync} from 'node:fs';
import {isAbsolute, join, relative} from 'node:path';
import type {RepositoryEntry} from '../../shared/types.ts';
import type {ForgeStore} from './database.ts';

export function directoryIdentity(path: string) {
  if (!isAbsolute(path)) return null;
  try {
    const root = realpathSync.native(path);
    const st = statSync(root, {bigint: true});
    if (!st.isDirectory() || !st.ino) return null;
    const git = lstatSync(join(root, '.git'), {
      bigint: true,
      throwIfNoEntry: false,
    });
    return {
      root,
      directoryId: st.dev + '/' + st.ino,
      birth: String(st.birthtimeNs),
      gitId: git ? [git.dev, git.ino, git.birthtimeNs].join('/') : null,
    };
  } catch {
    return null;
  }
}

export type ProjectIdentity = NonNullable<ReturnType<typeof directoryIdentity>>;

export function matchesProject(
  current: ProjectIdentity,
  saved: ProjectIdentity | undefined,
  createdAt: string,
) {
  if (!saved)
    return (
      Number(current.birth) / 1e6 <= Date.parse(createdAt) + 1 &&
      Number(current.birth) > 0
    );
  return (
    !relative(saved.root, current.root) &&
    current.directoryId === saved.directoryId &&
    current.birth === saved.birth &&
    (!saved.gitId || saved.gitId === current.gitId)
  );
}

export function currentRepository(store: ForgeStore, repo: RepositoryEntry) {
  const identity = directoryIdentity(repo.localPath);
  const key = 'repository-identity:' + repo.id;
  const saved = store.getMeta<ProjectIdentity>(key);
  if (
    !identity ||
    !matchesProject(identity, saved ?? undefined, repo.createdAt)
  )
    return false;
  if (!saved || (!saved.gitId && identity.gitId)) store.setMeta(key, identity);
  return true;
}
