/**
 * Hardened Electron Preload Bridge (`contextIsolation: true`, `sandbox: true`).
 * Exposes ONLY the authenticated loopback API base URL, per-launch session
 * token, and native directory picker IPC.
 */

import {contextBridge, ipcRenderer} from 'electron';
import type {ForgePreloadBridge} from '../shared/api.ts';

interface BridgeConfigPayload {
  readonly apiBaseUrl?: string;
  readonly sessionToken?: string;
  readonly chatDraftScope?: string;
  readonly storageNamespace?: string;
  readonly hasNativeTitlebarOverlay?: boolean;
  readonly platform?: string;
}

const config = ipcRenderer.sendSync(
  'harnessless:get-bridge-config',
) as BridgeConfigPayload | null;

const bridge: ForgePreloadBridge = {
  apiBaseUrl: config?.apiBaseUrl ?? '',
  sessionToken: config?.sessionToken ?? '',
  chatDraftScope: config?.chatDraftScope,
  storageNamespace: config?.storageNamespace,
  hasNativeTitlebarOverlay: Boolean(config?.hasNativeTitlebarOverlay),
  platform: config?.platform,
  projectPermission: (id, action, identityKey) =>
    ipcRenderer.invoke(
      'harnessless:project-permission',
      id,
      action,
      identityKey,
    ),
  answerNativeProviderPrompt: (id, answer) =>
    ipcRenderer.invoke('harnessless:answer-native-provider-prompt', id, answer),
  readClaudeTerminal: (id, offset) =>
    ipcRenderer.invoke('harnessless:read-claude-terminal', id, offset),
  resizeClaudeTerminal: (id, cols, rows) =>
    ipcRenderer.invoke('harnessless:resize-claude-terminal', id, cols, rows),
  writeClaudeTerminal: (id, text, fromKeyboard) =>
    ipcRenderer.invoke(
      'harnessless:write-claude-terminal',
      id,
      text,
      fromKeyboard,
    ),
  resolveCommandApproval: input =>
    ipcRenderer.invoke('harnessless:resolve-command-approval', input),
  grantRecovery: input =>
    ipcRenderer.invoke('harnessless:grant-recovery', input),
  resolveQualityAcceptance: input =>
    ipcRenderer.invoke('harnessless:resolve-quality-acceptance', input),
  copyQualityEvidenceImage: input =>
    ipcRenderer.invoke('harnessless:copy-quality-evidence-image', input),
  coordinatorApprovalSetting: enabled =>
    ipcRenderer.invoke('harnessless:coordinator-approval-setting', enabled),
  inheritExternalMcpSetting: enabled =>
    ipcRenderer.invoke('harnessless:inherit-external-mcp-setting', enabled),
  copyMessage: (text, html) =>
    ipcRenderer.invoke('harnessless:copy-message', text, html),
  pickDirectory: () => ipcRenderer.invoke('harnessless:pick-directory'),
  openExternal: (url: string) =>
    ipcRenderer.invoke('harnessless:open-external', url),
  openPath: (targetPath: string) =>
    ipcRenderer.invoke('harnessless:open-path', targetPath),
  openInEditor: (targetPath: string) =>
    ipcRenderer.invoke('harnessless:open-in-editor', targetPath),
  setWindowTheme: (theme: 'light' | 'dark') =>
    ipcRenderer.invoke('harnessless:set-window-theme', theme),
};

contextBridge.exposeInMainWorld('harnessless', bridge);
