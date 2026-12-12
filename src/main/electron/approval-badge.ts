import {app, nativeImage, powerMonitor, type BrowserWindow} from 'electron';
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
    if (!count) {
      window.setOverlayIcon(null, '');
      return;
    }
    // Only a host-generated numeric label enters this isolated, detached canvas.
    const url: unknown =
      await window.webContents.executeJavaScriptInIsolatedWorld(1001, [
        {
          code: `(()=>{
      const text=${JSON.stringify(text)};
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=64;
      const c=canvas.getContext('2d');
      const h=[0,60,48,40][text.length];
      c.beginPath();
      c.roundRect(2,(64-h)/2,60,h,h/2);
      c.fillStyle='#FFFFFF';c.fill();
      c.lineWidth=3;c.strokeStyle='#000000';c.stroke();
      c.font='bold '+[0,44,36,28][text.length]+'px "Segoe UI", sans-serif';
      c.fillStyle='#000000';
      c.textAlign='center';
      const m=c.measureText(text);
      c.fillText(text,32,32+(m.actualBoundingBoxAscent-m.actualBoundingBoxDescent)/2,53);
      return canvas.toDataURL();
    })()`,
        },
      ]);
    if (
      current !== generation ||
      disposed ||
      window.isDestroyed() ||
      typeof url !== 'string'
    )
      return;
    const icon = nativeImage.createFromDataURL(url);
    if (icon.isEmpty()) throw Error('Empty taskbar overlay');
    last = count;
    window.setOverlayIcon(icon, `${count} pending approvals`);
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
