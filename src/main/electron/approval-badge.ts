import {app, powerMonitor, type BrowserWindow} from 'electron';
import type {ForgeRuntime} from '../daemon/runtime.ts';
import {observeNativePrompts} from '../providers/native-provider-prompts.ts';
import {
  pendingHumanCount,
  pendingAcceptanceCount,
} from '../session/pending-human-count.ts';

export function bindApprovalBadge(
  window: BrowserWindow,
  runtime: ForgeRuntime,
) {
  let generation = 0;
  let last = -1;
  let queued = false;
  let disposed = false;
  const update = async (force = false) => {
    if (disposed || window.isDestroyed()) return;
    const current = ++generation;
    const acceptance = await pendingAcceptanceCount(runtime);
    if (disposed || window.isDestroyed() || current !== generation) return;
    const count = pendingHumanCount(runtime.store.db) + acceptance;
    if (!force && last === count) return;
    if (process.platform !== 'win32' || !count) last = count;
    const text = count > 99 ? '99+' : String(count);
    if (process.platform === 'darwin') {
      app.dock?.setBadge(count ? text : '');
      return;
    }
    if (process.platform !== 'win32') {
      app.setBadgeCount(count);
      return;
    }
    app.setBadgeCount(count);
    last = count;
  };
  const refresh = (force = false) => {
    if (disposed || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      void update(force).catch(() => {
        last = -1;
        console.warn('Approval badge unavailable');
      });
    });
  };
  const restore = () => refresh(true);
  const unsubscribe = observeNativePrompts(refresh);
  window.webContents.on('did-finish-load', restore);
  window.on('show', restore);
  powerMonitor.on('resume', restore);
  window.once('closed', () => {
    disposed = true;
    unsubscribe();
    powerMonitor.off('resume', restore);
  });
  restore();
  return refresh;
}
