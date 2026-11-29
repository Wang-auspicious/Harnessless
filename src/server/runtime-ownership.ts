import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../shared/errors.ts';

export function acquireRuntimeOwnership(dataDir: string): DatabaseSync {
  const ownership = new DatabaseSync(
    join(dataDir, '.forgeops-runtime-owner.sqlite'),
  );
  try {
    // Use a separate database so the OS holds this lock until close/exit
    // without blocking ordinary transactions in the product database.
    ownership.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE');
    return ownership;
  } catch (error) {
    ownership.close();
    const code = (error as {readonly errcode?: number}).errcode;
    if (code === 5 || code === 6) {
      throw new ForgeError(
        'CONFLICT',
        'Another ForgeOps runtime owns this data directory.',
        409,
      );
    }
    throw error;
  }
}
