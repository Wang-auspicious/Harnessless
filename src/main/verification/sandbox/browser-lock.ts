import {lstatSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {sha256Text} from '../../core/canonical-json.ts';

export const missingBrowserLock =
  'Framework dependencies require the target repository npm lockfile or a pre-provisioned checkout.';

export function browserLock(cwd: string) {
  const pin = process.env.HARNESSLESS_TESTPILOT_NPM_PIN;
  const path = process.env.HARNESSLESS_TESTPILOT_NPM_LOCK;
  if (!pin || !path) return;
  try {
    const pkg = join(cwd, 'package.json');
    if (!lstatSync(pkg).isFile() || !lstatSync(path).isFile()) return;
    const lock = readFileSync(path);
    if (
      pin ===
      sha256Text(
        readFileSync(pkg, 'utf8').trim() + '\n' + lock.toString('utf8'),
      )
    )
      return {lock, pin};
  } catch {
    return;
  }
}
