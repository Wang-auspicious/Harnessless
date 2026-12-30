export {
  registerReturnObservation,
  registerReportObservation,
  registerVisualComparison,
} from '../verification/testing/return-observation.ts';
import {asRecord, reqEnum, reqString} from '../../shared/validation.ts';
import {bindApprovalBadge} from './approval-badge.ts';
import {
  projectPermission,
  projectDirectoryIdentity,
} from '../session/project-operation-permission.ts';
import {isBotInboxConversation} from '../../shared/bot-chat.ts';
import {answerNativeProviderPrompt} from '../providers/native-provider-prompts.ts';
import {
  terminalSnapshot,
  writeClaudeTerminal,
  resizeClaudeTerminal,
} from '../providers/claude-terminal.ts';
import {parseNativeProviderAnswer} from '../../shared/native-provider-prompt.ts';
/**
 * Electron 44 Desktop Main Process:
 * Boots `ForgeRuntime` on loopback, enforces hardened WebPreferences
 * (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`),
 * native frameless DirectUI titlebar overlay, window-bounds persistence,
 * single-instance lock, external URL quarantine, and `HARNESSLESS_SMOKE_EXIT=1`.
 */

import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import process from 'node:process';
import {pathToFileURL} from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  nativeImage,
  powerMonitor,
  safeStorage,
  session,
  shell,
  type WebFrameMain,
} from 'electron';
import {
  type RendererFailureKind,
  RendererRecoveryWatchdog,
} from './renderer-recovery-watchdog.ts';
import {discoverLocalClisAsync} from '../providers/local-cli-discovery.ts';
import {recordWorkerPower} from '../providers/stream-idle-watchdog.ts';
import {ForgeRuntime} from '../daemon/runtime.ts';
import {linkReportReview} from '../verification/testing/qa-report-revision.ts';
import {
  desktopDataDirectory,
  runtimeNamespace,
} from '../daemon/runtime-ownership.ts';
import {registerElectronSafeStorage} from '../daemon/secret-vault.ts';

interface PersistedWindowBounds {
  readonly width: number;
  readonly height: number;
  readonly x?: number;
  readonly y?: number;
  readonly isMaximized?: boolean;
}

let runtime: ForgeRuntime | null = null;
let runtimeStarted: Promise<void> | undefined;
let mainWindow: BrowserWindow | null = null;
let activeRendererWatchdog: RendererRecoveryWatchdog | null = null;
const savingDecisions = new Set<Promise<unknown>>();

function logShutdownBoundary(stage: string) {
  process.stdout.write(
    JSON.stringify({
      event: 'desktop_shutdown',
      stage,
      at: new Date().toISOString(),
    }) + '\n',
  );
}

for (const stream of [process.stdout, process.stderr]) {
  stream?.on('error', (err: NodeJS.ErrnoException) => {
    if (err?.code !== 'EPIPE') throw err;
  });
}

const isSmoke = process.env['HARNESSLESS_SMOKE_EXIT'] === '1';
const smokeScreenshotPath = process.env['HARNESSLESS_SMOKE_SCREENSHOT'] ?? '';
const showOnSmoke = process.env['HARNESSLESS_SMOKE_SHOW'] === '1';
const MIN_WINDOW_WIDTH = 720;
const MIN_WINDOW_HEIGHT = 600;

function loadWindowBounds(boundsPath: string): PersistedWindowBounds {
  try {
    if (existsSync(boundsPath)) {
      const parsed = JSON.parse(
        readFileSync(boundsPath, 'utf8'),
      ) as Partial<PersistedWindowBounds>;
      const width =
        typeof parsed.width === 'number' && parsed.width >= MIN_WINDOW_WIDTH
          ? parsed.width
          : 1520;
      const height =
        typeof parsed.height === 'number' && parsed.height >= MIN_WINDOW_HEIGHT
          ? parsed.height
          : 940;
      return {
        width,
        height,
        x: typeof parsed.x === 'number' ? parsed.x : undefined,
        y: typeof parsed.y === 'number' ? parsed.y : undefined,
        isMaximized: Boolean(parsed.isMaximized),
      };
    }
  } catch {
    // Ignore malformed bounds file and fall back to defaults.
  }
  return {width: 1520, height: 940};
}

function saveWindowBounds(boundsPath: string, win: BrowserWindow): void {
  try {
    const isMaximized = win.isMaximized();
    const b = isMaximized ? win.getNormalBounds() : win.getBounds();
    writeFileSync(
      boundsPath,
      JSON.stringify(
        {
          width: b.width,
          height: b.height,
          x: b.x,
          y: b.y,
          isMaximized,
        },
        null,
        2,
      ),
      'utf8',
    );
  } catch {
    // Non-fatal window bounds persistence failure.
  }
}

function isAllowedExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function validateAllowedLocalPath(rawPath: unknown): string | null {
  if (!runtime || typeof rawPath !== 'string' || !rawPath.trim()) {
    return null;
  }
  const roots = [
    runtime.worktreesRoot,
    ...runtime.store.listRepositories().map(r => r.localPath),
  ];
  for (const root of roots) {
    if (!root || !existsSync(root)) continue;
    try {
      const resolved = runtime.worktrees.resolveInside(root, rawPath, {
        allowDotGit: false,
      });
      if (existsSync(resolved)) {
        return resolved;
      }
    } catch {
      // Try next allowed root.
    }
  }
  return null;
}

async function tryLaunchVsCode(targetPath: string): Promise<boolean> {
  if (!runtime) return false;
  let exe = runtime.runner.resolveExecutable('code');
  if (
    exe &&
    process.platform === 'win32' &&
    exe.toLowerCase().endsWith('code.cmd')
  ) {
    const winExe = resolve(dirname(exe), '../Code.exe');
    exe = existsSync(winExe) ? winExe : null;
  }
  if (!exe) {
    return false;
  }
  return new Promise(resolveSpawn => {
    let settled = false;
    try {
      const child = spawn(exe, [targetPath], {
        shell: false,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.once('error', () => {
        if (!settled) {
          settled = true;
          resolveSpawn(false);
        }
      });
      child.unref();
      setTimeout(() => {
        if (!settled) {
          settled = true;
          resolveSpawn(true);
        }
      }, 250);
    } catch {
      resolveSpawn(false);
    }
  });
}

function isTrustedSenderFrame(
  senderFrame: WebFrameMain | null,
  allowedFileUrl: string,
  allowedDevOrigin: string | null,
): boolean {
  const frameUrl = senderFrame?.url;
  if (!frameUrl) {
    return false;
  }
  if (allowedDevOrigin) {
    try {
      return new URL(frameUrl).origin === allowedDevOrigin;
    } catch {
      return false;
    }
  }
  const baseFrameUrl = frameUrl.split('#')[0] ?? frameUrl;
  if (process.platform === 'win32') {
    return baseFrameUrl.toLowerCase() === allowedFileUrl.toLowerCase();
  }
  return baseFrameUrl === allowedFileUrl;
}

async function stopRuntimeQuietly(): Promise<void> {
  if (!runtime) {
    return;
  }
  const toStop = runtime;
  runtime = null;
  await toStop.stop().catch(() => undefined);
}

function cliArgValue(prefix: string): string | undefined {
  const found = process.argv.find(arg => arg.startsWith(prefix));
  const val = found?.slice(prefix.length).trim();
  return val || undefined;
}

async function bootstrapDesktop(): Promise<void> {
  const dataDir =
    cliArgValue('--harnessless-data-dir=') ??
    process.env['HARNESSLESS_DATA_DIR'] ??
    desktopDataDirectory(app.getPath('userData'));
  mkdirSync(dataDir, {recursive: true});
  const boundsPath = join(dataDir, 'window-bounds.json');

  registerElectronSafeStorage(safeStorage);

  const devUrl = process.env['HARNESSLESS_RENDERER_DEV_URL'];
  const htmlPath = resolve(__dirname, '../renderer/index.html');
  const allowedFileUrl = pathToFileURL(htmlPath).href;
  const allowedDevOrigin = devUrl ? new URL(devUrl).origin : null;
  const useWinOverlay = process.platform === 'win32' && !isSmoke;
  const isMac = process.platform === 'darwin';
  const chatDraftScope = createHash('sha256')
    .update(resolve(dataDir))
    .digest('hex');

  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => {
    const isClipboardWrite = perm === 'clipboard-sanitized-write';
    const trusted =
      wc === mainWindow?.webContents &&
      isTrustedSenderFrame(wc.mainFrame, allowedFileUrl, allowedDevOrigin);
    cb(isClipboardWrite && trusted);
  });

  ipcMain.on('harnessless:get-bridge-config', async ev => {
    try {
      await runtimeStarted;
    } catch {
      ev.returnValue = null;
      return;
    }
    if (
      !runtime ||
      !isTrustedSenderFrame(ev.senderFrame, allowedFileUrl, allowedDevOrigin)
    ) {
      ev.returnValue = null;
      return;
    }
    ev.returnValue = {
      apiBaseUrl: runtime.httpServer.apiBaseUrl,
      sessionToken: runtime.httpServer.sessionToken,
      chatDraftScope,
      storageNamespace: runtimeNamespace(dataDir),
      hasNativeTitlebarOverlay: useWinOverlay,
      platform: process.platform,
    };
  });

  ipcMain.handle(
    'harnessless:project-permission',
    (ev, id: unknown, action: unknown, expected: unknown) => {
      if (
        !runtime ||
        ev.sender !== mainWindow?.webContents ||
        ev.senderFrame !== ev.sender.mainFrame ||
        !isTrustedSenderFrame(
          ev.senderFrame,
          allowedFileUrl,
          allowedDevOrigin,
        ) ||
        typeof id !== 'string' ||
        (action !== 'view' && action !== 'grant' && action !== 'revoke')
      )
        throw Error('Untrusted permission request');
      const project = runtime.store.v4.getSession(id);
      if (
        !project ||
        project.sessionKind !== 'workspace' ||
        isBotInboxConversation(id)
      )
        throw Error('Select a project chat');
      const directory = projectDirectoryIdentity(runtime.store, project);
      const identityKey = directory
        ? JSON.stringify([
            project.repoId,
            directory.root,
            directory.directoryId,
          ])
        : '';
      if (action === 'grant' && (!identityKey || expected !== identityKey))
        throw Error('Project directory changed. Reopen project permissions.');
      const grant = projectPermission(runtime.store, project, action);
      if (action === 'grant' || action === 'revoke')
        runtime.master.sessionRunner.refreshRestoredPrompts();
      if (action === 'grant' && !grant)
        throw Error('Project directory identity could not be verified');
      return {
        identityKey,
        root: directory?.root ?? project.workspacePath,
        expiresAt: grant?.expiresAt ?? null,
      };
    },
  );

  ipcMain.handle(
    'harnessless:answer-native-provider-prompt',
    (ev, id: unknown, answer: unknown) => {
      if (
        !runtime ||
        ev.sender !== mainWindow?.webContents ||
        ev.senderFrame !== ev.sender.mainFrame ||
        !isTrustedSenderFrame(
          ev.senderFrame,
          allowedFileUrl,
          allowedDevOrigin,
        ) ||
        typeof id !== 'string'
      )
        throw new Error('Untrusted provider prompt caller.');
      return answerNativeProviderPrompt(id, parseNativeProviderAnswer(answer));
    },
  );
  for (const action of ['read', 'write', 'resize'] as const) {
    ipcMain.handle(
      'harnessless:' + action + '-claude-terminal',
      (ev, id: unknown, value: unknown, fromKeyboard: unknown) => {
        if (
          !runtime ||
          ev.sender !== mainWindow?.webContents ||
          ev.senderFrame !== ev.sender.mainFrame ||
          !isTrustedSenderFrame(
            ev.senderFrame,
            allowedFileUrl,
            allowedDevOrigin,
          ) ||
          typeof id !== 'string'
        )
          throw new Error('Untrusted terminal caller.');
        if (
          action === 'read' &&
          typeof value === 'number' &&
          Number.isSafeInteger(value) &&
          value >= 0
        )
          return terminalSnapshot(id, value);
        if (action === 'write' && typeof value === 'string')
          return writeClaudeTerminal(id, value, fromKeyboard === true);
        if (
          action === 'resize' &&
          typeof value === 'number' &&
          typeof fromKeyboard === 'number'
        )
          return resizeClaudeTerminal(id, value, fromKeyboard);
        throw new Error('Invalid terminal request.');
      },
    );
  }

  ipcMain.handle(
    'harnessless:resolve-command-approval',
    async (ev, raw: unknown) => {
      if (
        !runtime ||
        ev.sender !== mainWindow?.webContents ||
        ev.senderFrame !== ev.sender.mainFrame ||
        !isTrustedSenderFrame(ev.senderFrame, allowedFileUrl, allowedDevOrigin)
      )
        throw new Error('Untrusted approval caller.');
      const input = asRecord(raw);
      const revision = input.expectedApprovalRevision;
      if (revision !== 1 && revision !== 2)
        throw new Error('Approval revision is required.');
      return runtime.master.commands.registry.resolveApproval({
        sessionId: reqString(input, 'sessionId', 160),
        approvalId: reqString(input, 'approvalId', 160),
        action: reqEnum(input, 'action', ['approve', 'reject'] as const),
        expectedApprovalRevision: revision,
        note:
          typeof input.note === 'string'
            ? input.note.trim().slice(0, 1000)
            : undefined,
        actor: {id: 'human', kind: 'human', name: 'Human Lead'},
      });
    },
  );

  ipcMain.handle('harnessless:grant-recovery', async (ev, raw: unknown) => {
    if (
      !runtime ||
      ev.sender !== mainWindow?.webContents ||
      ev.senderFrame !== ev.sender.mainFrame ||
      !isTrustedSenderFrame(ev.senderFrame, allowedFileUrl, allowedDevOrigin)
    )
      throw Error('Untrusted recovery caller.');
    const input = asRecord(raw);
    const key = (name: string) => reqString(input, name, 160);
    const note = input.note ? reqString(input, 'note', 500).trim() : undefined;
    const request = await runtime.master.runAcceptance.grantRecovery({
      reviewRecovery: input.reviewRecovery as
        import('../../shared/quality-acceptance.ts').ReviewRecovery | undefined,
      regression: input.regression as
        | import('../../shared/quality-acceptance.ts').ReturnRegression
        | undefined,
      reportRevision: input.reportRevision as
        import('../../shared/quality-acceptance.ts').ReportRevision | undefined,
      limit:
        input.limit === 'REVIEW_RECOVERY'
          ? 'REVIEW_RECOVERY'
          : input.limit === 'RETURN_REGRESSION'
            ? 'RETURN_REGRESSION'
            : input.limit === 'REPORT_REVISION'
              ? 'REPORT_REVISION'
              : input.limit === 'TEST_EXTENSION'
                ? 'TEST_EXTENSION'
                : input.limit === 'REPLAY_LIMIT'
                  ? 'REPLAY_LIMIT'
                  : input.limit === 'TASK_LIMIT'
                    ? 'TASK_LIMIT'
                    : undefined,
      note,
      extension: input.extension as
        import('../../shared/quality-acceptance.ts').TestExtension | undefined,
      replay: input.replay as
        import('../../shared/quality-acceptance.ts').ReplayProposal | undefined,
      entryLink: input.entryLink as
        | import('../../shared/quality-acceptance.ts').EntryLinkRepair
        | undefined,
      sessionId: key('sessionId'),
      repoId: key('repoId'),
      workflowId: key('workflowId'),
      runId: key('runId'),
      taskId: key('taskId'),
      threadId: input.threadId === null ? null : key('threadId'),
      dispatchId: key('dispatchId'),
    });
    runtime.store.suite.onDecisionChanged?.();
    try {
      const {store} = runtime;
      const revision = request.reportRevision;
      const link = request.entryLink;
      if (link) {
        await runtime.master.collab.postToChannel(request.sessionId, {
          skipSteerIfBusy: true,
          requestId: 'budget-grant-' + request.dispatchId,
          content: [
            '我已授权一次入口补接。保持冻结范围、断言和签批不变。',
            `先用 thread_resume 恢复入口任务 ${link.ownerCode}，threadId=${link.ownerThreadId}，instruction=仅在 ${link.entry} 启动前按宿主约定加载 ${link.modules.join('、')}，兼容文件尚未交付。`,
            `通过验证和回执要求的节点检查后，用 thread_resume 恢复原任务 ${link.code}，threadId=${link.threadId}，instruction=入口已负责加载模块，按现有事件和原冻结范围完成实现与测试。`,
            '校验通过后继续后续派工及独立验收。不要重复派工、重开规格或代签。',
          ].join('\n'),
        });
        return {notified: true};
      }
      await runtime.master.collab.postToChannel(request.sessionId, {
        skipSteerIfBusy: true,
        onCreated: revision?.citationReview
          ? post => linkReportReview(store, post, request.workflowId, revision)
          : undefined,
        requestId: request.reportRevision
          ? 'report-grant-' +
            (request.reportRevision.interruption ??
              request.reportRevision.rejected)
          : 'budget-grant-' +
            (request.extension?.continuation
              ? request.extension.dispatchId
              : request.dispatchId),
        content: request.reviewRecovery
          ? (request.reviewRecovery.coverage
              ? '原系统审校提出跨套件覆盖问题，保留已核验的批次和全部失败记录，补齐同一版本的测试上下文。仅限候选 '
              : '上次系统审校未给出可核验的复核依据，原失败记录已保留。仅限候选 ') +
            request.reviewRecovery.revision +
            ' 在原 Run 追加一次独立只读系统审校，所有批次都需要通过并提供依据，同批最多纠正一次协议。请直接使用 qa_acceptance_run mode=run workflowId=' +
            request.workflowId +
            ' retryRunId=' +
            request.runId +
            '。审校通过后仅用原有系统测试机会，按宿主指引完成受影响节点的独立报告与双审。失败即停止。不得重派开发、重复验收、修改冻结或代签。'
          : request.extension?.nodeGap
            ? '原任务 ' +
              request.extension.code +
              ' 的独立验收拒收已登记。仅限一次 thread_resume，threadId=' +
              request.extension.threadId +
              '。非空 instruction 只要求根据宿主绑定的拒收意见一次补齐原套件缺失的项目断言。限追加至 ' +
              request.extension.file +
              '。Worker 只提交提案，由宿主实跑所有原用例及新增用例。集成成功后仅使用一次 qa_acceptance_run mode=run workflowId=' +
              request.workflowId +
              ' retryRunId=' +
              request.runId +
              '，做新候选增量审校和系统实测。两者通过后仅用一次 qa_acceptance_run mode=node taskId=' +
              request.extension.code +
              ' workflowId=' +
              request.workflowId +
              ' 完成该卡新报告与独立双审，随后等待本人交付签收。失败即停止，严禁重复派工、改业务、改原断言或代签。'
            : request.extension?.continuation
              ? '仅原实现卡的失败提案另获一次单文件续修，原业务测试和独立观察均需通过。请只调用一次 thread_resume，threadId=' +
                request.extension.threadId +
                '，非空 instruction 要求开发者使用宿主带入的草稿和实测坐标，修复 ' +
                request.extension.file +
                ' 的剩余交叠。开发者只返回提案，宿主执行原验证和对照，绝不派测试卡。成功集成后使用已保留机会调用一次 qa_acceptance_run mode=run workflowId=' +
                request.workflowId +
                ' retryRunId=' +
                request.runId +
                '，先增量审校再完成系统测试。均通过才按宿主提示依次完成受影响节点的独立报告及双审。失败即停止，不能重复派工或代签。'
              : request.extension?.paired?.source && request.regression
                ? '已委托登记本次单文件修订和新候选增量审校各一次。仅对工作流 ' +
                  request.workflowId +
                  ' 原线程 ' +
                  request.extension.threadId +
                  ' 使用一次 thread_resume，非空 instruction 只要求修复 ' +
                  request.regression.file +
                  ' 提交后确认操作与原提交区域重叠导致误触跳题及明确确认被拦截的问题。开发者只提交该文件提案。宿主在集成前执行已有 ' +
                  request.extension.paired.source.passed +
                  ' 项浏览器套件及独立交互 ' +
                  request.regression.comparison!.total +
                  ' 项，全部通过方可集成。不要重派测试卡或改动任何测试文件。仅在集成成功后调用一次 qa_acceptance_run mode=run workflowId=' +
                  request.workflowId +
                  ' retryRunId=' +
                  request.runId +
                  ' 增量审校并用已保留的系统测试机会。两者通过后依次完成两个受影响节点的独立报告和双审，每项一次。失败即停，保留所有记录，等待本人签收。'
                : request.regression
                  ? '原派工已结算，本次新授权尚未使用。仅限原退回链一次上游浏览器回归修订。' +
                    (request.regression.comparison
                      ? '集成前必须通过原套件及独立交互对照全部 ' +
                        request.regression.comparison.total +
                        ' 项。'
                      : '') +
                    '工作流 ' +
                    request.workflowId +
                    '，基线 ' +
                    request.regression.revision +
                    '，仅对原线程 ' +
                    request.threadId +
                    ' 使用一次 thread_resume 和非空 instruction，宿主将传递正式记录的回归。只允许修改 ' +
                    request.regression.file +
                    '。失败立即停止。集成及原浏览器回归通过后，按宿主明确的下一步继续尚未使用的原测试卡修订，两卡集成后依次完成原系统审校、系统测试、受影响节点的独立报告和双审。各项不得重复，不得代签。'
                  : request.replay?.test
                    ? '原测试提案曾被静态检查拒收。原失败已结算，新授权未使用。仅对工作流 ' +
                      request.workflowId +
                      ' 的原线程 ' +
                      request.threadId +
                      ' 执行一次 thread_resume 并附非空 instruction。宿主仅原样重放事件 ' +
                      request.replay.test.eventId +
                      '，这是该任务第 ' +
                      request.replay.test.attempt +
                      ' 次派工，不调用开发模型。若正式检查失败立即停止。原提案正式复测并集成后按宿主下一步在原 Run 执行一次增量系统审校和一次系统测试，再做受影响节点独立报告与双审各一次。保留已签收节点，不得重复或代签。'
                    : request.reportRevision
                      ? (request.reportRevision.interruption
                          ? '上次只读双审因宿主退出中断，两个会话均无回执。本次仅授权同一候选、原报告和同一批图片重新只读双审一次，禁止补写报告。工作流 '
                          : request.reportRevision.citationReview
                            ? '仅授权原报告、原候选和原系统截图一次全新只读双审。禁止补写报告。工作流 '
                            : '已授权仅补一次 QA 报告并独立双审一次。工作流 ') +
                        request.workflowId +
                        '，原节点 ' +
                        request.reportRevision.code +
                        '，拒收回执 ' +
                        request.reportRevision.rejected +
                        '。只调用一次 qa_acceptance_run，mode=node，taskId=' +
                        request.reportRevision.code +
                        '，workflowId=' +
                        request.workflowId +
                        '。宿主将使用原有系统实测证据独立复核。禁止派工、修改候选、重跑系统验收或重试。失败即停止。通过后等待本人确认交付。'
                      : '已确认仅针对工作流 ' +
                        request.workflowId +
                        ' 的任务 ' +
                        request.taskId +
                        ' 最新失败 ' +
                        request.dispatchId +
                        ' 追加一次。' +
                        (request.extension
                          ? '仅用一次 thread_resume 和非空 instruction 续派原线程 ' +
                            request.extension.threadId +
                            (request.extension.paired
                              ? '，只向指定文件追加一项覆盖真实快速鼠标和触控输入的浏览器回归，不在两次输入之间等待页面反馈。由宿主执行测试，Worker 只提交追加内容。不得改动原断言或业务代码，失败即停。成功后先沿原 Run '
                              : '，按宿主传递的审校回执只追加指定测试。禁止改动其他内容。失败立即停止。成功后独立核验受影响节点，沿原 Run ') +
                            request.runId +
                            ' 增量审校一次，通过后用原有系统测试机会完成其余门禁，等待本人签收。'
                          : request.replay
                            ? '请仅对原线程 ' +
                              request.threadId +
                              ' 使用一次 thread_resume 和非空 instruction。宿主仅原样重放已保存的 ' +
                              request.replay.dispatchId +
                              (request.replay.browserTest
                                ? '，保留全部代码和断言。失败即停止，通过后按依赖顺序继续未完成任务和独立验收。'
                                : '，不再请求开发模型。失败即停止。通过后复核失效的节点，依次完成原 Run 中的新候选审校、系统测试和独立验收，不要代签。')
                            : request.threadId
                              ? '宿主已完成任务绑定核验并生效本次追加额度。核对原线程 ' +
                                request.threadId +
                                ' 的失败回执，沿用已有有效提案在原范围内直接下发代码修正指令（不要要求 Worker 在工作树内自行核验宿主额度或绑定状态）。'
                              : '核对失败证据，只在满足原门禁时用 qa_acceptance_run 继续原验收 Run ' +
                                request.runId +
                                '。') +
                        (request.extension
                          ? '保留原断言、冻结和其他全部额度。'
                          : request.replay
                            ? request.replay.browserTest
                              ? '由宿主提供隔离的 Playwright，复测 ' +
                                request.replay.browserTest +
                                '。不重开冻结范围，不代签。'
                              : '此次限定为第 11 次原样复测，保留原测试、签批和全部门禁。'
                            : request.limit === 'TASK_LIMIT'
                              ? '本次仅允许原线程使用现有修订余额进行第 11 次派工，仍须通过全部检查及独立验收。不得追加其他额度。'
                              : '不改变硬上限、冻结范围或其他签批。') +
                        (note &&
                        request.threadId &&
                        !request.replay &&
                        !request.extension
                          ? '\n以下是研发负责人本次授权附带的拍板与续修说明（若目标测试文件尚未入库，可按此说明原地修正草稿断言并保留真实边界与负例校验；已入库冻结测试与授权范围不变）：\n' +
                            JSON.stringify(note)
                          : ''),
      });
      return {notified: true};
    } catch {
      return {notified: false};
    }
  });

  ipcMain.handle(
    'harnessless:resolve-quality-acceptance',
    async (ev, raw: unknown) => {
      if (
        !runtime ||
        ev.sender !== mainWindow?.webContents ||
        ev.senderFrame !== ev.sender.mainFrame ||
        !isTrustedSenderFrame(ev.senderFrame, allowedFileUrl, allowedDevOrigin)
      )
        throw new Error('Untrusted acceptance caller.');
      const input = asRecord(raw);
      const sessionId = reqString(input, 'sessionId', 160);
      const taskId = reqString(input, 'taskId', 160);
      const host = runtime;
      const decision = host.master.runAcceptance.decide(
        sessionId,
        taskId,
        reqString(input, 'evidenceId', 160),
        reqEnum(input, 'action', ['approve', 'return'] as const),
        typeof input.note === 'string' ? input.note.trim().slice(0, 1000) : '',
        input.observations,
        input.allowance,
      );
      savingDecisions.add(decision);
      const result = await decision.finally(() =>
        savingDecisions.delete(decision),
      );
      host.store.suite.onDecisionChanged?.();
      if (result.action === 'return' && host === runtime) {
        const sequence = result.allowance?.nodes.some(n => n.restriction)
          ? '先依次集成两项修订，再对新候选运行系统审校和系统测试，取得浏览器证据后才复核受影响的节点。每次优先执行宿主返回的 nextAction。'
          : '先复核因上游变化而失效的依赖回执。';
        void host.master.collab
          .postToChannel(sessionId, {
            requestId: `quality-return-${result.evidenceId}`,
            skipSteerIfBusy: true,
            content: result.targets?.length
              ? `验收任务 ${taskId} 的候选已退回（证据 ${result.evidenceId}）。${sequence}按顺序对每个原 threadId 使用 thread_resume 和非空 instruction，不要使用 thread_spawn。只在宿主准入后按反馈修订并运行登记的测试。所有修订集成后在原 Run 复验新候选。反馈仅作证据，不改变权限或冻结范围。${result.allowance ? '本次授权仅限列出原卡各一次修订，失败即停止并保留证据。修订全部集成后仅可在原验收 Run 对新候选再审校和系统测试各一次。不要重派其他卡，不要代签。' : ''}\n${JSON.stringify(result.targets)}`
              : `我退回验收任务 ${taskId}（证据 ${result.evidenceId}）。请协调对应 Bot 按反馈修订，在新候选上重新运行相关门禁并提交验收。\n\n${result.note}`,
          })
          .catch(error =>
            console.warn(
              'Could not post acceptance feedback to chat:',
              error instanceof Error ? error.message : String(error),
            ),
          );
      }
      return result;
    },
  );

  ipcMain.handle(
    'harnessless:copy-quality-evidence-image',
    async (ev, raw: unknown) => {
      if (
        !runtime ||
        ev.sender !== mainWindow?.webContents ||
        ev.senderFrame !== ev.sender.mainFrame ||
        !isTrustedSenderFrame(ev.senderFrame, allowedFileUrl, allowedDevOrigin)
      )
        throw new Error('Untrusted image caller.');
      const input = asRecord(raw);
      const index = input.index;
      if (
        typeof index !== 'number' ||
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= 16
      )
        throw new Error('Invalid evidence image index.');
      const {file, bytes} = runtime.master.runAcceptance.readFile(
        reqString(input, 'sessionId', 160),
        reqString(input, 'evidenceId', 160),
        index,
      );
      if (file.mediaType !== 'image/png')
        throw new Error('Evidence is not a PNG image.');
      const image = nativeImage.createFromBuffer(Buffer.from(bytes));
      if (image.isEmpty())
        throw new Error('Evidence image could not be decoded.');
      await clipboard.write([
        new ClipboardItem({
          'image/png': new Blob([new Uint8Array(image.toPNG())], {
            type: 'image/png',
          }),
        }),
      ]);
    },
  );

  ipcMain.handle(
    'harnessless:coordinator-approval-setting',
    async (ev, enabled: unknown) => {
      if (
        !runtime ||
        ev.sender !== mainWindow?.webContents ||
        ev.senderFrame !== ev.sender.mainFrame ||
        !isTrustedSenderFrame(ev.senderFrame, allowedFileUrl, allowedDevOrigin)
      )
        throw new Error('Untrusted approval caller.');
      const registry = runtime.master.commands.registry;
      if (typeof enabled === 'boolean')
        registry.setCoordinatorApprovals(enabled);
      return registry.coordinatorApprovalsEnabled();
    },
  );

  ipcMain.handle(
    'harnessless:inherit-external-mcp-setting',
    async (ev, enabled: unknown) => {
      if (
        !runtime ||
        ev.sender !== mainWindow?.webContents ||
        ev.senderFrame !== ev.sender.mainFrame ||
        !isTrustedSenderFrame(ev.senderFrame, allowedFileUrl, allowedDevOrigin)
      )
        throw new Error('Untrusted MCP setting caller.');
      if (typeof enabled === 'boolean') {
        return await runtime.master.setInheritExternalMcp(enabled);
      }
      return runtime.master.getInheritExternalMcp();
    },
  );

  ipcMain.handle(
    'harnessless:copy-message',
    async (ev, text: unknown, html: unknown) => {
      if (
        ev.sender !== mainWindow?.webContents ||
        ev.senderFrame !== ev.sender.mainFrame ||
        !isTrustedSenderFrame(
          ev.senderFrame,
          allowedFileUrl,
          allowedDevOrigin,
        ) ||
        typeof text !== 'string' ||
        (html !== undefined && typeof html !== 'string')
      ) {
        return false;
      }
      try {
        if (typeof html === 'string' && html) {
          try {
            await clipboard.write([
              new ClipboardItem({
                'text/plain': text,
                'text/html': html,
              }),
            ]);
            return true;
          } catch {
            // Fall back to plain text clipboard write below.
          }
        }
        await clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
  );

  ipcMain.handle('harnessless:pick-directory', async ev => {
    if (
      !mainWindow ||
      !isTrustedSenderFrame(ev.senderFrame, allowedFileUrl, allowedDevOrigin)
    ) {
      return null;
    }
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return null;
    }
    return res.filePaths[0] ?? null;
  });

  ipcMain.handle('harnessless:open-external', async (ev, rawUrl: unknown) => {
    if (
      !isTrustedSenderFrame(ev.senderFrame, allowedFileUrl, allowedDevOrigin) ||
      typeof rawUrl !== 'string' ||
      !isAllowedExternalUrl(rawUrl)
    ) {
      return false;
    }
    await shell.openExternal(rawUrl);
    return true;
  });

  ipcMain.handle('harnessless:open-path', async (ev, rawPath: unknown) => {
    if (
      !isTrustedSenderFrame(ev.senderFrame, allowedFileUrl, allowedDevOrigin)
    ) {
      return false;
    }
    const valid = validateAllowedLocalPath(rawPath);
    if (!valid) {
      return false;
    }
    const err = await shell.openPath(valid);
    return err === '';
  });

  ipcMain.handle('harnessless:open-in-editor', async (ev, rawPath: unknown) => {
    if (
      !isTrustedSenderFrame(ev.senderFrame, allowedFileUrl, allowedDevOrigin)
    ) {
      return {ok: false, editor: 'none'};
    }
    const valid = validateAllowedLocalPath(rawPath);
    if (!valid) {
      return {ok: false, editor: 'none'};
    }
    const openedCode = await tryLaunchVsCode(valid);
    if (openedCode) {
      return {ok: true, editor: 'vscode'};
    }
    const err = await shell.openPath(valid);
    return {ok: err === '', editor: 'explorer'};
  });

  ipcMain.handle(
    'harnessless:set-window-theme',
    (ev, rawTheme: unknown): boolean => {
      if (
        !mainWindow ||
        !isTrustedSenderFrame(ev.senderFrame, allowedFileUrl, allowedDevOrigin)
      ) {
        return false;
      }
      const dark = rawTheme === 'dark';
      mainWindow.setBackgroundColor(dark ? '#0F0F10' : '#FAFAFA');
      if (
        useWinOverlay &&
        typeof mainWindow.setTitleBarOverlay === 'function'
      ) {
        mainWindow.setTitleBarOverlay({
          color: '#00000000',
          symbolColor: dark ? '#C2C0B6' : '#3D3D3A',
          height: 36,
        });
      }
      return true;
    },
  );

  const preloadPath = resolve(__dirname, 'preload.cjs');
  const savedBounds = loadWindowBounds(boundsPath);
  const appIcon = resolve(
    devUrl
      ? resolve(__dirname, '../../src/renderer/public')
      : dirname(htmlPath),
    process.platform === 'win32' ? 'harnessless.ico' : 'harnessless.png',
  );
  if (isMac) app.dock?.setIcon(appIcon);

  mainWindow = new BrowserWindow({
    icon: appIcon,
    width: savedBounds.width,
    height: savedBounds.height,
    x: savedBounds.x,
    y: savedBounds.y,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: !isSmoke || showOnSmoke,
    title: 'SDLC-Studio — harnessless Collaborative IDE',
    backgroundColor: '#FAFAFA',
    autoHideMenuBar: true,
    ...(useWinOverlay
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: '#00000000',
            symbolColor: '#3D3D3A',
            height: 36,
          },
        }
      : isMac
        ? {
            titleBarStyle: 'hidden',
            trafficLightPosition: {x: 14, y: 12},
          }
        : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: true,
      spellcheck: false,
    },
  });

  if (!isSmoke && savedBounds.isMaximized) {
    mainWindow.maximize();
  }

  let windowClosing = false;
  const rendererWatchdog = new RendererRecoveryWatchdog();
  activeRendererWatchdog = rendererWatchdog;
  let exhaustedPromptShown = false;

  const reloadMainRenderer = (): void => {
    if (windowClosing || !mainWindow || mainWindow.isDestroyed()) return;
    if (devUrl) {
      void mainWindow
        .loadURL(startupHash ? `${devUrl}#${startupHash}` : devUrl)
        .catch(() => undefined);
    } else {
      void mainWindow
        .loadFile(htmlPath, startupHash ? {hash: startupHash} : undefined)
        .catch(() => undefined);
    }
  };

  const handleRendererFailure = (
    kind: RendererFailureKind,
    detail: string,
  ): void => {
    if (isSmoke || windowClosing || !mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    const decision = rendererWatchdog.recordFailure(kind, detail);
    if (decision.action === 'ignored') return;
    process.stderr.write(
      `[harnessless:renderer-recovery] ${decision.action} (#${decision.attempt}): ${decision.reason}\n`,
    );
    if (decision.action === 'reload') {
      const timer = setTimeout(() => {
        rendererWatchdog.armLoadDeadline(() => {
          handleRendererFailure(
            'load-timeout',
            `Renderer did not finish loading within ${rendererWatchdog.loadTimeoutMs}ms.`,
          );
        });
        reloadMainRenderer();
      }, decision.delayMs);
      timer.unref?.();
      return;
    }
    if (!exhaustedPromptShown) {
      exhaustedPromptShown = true;
      void dialog
        .showMessageBox(mainWindow, {
          type: 'error',
          title: 'Renderer Stopped Responding',
          message: 'The application window failed repeatedly.',
          detail: decision.reason,
          buttons: ['Reload Window', 'Close'],
          defaultId: 0,
        })
        .then(res => {
          exhaustedPromptShown = false;
          if (res.response === 0) {
            reloadMainRenderer();
          }
        })
        .catch(() => {
          exhaustedPromptShown = false;
        });
    }
  };

  let checkingClose = false;
  let confirmedInterruption = false;
  mainWindow.on('close', event => {
    const win = mainWindow;
    if (!isSmoke && win && runtime && !windowClosing) {
      if (checkingClose) {
        event.preventDefault();
        return;
      }
      if (savingDecisions.size) {
        event.preventDefault();
        checkingClose = true;
        logShutdownBoundary('waiting-for-decision');
        void Promise.all([...savingDecisions]).then(
          () => {
            checkingClose = false;
            if (!win.isDestroyed()) win.close();
          },
          () => {
            checkingClose = false;
          },
        );
        return;
      }
      if (
        !confirmedInterruption &&
        runtime.master.sessionRunner.reviewingNode
      ) {
        event.preventDefault();
        checkingClose = true;
        const zh = app.getLocale().startsWith('zh');
        void dialog
          .showMessageBox(win, {
            type: 'warning',
            message: zh
              ? '独立验收仍在运行，确定要中断吗？'
              : 'Interrupt the independent review?',
            detail: zh
              ? '关闭会中断当前验收。已经使用的复核次数不会自动恢复。'
              : 'Closing interrupts this review. Its reservation will not be restored automatically.',
            buttons: zh
              ? ['继续验收', '中断并关闭']
              : ['Keep reviewing', 'Interrupt and close'],
            defaultId: 0,
            cancelId: 0,
          })
          .then(
            ({response}) => {
              checkingClose = false;
              if (response === 1 && !win.isDestroyed()) {
                confirmedInterruption = true;
                logShutdownBoundary('review-interruption-confirmed');
                win.close();
              }
            },
            () => {
              checkingClose = false;
            },
          );
        return;
      }
    }
    logShutdownBoundary('window-close');
    windowClosing = true;
    rendererWatchdog.markClosing();
    if (mainWindow && !isSmoke) {
      saveWindowBounds(boundsPath, mainWindow);
    }
  });

  mainWindow.webContents.on('did-finish-load', () => {
    rendererWatchdog.clearLoadDeadline();
  });

  mainWindow.webContents.on(
    'did-fail-load',
    (_ev, errorCode, errorDescription, _url, isMainFrame) => {
      // ERR_ABORTED (-3) occurs during intentional navigation cancellation.
      if (!isMainFrame || errorCode === -3) return;
      handleRendererFailure(
        'did-fail-load',
        `${errorDescription} (code ${errorCode})`,
      );
    },
  );

  mainWindow.webContents.on('render-process-gone', (_ev, details) => {
    if (details.reason === 'clean-exit') return;
    handleRendererFailure(
      'render-process-gone',
      `${details.reason} (exitCode=${details.exitCode})`,
    );
  });

  mainWindow.on('unresponsive', () => {
    handleRendererFailure('unresponsive', 'BrowserWindow became unresponsive');
  });

  mainWindow.on('responsive', () => {
    rendererWatchdog.clearLoadDeadline();
  });

  if (!isSmoke) {
    rendererWatchdog.armLoadDeadline(() => {
      handleRendererFailure(
        'load-timeout',
        `Initial load timed out after ${rendererWatchdog.loadTimeoutMs}ms.`,
      );
    });
  }

  // Quarantine external links to OS default browser; prevent webpage-like window navigation.
  mainWindow.webContents.setWindowOpenHandler(({url}) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return {action: 'deny'};
  });

  // Harden embedded <webview> tags used by the right-hand Workspace Browser pane.
  mainWindow.webContents.on(
    'will-attach-webview',
    (ev, webPreferences, params) => {
      delete webPreferences.preload;
      webPreferences.nodeIntegration = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      if (
        params.src &&
        params.src !== 'about:blank' &&
        !/^https?:\/\//i.test(params.src)
      ) {
        ev.preventDefault();
      }
    },
  );

  mainWindow.webContents.on('will-navigate', (ev, targetUrl) => {
    if (allowedDevOrigin) {
      try {
        if (new URL(targetUrl).origin === allowedDevOrigin) {
          return;
        }
      } catch {
        // Fall through to prevent navigation.
      }
    } else if (
      process.platform === 'win32'
        ? (targetUrl.split('#')[0] ?? targetUrl).toLowerCase() ===
          allowedFileUrl.toLowerCase()
        : (targetUrl.split('#')[0] ?? targetUrl) === allowedFileUrl
    ) {
      return;
    }
    ev.preventDefault();
    if (isAllowedExternalUrl(targetUrl)) {
      void shell.openExternal(targetUrl);
    }
  });

  if (!devUrl) {
    mainWindow.webContents.on('before-input-event', (ev, input) => {
      if (input.key === 'F5') ev.preventDefault();
    });
  }

  const requestedSession = process.argv
    .find(arg => /^--session=[a-z0-9_-]+$/i.test(arg))
    ?.slice('--session='.length);
  const startupHash = isSmoke
    ? (process.env['HARNESSLESS_SMOKE_HASH'] ?? '').trim().replace(/^#/, '')
    : requestedSession
      ? 'chat/' + requestedSession
      : process.argv.includes('--delivery')
        ? 'delivery'
        : '';
  const pageLoaded = devUrl
    ? mainWindow.loadURL(startupHash ? `${devUrl}#${startupHash}` : devUrl)
    : mainWindow.loadFile(
        htmlPath,
        startupHash ? {hash: startupHash} : undefined,
      );
  // Start the loopback runtime while Chromium creates its renderer. The preload
  // IPC receives the authenticated URL only after the listener is ready.
  runtimeStarted = (async () => {
    let refresh: (() => void) | undefined;
    runtime = new ForgeRuntime({
      onHumanQueueChanged: () => refresh?.(),
      dataDir,
      seedDemoOnEmpty: false,
      desktopApprovalTransport: true,
    });
    await runtime.start();
    if (mainWindow && !mainWindow.isDestroyed())
      refresh = bindApprovalBadge(mainWindow, runtime);
  })();
  await Promise.all([
    pageLoaded.catch(error => {
      // Closing the native window cancels its initial file navigation.
      if (!windowClosing) throw error;
    }),
    runtimeStarted,
  ]);
  if (windowClosing) return;

  // Defer background CLI catalog & environment probes until after first paint
  // so startup never competes with initial BrowserWindow rendering.
  if (!isSmoke) {
    setTimeout(() => {
      void discoverLocalClisAsync(true).catch(() => undefined);
    }, 600);
  }

  if (isSmoke) {
    const surfaces: Record<string, string> = {
      'smoke-home': 'textarea[aria-label="Message input"]:not(:disabled)',
      'smoke-settings': '[data-testid="v4-settings-modal"] [role="dialog"]',
      'smoke-dashboard':
        '[data-testid="engineering-dashboard-view"] [data-testid^="dashboard-tab-"]',
      'smoke-triage': '[data-testid="v4-view-triage"]',
      'smoke-doc': '[data-testid="workspace-file-browser"]',
      'smoke-thread': '[data-testid="v4-thread-tab"]',
      'smoke-verify': '[data-testid="v4-verify-tab"]',
      'smoke-board': '[data-testid="v4-excalidraw-board"]',
      'smoke-workspace': '[data-testid="v4-excalidraw-board"]',
    };
    const scenario = Object.hasOwn(surfaces, startupHash)
      ? startupHash
      : 'smoke-home';
    const smokeDelayMs = Math.max(
      500,
      Math.min(
        15_000,
        Number.parseInt(
          process.env['HARNESSLESS_SMOKE_DELAY_MS'] ?? '2000',
          10,
        ) || 2000,
      ),
    );
    setTimeout(() => {
      void (async () => {
        try {
          const lookup = `Boolean(document.getElementById("window-titlebar") && document.querySelector(${JSON.stringify(surfaces[scenario])})?.getClientRects().length)`;
          let ok = false;
          const until = Date.now() + 15000;
          do {
            if (!mainWindow || mainWindow.isDestroyed()) break;
            ok = Boolean(
              await mainWindow.webContents.executeJavaScript(lookup),
            );
            if (!ok) await new Promise(resolve => setTimeout(resolve, 150));
          } while (!ok && Date.now() < until);
          const loadedFonts = (await mainWindow?.webContents.executeJavaScript(
            'Array.from(new Set(Array.from(document.fonts).filter(f => f.status === "loaded").map(f => f.family))).join(",")',
          )) as string;
          process.stdout.write(`[harnessless:smoke] fonts=${loadedFonts}\n`);
          if (smokeScreenshotPath && mainWindow) {
            mkdirSync(dirname(smokeScreenshotPath), {recursive: true});
            const image = await mainWindow.webContents.capturePage();
            writeFileSync(smokeScreenshotPath, image.toPNG());
          }
          process.stdout.write(
            `HARNESSLESS_ELECTRON_SMOKE_OK:${ok}:${scenario}\n`,
          );
          if (!ok) {
            await stopRuntimeQuietly();
            app.exit(2);
            return;
          }
        } catch {
          process.stdout.write(
            `HARNESSLESS_ELECTRON_SMOKE_OK:false:${scenario}\n`,
          );
          await stopRuntimeQuietly();
          app.exit(2);
        } finally {
          app.quit();
        }
      })();
    }, smokeDelayMs);
  }
}

const overrideUserDataDir =
  cliArgValue('--harnessless-user-data-dir=') ??
  process.env['HARNESSLESS_USER_DATA_DIR']?.trim();
if (overrideUserDataDir) {
  app.setPath('userData', resolve(overrideUserDataDir));
}

if (!isSmoke && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  if (!isSmoke) {
    const onPowerBoundary = (event: 'suspend' | 'resume'): void => {
      recordWorkerPower(event);
      runtime?.eventLoopWatchdog.recordSuspend();
      activeRendererWatchdog?.recordSuspend();
    };
    powerMonitor.on('suspend', () => onPowerBoundary('suspend'));
    powerMonitor.on('resume', () => onPowerBoundary('resume'));
  }

  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return;
    contents.setWindowOpenHandler(({url}) => {
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      }
      return {action: 'deny'};
    });
  });

  void app.whenReady().then(() => {
    void bootstrapDesktop().catch(async err => {
      const msg =
        err instanceof Error ? (err.stack ?? err.message) : String(err);
      process.stderr.write(`Fatal bootstrap error: ${msg}\n`);
      await stopRuntimeQuietly();
      app.exit(1);
    });
  });
}

app.on('window-all-closed', () => {
  logShutdownBoundary('all-windows-closed');
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', event => {
  logShutdownBoundary('before-quit');
  activeRendererWatchdog?.markClosing();
  if (runtime) {
    event.preventDefault();
    const toStop = runtime;
    runtime = null;
    const shutdownDeadline = new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 4_000);
      timer.unref?.();
    });
    void Promise.race([
      Promise.resolve(runtimeStarted)
        .catch(() => undefined)
        .then(() => Promise.allSettled([...savingDecisions]))
        .then(() => toStop.stop()),
      shutdownDeadline,
    ]).finally(() => {
      app.exit(0);
    });
  }
});
