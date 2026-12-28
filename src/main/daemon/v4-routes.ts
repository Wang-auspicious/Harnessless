import {nativeUsage, resourceLimit} from '../providers/native-usage.ts';
import {projectDirectoryIdentity} from '../session/project-operation-permission.ts';
import {createHash, randomUUID} from 'node:crypto';
import {
  filterHighSignalArchivedRuns,
  type ArchivedProjectRun,
} from '../../shared/acceptance-digest.ts';
import {applyWorkspaceCommentRequest} from './workspace-comment-route.ts';
import {
  CLI_PERMISSION_MODES,
  isCliPermissionMode,
} from '../../shared/cli-permission-mode.ts';
import {parseComposerRun} from './composer-run-options.ts';
import {parseBotRoomSessionId} from '../../shared/bot-group.ts';
import {
  browserFilePreview,
  browserFileReference,
  searchWorkspaceFiles,
  streamWorkspaceAsset,
  workspaceEntries,
  workspaceFileScope,
  workspaceCaseSensitive,
} from './workspace-browser.ts';
import {
  handleBotGroupRoute,
  handleBotWorkspaceRoute,
} from './bot-workspace-routes.ts';
import {handleOrchestrationRoute} from './orchestration-routes.ts';
import {handleRuntimeMediaAndThreadRoutes} from './runtime-media-and-thread-routes.ts';
import {
  checkOpenSpecConsistency,
  listOpenSpecChanges,
  resolveOpenSpecRoot,
  scaffoldOpenSpecChange,
} from '../core/openspec-manager.ts';
import {runDeployedRuntimeVerification} from '../verification/e2e-runtime-verifier.ts';
import {loadWorkspaceExecutionLedger} from '../orchestration/execution-ledger-store.ts';
import {
  availableChanges,
  buildAcceptanceDigest,
  resolveWorkspaceVisualArtifactPath,
  runLiveAcceptanceProbe,
} from '../verification/change-digest-builder.ts';
import {
  classifyBlastRadius,
  runLayer1Grounding,
} from '../spec-workflow/blast-radius-triage.ts';
import {
  appendImmutableAdr,
  validateOpenSpecDocumentContent,
  writeSpecDocumentWithCas,
} from '../spec-workflow/openspec-write-guard.ts';
import {compactAndArchiveSpecChange} from '../spec-workflow/spec-compactor.ts';
import {
  buildUiMockPrototype,
  saveVisualPrototypeState,
  type MockApiScenarioId,
  type VisualPrototypeStatus,
} from '../spec-workflow/ui-mock-prototype.ts';
import {
  computeIncrementalInvalidation,
  runTierBProjectConsistency,
} from '../spec-workflow/self-healing-consistency.ts';
import type {DocAnchorReplacement} from '../spec-workflow/runtime-spec-amendment.ts';
import {sameWorkspacePath} from '../persistence/workspace-path.ts';
import {evaluateExternalPrTriage} from '../git/pr-issue-triage.ts';
import {
  captureExecutionCheckpoint,
  getExecutionCheckpoint,
  listExecutionCheckpoints,
  restoreSingleTaskFileScope,
  rewindExecutionCheckpoint,
  rewindPhaseBarrierCheckpoint,
} from '../git/checkpoint-rewind.ts';
import {SpecWorkspaceWatcher} from '../spec-workflow/spec-file-watcher.ts';
import type {LoopbackFaultMode} from '../verification/protocol-loopback-sinks.ts';
import {
  gradeObjectiveChangeRisk,
  type ObjectiveRiskGrade,
} from '../verification/write-isolation-and-risk.ts';
import {runBrownfieldOnboarding} from '../spec-workflow/brownfield-onboarder.ts';
import {calibrateBotPreference} from '../bots/preference-calibration.ts';
import {buildOwnershipLineage} from '../orchestration/ownership-lineage.ts';
import {
  evaluateProjectWip,
  evaluateVerificationEvidenceForCompletion,
} from '../orchestration/wip-governor.ts';
import type {
  SignalEntryMode,
  SignalSeverity,
  SignalSource,
  SignalStatus,
} from '../../shared/foundation-signals.ts';
import {
  createDocAnnotation,
  listDocAnnotations,
  resolveDocAnnotation,
  voteOnDocAnnotation,
} from '../spec-workflow/doc-review-annotations.ts';
import type {
  DocAnnotationRole,
  DocAnnotationSeverity,
  DocAnnotationStance,
} from '../../shared/doc-review-annotations.ts';
import {
  listDeliveryArchives,
  readDeliveryArchive,
} from './delivery-archives.ts';
/**
 * HTTP route handlers for `/api/v4/*` (SDLC-Studio v4 Master Agent Orchestration).
 */

import {execFile} from 'node:child_process';
import {
  createReadStream,
  existsSync,
  readFileSync,
  lstatSync,
  realpathSync,
} from 'node:fs';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {basename, resolve as resolvePath} from 'node:path';
import {promisify} from 'node:util';
import {discoverLocalClisAsync} from '../providers/local-cli-discovery.ts';
import {probeAgentModelsSync} from '../providers/agent-model-probe.ts';
import {
  detectNativeTranscriptCli,
  readNativeTranscriptIncremental,
} from '../providers/native-transcript-decoder.ts';
import {changeThreadMessageHistory} from '../bots/thread-message-history.ts';
import {join} from 'node:path';
import {
  executeNativeFork,
  executeNativeRewind,
} from '../session/native-history-ops.ts';
import {changeChannelHistory} from '../bots/channel-history.ts';
import type {MasterAgentEngine} from '../bots/master-agent.ts';
import {getChiefThread} from '../bots/chief-thread-tools.ts';
import {
  getUnifiedThread,
  getUnifiedThreadEvents,
  readThreadEventLog,
  listUnifiedThreads,
} from '../bots/thread-projection.ts';
import {handleWorkspaceSuiteRoute} from './workspace-suite-routes.ts';
import {
  normalizeSessionChannelId,
  projectSessionPlan,
  publishSessionPlanUpdate,
} from '../session/session-plan-projection.ts';

const specWatchersByMaster = new WeakMap<
  MasterAgentEngine,
  Map<string, {workspacePath: string; watcher: SpecWorkspaceWatcher}>
>();

function ensureSpecWorkspaceWatcher(
  master: MasterAgentEngine,
  sessionId: string,
  workspacePath: string,
): SpecWorkspaceWatcher {
  let map = specWatchersByMaster.get(master);
  if (!map) {
    map = new Map();
    specWatchersByMaster.set(master, map);
  }
  const existing = map.get(sessionId);
  if (existing && existing.workspacePath === workspacePath) {
    return existing.watcher;
  }
  if (existing) {
    existing.watcher.dispose();
    map.delete(sessionId);
  }
  const watcher = new SpecWorkspaceWatcher({
    workspacePath,
    debounceMs: 250,
    onChange: ev => {
      try {
        master.publish({
          type: 'spec_flow_updated',
          sessionId,
          changeId: ev.changeId,
          changedFiles: ev.changedFiles,
          timestamp: ev.timestamp,
          payload: {
            parsedTasks: ev.parsedTasks,
            diff: ev.diff,
          },
        });
        publishSessionPlanUpdate(master.getStore(), master.publish, sessionId, {
          journalStore: master.sessionRunner.journalStore,
          workspacePath,
        });
      } catch {
        // Ignore shutdown-time watcher events.
      }
    },
  });
  map.set(sessionId, {workspacePath, watcher});
  return watcher;
}

export function disposeSpecWatchersForMaster(master: MasterAgentEngine): void {
  const map = specWatchersByMaster.get(master);
  if (!map) return;
  for (const entry of map.values()) {
    entry.watcher.dispose();
  }
  map.clear();
  specWatchersByMaster.delete(master);
}

function resetDownstreamOrchTasksAfterCheckpoint(
  master: MasterAgentEngine,
  sessionId: string,
  checkpointCreatedAt?: string,
  anchorTaskId?: string,
): readonly string[] {
  try {
    const db = master.getStore().db;
    const runs = master.orchestration.listRuns(sessionId);
    if (runs.length === 0) return [];
    const resetIds: string[] = [];
    for (const run of runs) {
      const tasks = master.orchestration.listTasks(run.id);
      let seenAnchor = !anchorTaskId;
      for (const task of tasks) {
        if (
          anchorTaskId &&
          (task.id === anchorTaskId || task.title.includes(anchorTaskId))
        ) {
          seenAnchor = true;
          continue;
        }
        const taskTimestamp = task.completedAt ?? task.createdAt;
        const afterTimestamp =
          checkpointCreatedAt && taskTimestamp >= checkpointCreatedAt;
        if ((seenAnchor || afterTimestamp) && task.status !== 'pending') {
          db.prepare(
            "UPDATE orch_tasks SET status = 'pending', result_json = NULL, completed_at = NULL WHERE id = ?",
          ).run(task.id);
          resetIds.push(task.id);
        }
      }
    }
    return resetIds;
  } catch {
    return [];
  }
}
import {ForgeError} from '../../shared/errors.ts';
import {
  isQuickChatPage,
  type QuickChatAnswer,
} from '../../shared/quick-chat.ts';
import type {
  ApprovalStatus,
  CommandActor,
  CommandActorKind,
  CommandBatchItem,
  CommandDomain,
} from '../../shared/command-types.ts';
import type {
  AgentBindingKind,
  AgentRoleKey,
  ArtifactPinStatus,
  ArtifactSurfaceType,
  CollabFeedItem,
  ConsensusAuthorKind,
  ConsensusEntryType,
  KernelId,
  MasterExecutionMode,
  MasterSessionMode,
  PostAttachment,
  ProviderPresetKind,
  RoutingStrategy,
  SpecIRContract,
  TaskMutation,
  TaskNodeRole,
} from '../../shared/v4-types.ts';
import {asRecord, optString, reqString} from '../../shared/validation.ts';

export interface V4RouteHelpers {
  readonly desktopApprovalTransport?: boolean;
  readonly readJsonBody: (req: IncomingMessage) => Promise<unknown>;
  readonly sendJson: (
    res: ServerResponse,
    statusCode: number,
    payload: unknown,
  ) => void;
}

const VALID_MODES: readonly MasterSessionMode[] = ['solo', 'team'];
const VALID_EXEC_MODES: readonly MasterExecutionMode[] = [
  'auto',
  'live',
  'local',
];
const VALID_LANGS = ['en', 'zh-CN'] as const;

function resolveRequestLanguage(
  req: IncomingMessage,
  body?: Record<string, unknown>,
): 'en' | 'zh-CN' | undefined {
  const fromBody = body ? optEnum(body, 'language', VALID_LANGS) : undefined;
  if (fromBody) return fromBody;
  const rawHeader = req.headers['x-forge-language'];
  if (rawHeader === 'en' || rawHeader === 'zh-CN') return rawHeader;
  return undefined;
}
const VALID_KERNELS: readonly KernelId[] = [
  'master',
  'claude-code',
  'codex',
  'gemini-cli',
  'opencode',
  'pi',
  'native-api',
];
const VALID_SURFACES: readonly ArtifactSurfaceType[] = [
  'board',
  'spec_ir',
  'code_diff',
  'html_verify',
];
const VALID_PIN_STATUSES: readonly ArtifactPinStatus[] = [
  'waiting_on_agent',
  'waiting_on_human',
  'resolved',
];

function optEnum<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
): T | undefined {
  const val = record[key];
  if (val === undefined || val === null || val === '') {
    return undefined;
  }
  if (typeof val !== 'string' || !allowed.includes(val as T)) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Invalid value for "${key}": expected one of ${allowed.join(', ')}`,
      400,
    );
  }
  return val as T;
}

const execFileAsync = promisify(execFile);

async function runGitQuery(
  cwd: string,
  args: readonly string[],
): Promise<string | null> {
  if (!existsSync(cwd)) {
    return null;
  }
  try {
    const res = await execFileAsync('git', [...args], {
      cwd,
      timeout: 3000,
      windowsHide: true,
    });
    return res.stdout.trim();
  } catch {
    return null;
  }
}

export async function handleV4Route(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  master: MasterAgentEngine | undefined,
  helpers: V4RouteHelpers,
): Promise<boolean> {
  const path = url.pathname;
  if (req.method === 'GET' && path === '/api/v4/composer/skills') {
    const {composerSkills} = await import('./composer-skills.ts');
    helpers.sendJson(res, 200, {skills: await composerSkills()});
    return true;
  }
  if (!path.startsWith('/api/v4') && !path.startsWith('/api/sessions/')) {
    return false;
  }
  if (!master) {
    helpers.sendJson(res, 503, {
      code: 'V4_UNAVAILABLE',
      error: 'MasterAgentEngine is not configured on this runtime.',
      message: 'MasterAgentEngine is not configured on this runtime.',
    });
    return true;
  }

  // Software-Engineering Workspace Suite Routes (Dashboard, Meetings, Whiteboards, Notes, Tasks, Workflows, Inbox, Messages, Memories, Apps, Themes)
  if (path === '/api/v4/bots' || path.startsWith('/api/v4/bots/'))
    return handleBotWorkspaceRoute(req, res, url, master, helpers);
  if (path === '/api/v4/bot-groups' || path.startsWith('/api/v4/bot-groups/'))
    return handleBotGroupRoute(req, res, url, master, helpers);
  if (
    path === '/api/v4/orchestration' ||
    path.startsWith('/api/v4/orchestration/')
  )
    return handleOrchestrationRoute(req, res, url, master, helpers);
  if (await handleRuntimeMediaAndThreadRoutes(req, res, url, master, helpers)) {
    return true;
  }
  if (
    await master.withWorkspaceSuite(
      url.searchParams.get('suiteSessionId'),
      (store, engine) =>
        handleWorkspaceSuiteRoute(req, res, url, store, engine, {
          readJsonBody: helpers.readJsonBody,
          sendJson: helpers.sendJson,
        }),
    )
  ) {
    return true;
  }

  // Official Local CLI Auto-Discovery (zero reverse-proxy, zero manual key config)
  if (req.method === 'GET' && path === '/api/v4/cli/detected') {
    const refresh = url.searchParams.get('refresh') === '1';
    helpers.sendJson(res, 200, await discoverLocalClisAsync(refresh));
    return true;
  }

  if (req.method === 'GET' && path === '/api/v4/models/probe') {
    const cli = url.searchParams.get('cli')?.trim();
    const forceRefresh = url.searchParams.get('refresh') === '1';
    if (cli) {
      helpers.sendJson(res, 200, probeAgentModelsSync(cli, {forceRefresh}));
      return true;
    }
    helpers.sendJson(res, 200, {
      pi: probeAgentModelsSync('pi', {forceRefresh}),
      codex: probeAgentModelsSync('codex', {forceRefresh}),
    });
    return true;
  }

  const exportMatch = /^\/api\/v4\/threads\/([^/]+)\/archive\.jsonl$/.exec(
    path,
  );
  if (req.method === 'GET' && exportMatch) {
    const id = decodeURIComponent(exportMatch[1]!);
    const store = master.getStore();
    const row = store.db
      .prepare(
        'SELECT transcript_path,archived_transcript_path FROM v4_visible_chief_threads WHERE id=?',
      )
      .get(id);
    const native = [row?.archived_transcript_path, row?.transcript_path].find(
      (p): p is string =>
        typeof p === 'string' && p.endsWith('.jsonl') && existsSync(p),
    );
    const log = native ? null : readThreadEventLog(store, master, id);
    if (!native && !log)
      throw new ForgeError('NOT_FOUND', 'Thread not found', 404);
    const name =
      encodeURIComponent(id) + (native ? '.native.jsonl' : '.events.jsonl');
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename*=UTF-8''${name}`,
    });
    await pipeline(
      native
        ? createReadStream(native)
        : Readable.from(
            (function* () {
              for (const e of log!.events) yield JSON.stringify(e) + '\n';
            })(),
          ),
      res,
    );
    return true;
  }
  const transcriptMatch = /^\/api\/v4\/threads\/([^/]+)\/transcript$/.exec(
    path,
  );
  if (req.method === 'GET' && transcriptMatch) {
    const threadId = decodeURIComponent(transcriptMatch[1]!);
    const fromOffset = Math.max(
      0,
      Number(url.searchParams.get('offset') ?? '0') || 0,
    );
    const row = master
      .getStore()
      .db.prepare(
        'SELECT id, model_label, provider_session_id, transcript_path, synced_turn_cursor, context_window_tokens FROM v4_visible_chief_threads WHERE id = ?',
      )
      .get(threadId) as
      | {
          id: string;
          model_label: string;
          provider_session_id?: string | null;
          transcript_path?: string | null;
          synced_turn_cursor?: number | null;
          context_window_tokens?: number | null;
        }
      | undefined;
    if (!row) {
      throw new ForgeError('NOT_FOUND', `Thread ${threadId} not found`, 404);
    }
    const cliId = detectNativeTranscriptCli(
      row.model_label,
      row.transcript_path ?? '',
    );
    const decoded = row.transcript_path
      ? readNativeTranscriptIncremental(row.transcript_path, cliId, fromOffset)
      : {messages: [], nextByteOffset: fromOffset, totalBytes: 0};
    helpers.sendJson(res, 200, {
      threadId: row.id,
      modelLabel: row.model_label,
      providerSessionId: row.provider_session_id ?? null,
      transcriptPath: row.transcript_path ?? null,
      syncedTurnCursor: row.synced_turn_cursor ?? 0,
      contextWindowTokens: row.context_window_tokens ?? null,
      ...decoded,
    });
    return true;
  }

  const method = req.method ?? 'GET';
  if (method === 'GET' && path === '/api/v4/delivery-archives') {
    helpers.sendJson(res, 200, {
      archives: [
        ...(await listDeliveryArchives(master.deliveryArchiveRoot)),
        ...master.listLiveDeliveries(),
      ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    });
    return true;
  }
  const archiveMatch = /^\/api\/v4\/delivery-archives\/([a-z0-9-]+)$/.exec(
    path,
  );
  if (method === 'GET' && archiveMatch) {
    helpers.sendJson(res, 200, {
      record: archiveMatch[1]!.startsWith('live-')
        ? await master.readLiveDelivery(archiveMatch[1]!.slice(5))
        : await readDeliveryArchive(
            master.deliveryArchiveRoot,
            archiveMatch[1]!,
          ),
    });
    return true;
  }

  const resolveOpenSpecWorkspaceRoot = (): string => {
    const archiveParent = resolvePath(master.deliveryArchiveRoot, '..');
    if (existsSync(resolveOpenSpecRoot(archiveParent))) return archiveParent;
    return process.cwd();
  };

  if (method === 'GET' && path === '/api/v4/openspec/changes') {
    helpers.sendJson(res, 200, {
      changes: listOpenSpecChanges(resolveOpenSpecWorkspaceRoot()),
    });
    return true;
  }

  if (method === 'POST' && path === '/api/v4/openspec/changes') {
    const body = asRecord(await helpers.readJsonBody(req));
    const root = resolveOpenSpecWorkspaceRoot();
    const created = scaffoldOpenSpecChange({
      workspaceRoot: root,
      changeId: reqString(body, 'changeId', 120),
      title: reqString(body, 'title', 240),
      problemStatement: reqString(body, 'problemStatement', 4000),
      env: reqString(body, 'env', 240),
      scopeMode:
        body['scopeMode'] === 'greenfield' ? 'greenfield' : 'incremental',
      deployCommand:
        typeof body['deployCommand'] === 'string'
          ? body['deployCommand']
          : undefined,
      probeCommands: Array.isArray(body['probeCommands'])
        ? body['probeCommands'].filter(
            (v): v is string => typeof v === 'string' && v.trim().length > 0,
          )
        : undefined,
    });
    helpers.sendJson(res, 201, created);
    return true;
  }

  const openSpecCheckMatch =
    /^\/api\/v4\/openspec\/changes\/([a-z0-9-_]+)\/check$/.exec(path);
  if (method === 'GET' && openSpecCheckMatch) {
    const changeDir = resolvePath(
      resolveOpenSpecRoot(resolveOpenSpecWorkspaceRoot()),
      openSpecCheckMatch[1]!,
    );
    helpers.sendJson(res, 200, {report: checkOpenSpecConsistency(changeDir)});
    return true;
  }

  const openSpecVerifyMatch =
    /^\/api\/v4\/openspec\/changes\/([a-z0-9-_]+)\/verify-runtime$/.exec(path);
  if (method === 'POST' && openSpecVerifyMatch) {
    const root = resolveOpenSpecWorkspaceRoot();
    const changeDir = resolvePath(
      resolveOpenSpecRoot(root),
      openSpecVerifyMatch[1]!,
    );
    const report = await runDeployedRuntimeVerification({
      changeDir,
      workDir: root,
    });
    helpers.sendJson(res, 200, {report});
    return true;
  }

  if (method === 'GET' && path === '/api/v4/bootstrap') {
    const payload = await master.getBootstrap();
    helpers.sendJson(res, 200, payload);
    return true;
  }

  if (path === '/api/v4/settings/cli-runtime') {
    if (method === 'GET') {
      helpers.sendJson(res, 200, {
        inheritExternalMcp: master.getInheritExternalMcp(),
      });
      return true;
    }
    if (method === 'PUT' || method === 'PATCH') {
      const body = asRecord(await helpers.readJsonBody(req));
      if (typeof body.inheritExternalMcp !== 'boolean') {
        throw new ForgeError(
          'VALIDATION_ERROR',
          'inheritExternalMcp must be a boolean',
          400,
        );
      }
      const inheritExternalMcp = await master.setInheritExternalMcp(
        body.inheritExternalMcp,
      );
      helpers.sendJson(res, 200, {inheritExternalMcp});
      return true;
    }
  }

  if (method === 'GET' && path === '/api/v4/catchup') {
    helpers.sendJson(res, 200, {items: master.getCatchup()});
    return true;
  }

  if (method === 'POST' && path === '/api/v4/bot/inbox') {
    const body = asRecord(await helpers.readJsonBody(req));
    helpers.sendJson(
      res,
      200,
      master.openBotInbox(resolveRequestLanguage(req, body)),
    );
    return true;
  }

  if (method === 'POST' && path === '/api/v4/bot/quick-chat') {
    const body = asRecord(await helpers.readJsonBody(req));
    const page = body['page'];
    const content = reqString(body, 'content', 8000).trim();
    if (!isQuickChatPage(page) || !content) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'A page and question are required.',
        400,
      );
    }
    const language = resolveRequestLanguage(req, body);
    const recordId = optString(body, 'recordId', '', 120) || undefined;
    const contextId = optString(body, 'sourceSessionId', '', 120);
    const context = contextId
      ? master.getStore().v4.getSessionOrThrow(contextId)
      : null;
    const session =
      context?.sessionKind === 'demo'
        ? context
        : master.openBotInbox(language).session;
    const result = await master.withWorkspaceSuite(
      contextId || null,
      async sourceStore =>
        master.collab.postToChannel(session.id, {
          content,
          quickChatScope: {page, recordId},
          quickChatStore: sourceStore,
          requestId:
            body['requestId'] === undefined
              ? undefined
              : reqString(body, 'requestId', 80),
          language,
        }),
    );
    const source = result.post.attachments.find(
      attachment => attachment.kind === 'quick_chat_source',
    );
    const reply =
      source && result.spawnedCount > 0
        ? master.collab
            .listPosts(session.id, result.post.channelId)
            .find(
              item =>
                item.authorKind === 'agent' &&
                item.attachments.some(
                  attachment => attachment.id === source.id,
                ),
            )
        : undefined;
    if (!reply || !source) {
      if (result.deliveryState === 'unconfirmed') {
        const message =
          language === 'en'
            ? 'The question was accepted, but delivery could not be confirmed. Open the workspace bot to check the original message.'
            : '问题已受理，但无法确认回复是否完成。请打开工程 Bot 查看原消息。';
        helpers.sendJson(res, 503, {error: message});
        return true;
      }
      const message =
        language === 'en'
          ? 'No model reply was received. You can edit the question and retry.'
          : '未收到模型回复。可编辑问题并重试。';
      helpers.sendJson(res, 502, {
        error: message,
        message,
        code: 'QUICK_CHAT_NO_REPLY',
      });
      return true;
    }
    helpers.sendJson(res, 201, {
      content: reply.content,
      modelLabel: reply.modelLabel ?? '',
      title: source.title,
      href: source.url ?? '',
    } satisfies QuickChatAnswer);
    return true;
  }

  if (method === 'POST' && path === '/api/v4/new-project') {
    const body = asRecord(await helpers.readJsonBody(req));
    const detail = await master.startNewProject({
      requestId: reqString(body, 'requestId', 36),
      title: reqString(body, 'title', 200),
      mode: optEnum(body, 'mode', VALID_MODES) ?? 'solo',
      language: resolveRequestLanguage(req, body) ?? 'zh-CN',
    });
    helpers.sendJson(res, 201, detail);
    return true;
  }

  if (method === 'POST' && path === '/api/v4/onboard-folder') {
    const body = asRecord(await helpers.readJsonBody(req));
    const folderPath = reqString(body, 'folderPath', 1024);
    const title = optString(body, 'title', '', 200) || undefined;
    const mode = optEnum(body, 'mode', VALID_MODES);
    const executionMode = optEnum(body, 'executionMode', VALID_EXEC_MODES);
    const language = resolveRequestLanguage(req, body);
    const detail = await master.onboardFolder({
      folderPath,
      title,
      mode,
      executionMode,
      language,
    });
    helpers.sendJson(res, 201, detail);
    return true;
  }

  if (method === 'GET' && path === '/api/v4/sessions') {
    helpers.sendJson(res, 200, {sessions: master.listSessions()});
    return true;
  }

  if (method === 'GET' && path === '/api/v4/workspace/git-info') {
    const rawPath = url.searchParams.get('path') ?? '.';
    const targetPath = resolvePath(rawPath);
    const headBranch = await runGitQuery(targetPath, [
      'rev-parse',
      '--abbrev-ref',
      'HEAD',
    ]);
    const branchListRaw = headBranch
      ? await runGitQuery(targetPath, ['branch', '--format=%(refname:short)'])
      : null;
    const branches = branchListRaw
      ? branchListRaw
          .split(/\r?\n/)
          .map(b => b.trim())
          .filter(Boolean)
      : [];
    const seen = new Set<string>();
    const recentFolders: string[] = [];
    for (const s of master.listSessions()) {
      const wp = s.workspacePath?.trim();
      if (wp && wp !== '.' && !seen.has(wp)) {
        seen.add(wp);
        recentFolders.push(wp);
        if (recentFolders.length >= 8) break;
      }
    }
    helpers.sendJson(res, 200, {
      workspacePath: targetPath,
      isGitRepo: Boolean(headBranch),
      currentBranch: headBranch ?? 'main',
      branches: branches.length > 0 ? branches : ['main'],
      recentFolders,
    });
    return true;
  }

  if (method === 'POST' && path === '/api/v4/workspace/checkout-branch') {
    const body = asRecord(await helpers.readJsonBody(req));
    const folderPath = resolvePath(reqString(body, 'folderPath', 1024));
    const branch = reqString(body, 'branch', 120).trim();
    if (
      branch.startsWith('-') ||
      !/^[A-Za-z0-9._/-]{1,120}$/.test(branch) ||
      !existsSync(folderPath)
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Invalid branch or folder path',
        400,
      );
    }
    try {
      await execFileAsync('git', ['checkout', branch], {
        cwd: folderPath,
        timeout: 4000,
        windowsHide: true,
      });
    } catch (err) {
      throw new ForgeError(
        'CONFLICT',
        err instanceof Error ? err.message : 'Git checkout failed',
        409,
      );
    }
    helpers.sendJson(res, 200, {ok: true, currentBranch: branch});
    return true;
  }

  if (method === 'POST' && path === '/api/v4/posts/unfurl') {
    const body = asRecord(await helpers.readJsonBody(req));
    const rawUrl = reqString(body, 'url', 2048).trim();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new ForgeError('VALIDATION_ERROR', 'Invalid URL', 400);
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Only http/https URLs are supported',
        400,
      );
    }
    const domain = parsedUrl.hostname.replace(/^www\./i, '');
    let title = `${domain}${parsedUrl.pathname === '/' ? '' : parsedUrl.pathname}`;
    let subtitle = rawUrl;
    try {
      const resp = await fetch(parsedUrl.toString(), {
        signal: AbortSignal.timeout(2200),
        headers: {'User-Agent': 'SDLC-Studio/5.0'},
      });
      if (
        resp.ok &&
        (resp.headers.get('content-type') ?? '').includes('text/html')
      ) {
        const html = (await resp.text()).slice(0, 64_000);
        const titleMatch = /<title[^>]*>([^<]{1,180})<\/title>/i.exec(html);
        const descMatch =
          /<meta[^>]+name=["']description["'][^>]+content=["']([^"']{1,240})["']/i.exec(
            html,
          ) ??
          /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']{1,240})["']/i.exec(
            html,
          );
        if (titleMatch?.[1]) {
          title = titleMatch[1].trim();
        }
        if (descMatch?.[1]) {
          subtitle = descMatch[1].trim();
        }
      }
    } catch {
      // Graceful offline fallback using parsed URL host & path
    }
    helpers.sendJson(res, 200, {
      url: parsedUrl.toString(),
      domain,
      title,
      subtitle,
    });
    return true;
  }

  // Kernels & routing
  if (method === 'GET' && path === '/api/v4/kernels') {
    const kernels = await master.probeKernels();
    helpers.sendJson(res, 200, {
      kernels,
      roleRouting: master.getRoleRouting(),
    });
    return true;
  }

  if (method === 'POST' && path === '/api/v4/kernels/probe') {
    const kernels = await master.probeKernels();
    helpers.sendJson(res, 200, {
      kernels,
      roleRouting: master.getRoleRouting(),
    });
    return true;
  }

  if (method === 'PUT' && path === '/api/v4/kernels/routing') {
    const body = asRecord(await helpers.readJsonBody(req));
    const routingRaw = asRecord(body['roleRouting'] ?? body);
    const patch: Partial<Record<TaskNodeRole, KernelId>> = {};
    const roles: readonly TaskNodeRole[] = [
      'architect',
      'coder',
      'tester',
      'reviewer',
      'steward',
    ];
    for (const role of roles) {
      const k = optEnum(routingRaw, role, VALID_KERNELS);
      if (k) {
        patch[role] = k;
      }
    }
    const roleRouting = master.updateRoleRouting(patch);
    helpers.sendJson(res, 200, {roleRouting});
    return true;
  }

  // Collab bus feed
  if (method === 'GET' && path === '/api/v4/collab') {
    const sessionId = url.searchParams.get('sessionId') ?? undefined;
    const reader = url.searchParams.get('reader') ?? undefined;
    const limitParam = url.searchParams.get('limit');
    const limit = limitParam
      ? Math.max(1, Math.min(500, Number.parseInt(limitParam, 10) || 100))
      : 100;
    helpers.sendJson(res, 200, {
      items: master.listCollab(sessionId, reader, limit),
    });
    return true;
  }

  if (method === 'POST' && path === '/api/v4/collab') {
    const body = asRecord(await helpers.readJsonBody(req));
    const sessionId = reqString(body, 'sessionId', 120);
    const fromKernel = optEnum(body, 'fromKernel', VALID_KERNELS) ?? 'master';
    const rawTo = body['toKernel'];
    const toKernel: KernelId | 'all' =
      rawTo === 'all'
        ? 'all'
        : (optEnum(body, 'toKernel', VALID_KERNELS) ?? 'all');
    const kind = (optString(body, 'kind', 'handoff', 40) ||
      'handoff') as CollabFeedItem['kind'];
    const content = reqString(body, 'content', 4000);
    const taskId = optString(body, 'taskId', '', 120) || null;
    const audienceScope = optString(body, 'audienceScope', 'world', 120);
    const item = master.postCollab({
      sessionId,
      fromKernel,
      toKernel,
      kind,
      taskId,
      audienceScope,
      content,
    });
    helpers.sendJson(res, 201, {item});
    return true;
  }

  // Hosted Apps
  if (method === 'GET' && path === '/api/v4/apps') {
    helpers.sendJson(res, 200, {apps: master.listHostedApps()});
    return true;
  }

  const appCtrlMatch = /^\/api\/v4\/apps\/([^/]+)\/control$/.exec(path);
  if (method === 'POST' && appCtrlMatch) {
    const body = asRecord(await helpers.readJsonBody(req));
    const action = optEnum(body, 'action', [
      'start',
      'stop',
      'restart',
      'fork_v2',
    ] as const);
    if (!action) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'action must be one of start, stop, restart, fork_v2',
        400,
      );
    }
    const result = await master.controlHostedApp(
      decodeURIComponent(appCtrlMatch[1]!),
      action,
    );
    helpers.sendJson(res, 200, result);
    return true;
  }

  const projectConversationMatch =
    /^\/api\/v4\/projects\/([^/]+)\/conversations$/.exec(path);
  if (method === 'POST' && projectConversationMatch) {
    const body = asRecord(await helpers.readJsonBody(req));
    helpers.sendJson(
      res,
      201,
      master.createProjectConversation(
        decodeURIComponent(projectConversationMatch[1]!),
        resolveRequestLanguage(req, body) ?? 'zh-CN',
      ),
    );
    return true;
  }
  const projectMatch = /^\/api\/v4\/projects\/([^/]+)$/.exec(path);
  if (projectMatch && (method === 'PATCH' || method === 'DELETE')) {
    const title =
      method === 'PATCH'
        ? reqString(asRecord(await helpers.readJsonBody(req)), 'title', 200)
        : undefined;
    const removedSessionIds = master.manageProject(
      decodeURIComponent(projectMatch[1]!),
      title,
    );
    helpers.sendJson(res, 200, {ok: true, removedSessionIds});
    return true;
  }

  // Session-scoped routes
  const sessionRootMatch = /^\/api\/v4\/sessions\/([^/]+)$/.exec(path);
  if (sessionRootMatch) {
    const sessionId = decodeURIComponent(sessionRootMatch[1]!);
    if (method === 'DELETE') {
      master.removeConversation(sessionId);
      helpers.sendJson(res, 200, {ok: true});
      return true;
    }
    if (
      (method === 'GET' || method === 'PATCH') &&
      master.isConversationRemoved(sessionId)
    ) {
      throw new ForgeError('NOT_FOUND', 'Conversation was removed.', 404);
    }
    if (method === 'GET') {
      helpers.sendJson(res, 200, master.getSessionDetail(sessionId));
      return true;
    }
    if (method === 'PATCH') {
      const body = asRecord(await helpers.readJsonBody(req));
      const permissionMode = optEnum(
        body,
        'permissionMode',
        CLI_PERMISSION_MODES,
      );
      let session = master.updateSessionMeta(sessionId, {
        mode: optEnum(body, 'mode', VALID_MODES),
        executionMode: optEnum(body, 'executionMode', VALID_EXEC_MODES),
        title: optString(body, 'title', '', 200) || undefined,
      });
      if (permissionMode !== undefined) {
        session = await master.updateSessionPermissionMode(
          sessionId,
          permissionMode,
        );
      }
      helpers.sendJson(res, 200, {session});
      return true;
    }
  }

  const sessionPermissionMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/permission-mode$/.exec(path);
  if (
    sessionPermissionMatch &&
    (method === 'PUT' || method === 'PATCH' || method === 'POST')
  ) {
    const sessionId = decodeURIComponent(sessionPermissionMatch[1]!);
    if (master.isConversationRemoved(sessionId)) {
      throw new ForgeError('NOT_FOUND', 'Conversation was removed.', 404);
    }
    const body = asRecord(await helpers.readJsonBody(req));
    if (!isCliPermissionMode(body.permissionMode)) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Invalid permissionMode value',
        400,
      );
    }
    const session = await master.updateSessionPermissionMode(
      sessionId,
      body.permissionMode,
    );
    helpers.sendJson(res, 200, {session});
    return true;
  }

  const convertTeamMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/convert-to-team$/.exec(path);
  if (method === 'POST' && convertTeamMatch) {
    const sessionId = decodeURIComponent(convertTeamMatch[1]!);
    const raw = await helpers.readJsonBody(req);
    const body =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const disclosureScope = optString(body, 'disclosureScope', 'team', 120);
    const session = master.convertToTeam(sessionId, disclosureScope);
    helpers.sendJson(res, 200, {session});
    return true;
  }

  const consensusMatch = /^\/api\/v4\/sessions\/([^/]+)\/consensus$/.exec(path);
  if (method === 'POST' && consensusMatch) {
    const sessionId = decodeURIComponent(consensusMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const result = master.appendConsensus(sessionId, {
      authorPrincipalId:
        optString(body, 'authorPrincipalId', '', 120) || undefined,
      authorKind: optEnum(body, 'authorKind', [
        'human',
        'master_agent',
        'team_agent',
        'critic_agent',
      ] as const) as ConsensusAuthorKind | undefined,
      entryType: (optEnum(body, 'entryType', [
        'intent',
        'found',
        'asked',
        'advised',
        'kano',
        'ahp',
        'ruling',
        'dissent',
        'commit',
      ] as const) ?? 'ruling') as ConsensusEntryType,
      specAnchorId: optString(body, 'specAnchorId', '', 120) || null,
      payload: body['payload'] ?? {},
      commit: Boolean(body['commit']),
    });
    helpers.sendJson(res, 201, result);
    return true;
  }

  const specMatch = /^\/api\/v4\/sessions\/([^/]+)\/spec$/.exec(path);
  if (method === 'PUT' && specMatch) {
    const sessionId = decodeURIComponent(specMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const specIR = (body['specIR'] ?? body) as SpecIRContract;
    const expectedRevision =
      typeof body['expectedRevision'] === 'number'
        ? body['expectedRevision']
        : undefined;
    const updated = master.updateSpecIR(sessionId, specIR, expectedRevision);
    helpers.sendJson(res, 200, updated);
    return true;
  }

  const pinsCreateMatch = /^\/api\/v4\/sessions\/([^/]+)\/pins$/.exec(path);
  if (method === 'POST' && pinsCreateMatch) {
    const sessionId = decodeURIComponent(pinsCreateMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const surfaceType = optEnum(body, 'surfaceType', VALID_SURFACES) ?? 'board';
    const anchorRaw = body['anchorJson'];
    const anchorJson =
      typeof anchorRaw === 'string'
        ? anchorRaw
        : JSON.stringify(anchorRaw ?? {});
    const specNodeId = optString(body, 'specNodeId', '', 120) || null;
    const promptText = reqString(body, 'promptText', 4000);
    const created = master.createPin(sessionId, {
      surfaceType,
      anchorJson,
      specNodeId,
      promptText,
    });
    helpers.sendJson(res, 201, created);
    return true;
  }

  const pinPatchMatch = /^\/api\/v4\/sessions\/([^/]+)\/pins\/([^/]+)$/.exec(
    path,
  );
  if (method === 'PATCH' && pinPatchMatch) {
    const sessionId = decodeURIComponent(pinPatchMatch[1]!);
    const pinId = decodeURIComponent(pinPatchMatch[2]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const status = optEnum(body, 'status', VALID_PIN_STATUSES);
    const replyText =
      typeof body['replyText'] === 'string' ? body['replyText'] : undefined;
    const askAgent = Boolean(body['askAgent']);
    const result = master.updatePin(sessionId, pinId, {
      status,
      replyText,
      askAgent,
    });
    helpers.sendJson(res, 200, result);
    return true;
  }

  const decomposeMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/tasks\/decompose$/.exec(path);
  if (method === 'POST' && decomposeMatch) {
    const sessionId = decodeURIComponent(decomposeMatch[1]!);
    const raw = await helpers.readJsonBody(req);
    const body =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const result = await master.decomposeSessionTasks(sessionId, {
      force: Boolean(body['force']),
    });
    helpers.sendJson(res, 200, result);
    return true;
  }

  const mutateMatch = /^\/api\/v4\/sessions\/([^/]+)\/tasks\/mutate$/.exec(
    path,
  );
  if (method === 'PATCH' && mutateMatch) {
    const sessionId = decodeURIComponent(mutateMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const plan = master.mutateSessionTasks(
      sessionId,
      body as unknown as TaskMutation,
    );
    helpers.sendJson(res, 200, {plan});
    return true;
  }

  const chatFilesMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/conversation-files(\/comments)?$/.exec(
      path,
    );
  const isWorkspaceComment = Boolean(chatFilesMatch?.[2]);
  if (
    chatFilesMatch &&
    (method === 'POST' ||
      method === 'GET' ||
      (isWorkspaceComment && method === 'DELETE'))
  ) {
    const sessionId = decodeURIComponent(chatFilesMatch[1]!);
    const session = master.getStore().v4.getSession(sessionId);
    if (!session) throw new ForgeError('NOT_FOUND', '找不到会话。', 404);
    const threadId = url.searchParams.get('thread');
    const thread = threadId
      ? getUnifiedThread(master.getStore(), master, threadId)
      : undefined;
    if (
      threadId &&
      (!thread ||
        (thread.sessionId !== sessionId &&
          thread.sourceSessionId !== sessionId))
    )
      throw new ForgeError('NOT_FOUND', '找不到此会话的线程。', 404);
    const sessionWorkspace =
      session.workspacePath && session.workspacePath !== '.'
        ? session.workspacePath
        : (session.repoId &&
            master.getStore().getRepository(session.repoId)?.localPath) ||
          '';
    const scope = await workspaceFileScope(
      master.getStore(),
      sessionWorkspace,
      thread ?? undefined,
    );
    if (isWorkspaceComment) {
      const result = await applyWorkspaceCommentRequest({
        db: master.getStore().db,
        scope,
        sessionId,
        target: url.searchParams.get('path') ?? '',
        method,
        url,
        readBody: () => helpers.readJsonBody(req),
      });
      helpers.sendJson(res, method === 'POST' ? 201 : 200, result);
      return true;
    }
    if (method === 'GET') {
      const target = url.searchParams.get('path') ?? '',
        view = url.searchParams.get('view');
      if (view === 'root')
        helpers.sendJson(res, 200, {
          name: basename(scope.root) || scope.root,
          caseSensitive: await workspaceCaseSensitive(scope),
        });
      else if (view === 'tree')
        helpers.sendJson(res, 200, await workspaceEntries(scope, target));
      else if (view === 'search')
        helpers.sendJson(
          res,
          200,
          await searchWorkspaceFiles(scope, url.searchParams.get('q') ?? ''),
        );
      else if (view === 'asset')
        await streamWorkspaceAsset(scope, target, req.headers.range, res);
      else {
        const preview = await browserFilePreview(scope, target);
        if (!view && preview.kind !== 'text')
          throw new ForgeError(
            'VALIDATION_ERROR',
            '此文件无法以文本方式预览。',
            400,
          );
        helpers.sendJson(res, 200, preview);
      }
    } else {
      const {references} = asRecord(await helpers.readJsonBody(req));
      if (
        !Array.isArray(references) ||
        references.length > 64 ||
        !references.every(ref => typeof ref === 'string' && ref.length <= 1024)
      )
        throw new ForgeError(
          'VALIDATION_ERROR',
          'Invalid file references',
          400,
        );
      const hits = await Promise.all(
        references.map(async raw => [
          raw,
          await browserFileReference(scope, raw),
        ]),
      );
      helpers.sendJson(res, 200, Object.fromEntries(hits));
    }
    return true;
  }
  const filesMatch = /^\/api\/v4\/sessions\/([^/]+)\/files$/.exec(path);
  if (method === 'GET' && filesMatch) {
    const sessionId = decodeURIComponent(filesMatch[1]!);
    helpers.sendJson(res, 200, master.readWorkspaceFiles(sessionId));
    return true;
  }

  const fileMatch = /^\/api\/v4\/sessions\/([^/]+)\/file$/.exec(path);
  if (method === 'GET' && fileMatch) {
    const sessionId = decodeURIComponent(fileMatch[1]!);
    const relPath = url.searchParams.get('path') ?? '';
    helpers.sendJson(res, 200, master.readWorkspaceFile(sessionId, relPath));
    return true;
  }

  const diffsMatch = /^\/api\/v4\/sessions\/([^/]+)\/diffs$/.exec(path);
  if (method === 'GET' && diffsMatch) {
    const sessionId = decodeURIComponent(diffsMatch[1]!);
    const file = url.searchParams.get('file');
    if (file !== null) {
      const patch = await master.getLiveWorkspacePatch(sessionId, file);
      helpers.sendJson(res, 200, {
        patch,
        revision: createHash('sha256').update(patch).digest('hex'),
      });
      return true;
    }
    const live = await master.getLiveWorkspaceDiff(sessionId);
    helpers.sendJson(res, 200, {
      diffs: master.getSessionDiffs(sessionId),
      liveFiles: live.files,
      isGitRepo: live.isGitRepo,
    });
    return true;
  }

  const verificationMatch = /^\/api\/v4\/sessions\/([^/]+)\/verification$/.exec(
    path,
  );
  if (verificationMatch && (method === 'GET' || method === 'PATCH')) {
    const sessionId = decodeURIComponent(verificationMatch[1]!);
    if (method === 'GET') {
      helpers.sendJson(
        res,
        200,
        await master.getProjectVerification(sessionId),
      );
    } else {
      const body = asRecord(await helpers.readJsonBody(req));
      const expectedRevision = body['expectedRevision'];
      if (
        typeof expectedRevision !== 'number' ||
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0
      ) {
        throw new ForgeError(
          'VALIDATION_ERROR',
          'expectedRevision must be a non-negative integer',
          400,
        );
      }
      helpers.sendJson(
        res,
        200,
        await master.saveProjectVerification(sessionId, {
          repositoryId: reqString(body, 'repositoryId', 120),
          command: reqString(body, 'command', 512),
          expectedRevision,
        }),
      );
    }
    return true;
  }

  const deliverMatch = /^\/api\/v4\/sessions\/([^/]+)\/deliver$/.exec(path);
  if (method === 'POST' && deliverMatch) {
    const sessionId = decodeURIComponent(deliverMatch[1]!);
    const raw = await helpers.readJsonBody(req);
    const body =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const result = await master.deliverSession(sessionId, {
      appName: optString(body, 'appName', '', 120) || undefined,
      versionTag: optString(body, 'versionTag', '', 40) || undefined,
    });
    helpers.sendJson(res, 200, result);
    return true;
  }

  const mergeDeliveryMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/deliver\/merge$/.exec(path);
  if (method === 'POST' && mergeDeliveryMatch) {
    const sessionId = decodeURIComponent(mergeDeliveryMatch[1]!);
    helpers.sendJson(
      res,
      200,
      await master.mergeDeliveredSession(
        sessionId,
        url.searchParams.get('changeId'),
      ),
    );
    return true;
  }

  // =========================================================================
  // Magpie-Inspired Model Gateway, Providers, Routing, Profiles, Agents, Connectors
  // =========================================================================
  if (method === 'GET' && path === '/api/v4/gateway') {
    const sync = url.searchParams.get('sync') === '1';
    if (sync) {
      helpers.sendJson(
        res,
        200,
        (await master.gateway.syncLocalGateway()).gateway,
      );
    } else {
      helpers.sendJson(res, 200, master.gateway.getSnapshot());
    }
    return true;
  }

  if (method === 'POST' && path === '/api/v4/gateway/sync') {
    helpers.sendJson(res, 200, await master.gateway.syncLocalGateway());
    return true;
  }

  const sessionPlanMatch = /^\/api\/sessions\/([^/]+)\/plan$/.exec(path);
  if (method === 'GET' && sessionPlanMatch) {
    const sessionId = decodeURIComponent(sessionPlanMatch[1]!);
    const channelId = url.searchParams.get('channelId') ?? undefined;
    const plan = projectSessionPlan(master.getStore(), sessionId, {
      channelId,
      journalStore: master.sessionRunner.journalStore,
    });
    helpers.sendJson(res, 200, {plan});
    return true;
  }

  const sessionJournalMatch = /^\/api\/sessions\/([^/]+)\/journal$/.exec(path);
  if (method === 'GET' && sessionJournalMatch) {
    const sessionId = decodeURIComponent(sessionJournalMatch[1]!);
    const rawChannelId = url.searchParams.get('channelId') ?? undefined;
    const channelId = normalizeSessionChannelId(
      master.getStore(),
      sessionId,
      rawChannelId,
    );
    const botRoomGroupId = parseBotRoomSessionId(sessionId);
    if (botRoomGroupId) {
      master.botGroups.backfillJournalIfEmpty(
        botRoomGroupId,
        channelId === 'main' ? '' : (channelId ?? ''),
      );
    }
    const includeSuperseded =
      url.searchParams.get('includeSuperseded') === 'true';
    const rawAfterSeq = url.searchParams.get('afterSeq');
    const afterSeq =
      rawAfterSeq !== null && /^\d+$/.test(rawAfterSeq)
        ? Number(rawAfterSeq)
        : undefined;
    const rawLimit = url.searchParams.get('limit');
    const limit =
      rawLimit !== null && /^\d+$/.test(rawLimit) && Number(rawLimit) > 0
        ? Math.min(Number(rawLimit), 2000)
        : undefined;
    const entries = master.collab.listJournal(sessionId, channelId, {
      includeSuperseded,
      afterSeq,
      limit,
    });
    const activeTurn = master.collab.getActiveTurn(sessionId, channelId);
    const latestTurn = master.sessionRunner.journalStore.getLatestTurn(
      sessionId,
      channelId,
    );
    helpers.sendJson(res, 200, {
      sessionId,
      channelId: channelId ?? null,
      entries,
      activeTurn,
      latestTurn,
      turns: master.sessionRunner.journalStore.listTurns(sessionId, channelId),
    });
    return true;
  }

  const resolveDecisionMatch =
    /^\/api\/sessions\/([^/]+)\/decisions\/([^/]+)\/resolve$/.exec(path);
  if (method === 'POST' && resolveDecisionMatch) {
    const sessionId = decodeURIComponent(resolveDecisionMatch[1]!);
    const entryId = decodeURIComponent(resolveDecisionMatch[2]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const rawLabel = optString(body, 'label', '', 400) || undefined;
    const optionId = optString(body, 'optionId', '', 120) || undefined;
    if (!rawLabel && !optionId) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Decision resolution requires label or optionId',
        400,
      );
    }
    const rationale = optString(body, 'rationale', '', 2000) || undefined;
    const thinkingLevel = optEnum(body, 'thinkingLevel', [
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ] as const);
    const parsedRun = parseComposerRun(body.composerRun);
    const composerRun =
      parsedRun || thinkingLevel
        ? {
            ...(parsedRun ?? {}),
            ...(parsedRun?.thinkingLevel || thinkingLevel
              ? {thinkingLevel: parsedRun?.thinkingLevel ?? thinkingLevel}
              : {}),
          }
        : undefined;
    const botRoomGroupId = parseBotRoomSessionId(sessionId);
    const continueSession = body['continueSession'] !== false;
    const workspaceDecision =
      !botRoomGroupId &&
      master.getStore().v4.getSession(sessionId)?.sessionKind === 'workspace';
    const resolved = workspaceDecision
      ? master.collab.queueDecision(
          sessionId,
          entryId,
          {optionId, label: rawLabel, rationale},
          composerRun,
          continueSession,
        )
      : master.sessionRunner.journalStore.resolveDecisionEntry(
          sessionId,
          entryId,
          {optionId, label: rawLabel, rationale, decidedBy: 'user'},
        );
    if (!resolved) {
      throw new ForgeError('NOT_FOUND', 'Decision prompt not found', 404);
    }
    const {alreadyResolved, ...resolvedEntry} = resolved;
    if (alreadyResolved) {
      if (workspaceDecision && continueSession)
        master.collab.resumeQueuedDecisions(sessionId, entryId);
      helpers.sendJson(res, 200, {
        ok: true,
        entry: resolvedEntry,
        alreadyResolved: true,
        continued: false,
      });
      return true;
    }
    master.publish({
      type: 'session.journal.entry',
      sessionId,
      entry: resolvedEntry,
    });
    const resolvedLabel =
      typeof resolvedEntry.payload['chosenLabel'] === 'string' &&
      resolvedEntry.payload['chosenLabel'].trim()
        ? resolvedEntry.payload['chosenLabel'].trim()
        : (rawLabel ?? optionId ?? '');
    const question =
      typeof resolvedEntry.payload['question'] === 'string'
        ? resolvedEntry.payload['question']
        : '';
    const decisionText = [
      `决策确认：${resolvedLabel}`,
      question ? `问题：${question}` : '',
      resolvedEntry.payload.reviewerSignature
        ? '审阅署名：' + String(resolvedEntry.payload.reviewerSignature)
        : rationale
          ? `补充说明：${rationale}`
          : '',
    ]
      .filter(Boolean)
      .join('\n');
    if (workspaceDecision && continueSession)
      master.collab.resumeQueuedDecisions(sessionId);
    else if (continueSession) {
      if (botRoomGroupId) {
        const botComposerRun =
          composerRun && !composerRun.providerId && composerRun.mode !== 'local'
            ? composerRun
            : undefined;
        void master.botGroups
          .sendMessage({
            groupId: botRoomGroupId,
            threadId:
              resolvedEntry.channelId && resolvedEntry.channelId !== 'main'
                ? resolvedEntry.channelId
                : undefined,
            text: decisionText,
            composerRun: botComposerRun,
          })
          .catch(() => undefined);
      } else {
        void master.collab
          .postToChannel(sessionId, {
            channelId: resolvedEntry.channelId || undefined,
            authorName: 'You',
            content: decisionText,
            composerRun,
            thinkingLevel: composerRun?.thinkingLevel ?? thinkingLevel,
            language: resolveRequestLanguage(req, body),
          })
          .catch(() => undefined);
      }
    }
    helpers.sendJson(res, 200, {
      ok: true,
      entry: resolvedEntry,
      alreadyResolved: false,
      continued: continueSession,
    });
    return true;
  }

  const interruptMatch = /^\/api\/v4\/sessions\/([^/]+)\/interrupt$/.exec(path);
  if (method === 'POST' && interruptMatch) {
    const sessionId = decodeURIComponent(interruptMatch[1]!);
    const botRoomGroupId = parseBotRoomSessionId(sessionId);
    if (botRoomGroupId) {
      const outcome = await master.botGroups.stopGroup(botRoomGroupId);
      helpers.sendJson(res, 200, {
        interrupted: outcome.stoppedOperationIds.length > 0,
        ...outcome,
      });
      return true;
    }
    helpers.sendJson(res, 200, master.collab.interruptSessionTurn(sessionId));
    return true;
  }

  const retryTurnMatch = /^\/api\/v4\/sessions\/([^/]+)\/retry$/.exec(path);
  if (method === 'POST' && retryTurnMatch) {
    const sessionId = decodeURIComponent(retryTurnMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const noticePostId =
      optString(body, 'noticePostId', '', 200) ||
      reqString(body, 'turnId', 200);
    const thinkingLevel = optEnum(body, 'thinkingLevel', [
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ] as const);
    const composerRun = parseComposerRun(body.composerRun);
    const effectiveThinkingLevel = composerRun?.thinkingLevel ?? thinkingLevel;
    const botRoomGroupId = parseBotRoomSessionId(sessionId);
    if (botRoomGroupId) {
      const retried = await master.botGroups.retryTurn(
        botRoomGroupId,
        noticePostId,
        {
          composerRun,
          thinkingLevel: effectiveThinkingLevel,
        },
      );
      helpers.sendJson(res, 200, retried);
      return true;
    }
    const retryResult = master.collab.retrySessionTurn(sessionId, {
      noticePostId,
      composerRun,
      thinkingLevel: effectiveThinkingLevel,
    });
    helpers.sendJson(res, 200, retryResult);
    return true;
  }

  if (method === 'GET' && path === '/api/v4/dashboard') {
    helpers.sendJson(res, 200, master.collab.getDashboardSummary());
    return true;
  }

  if (path === '/api/v4/providers') {
    if (method === 'GET') {
      helpers.sendJson(res, 200, {providers: master.gateway.listProviders()});
      return true;
    }
    if (method === 'POST' || method === 'PUT') {
      const body = asRecord(await helpers.readJsonBody(req));
      const kind =
        (optString(
          body,
          'kind',
          'openai-compatible',
          40,
        ) as ProviderPresetKind) || 'openai-compatible';
      const provider = master.gateway.upsertProvider({
        id: optString(body, 'id', '', 80) || undefined,
        name: reqString(body, 'name', 120),
        kind,
        baseUrl: reqString(body, 'baseUrl', 500),
        newApiKey: optString(body, 'newApiKey', '', 500) || undefined,
        newKeyLabel: optString(body, 'newKeyLabel', '', 80) || undefined,
        apiKeys: Array.isArray(body['apiKeys'])
          ? (body['apiKeys'] as never[])
          : undefined,
        models: Array.isArray(body['models'])
          ? (body['models'] as never[])
          : undefined,
        enabled:
          typeof body['enabled'] === 'boolean' ? body['enabled'] : undefined,
        priority:
          typeof body['priority'] === 'number' ? body['priority'] : undefined,
      });
      helpers.sendJson(res, 200, {
        provider,
        gateway: master.gateway.getSnapshot(),
      });
      return true;
    }
  }

  const provTestMatch = /^\/api\/v4\/providers\/([^/]+)\/test$/.exec(path);
  if (method === 'POST' && provTestMatch) {
    const provider = await master.gateway.testProviderConnection(
      decodeURIComponent(provTestMatch[1]!),
    );
    helpers.sendJson(res, 200, {
      provider,
      gateway: master.gateway.getSnapshot(),
    });
    return true;
  }

  const provItemMatch = /^\/api\/v4\/providers\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && provItemMatch) {
    master.gateway.deleteProvider(decodeURIComponent(provItemMatch[1]!));
    helpers.sendJson(res, 200, {gateway: master.gateway.getSnapshot()});
    return true;
  }

  if (path === '/api/v4/routing-groups') {
    if (method === 'GET') {
      helpers.sendJson(res, 200, {
        routingGroups: master.gateway.listRoutingGroups(),
      });
      return true;
    }
    if (method === 'POST' || method === 'PUT') {
      const body = asRecord(await helpers.readJsonBody(req));
      const strategy = optEnum(body, 'strategy', [
        'order',
        'rotate',
        'context-tiered',
      ] as const) as RoutingStrategy | undefined;
      const group = master.gateway.upsertRoutingGroup({
        id: optString(body, 'id', '', 80) || undefined,
        name: reqString(body, 'name', 120),
        strategy: strategy ?? 'order',
        targets: Array.isArray(body['targets'])
          ? (body['targets'] as never[])
          : [],
        failoverEnabled:
          typeof body['failoverEnabled'] === 'boolean'
            ? body['failoverEnabled']
            : true,
      });
      helpers.sendJson(res, 200, {
        group,
        gateway: master.gateway.getSnapshot(),
      });
      return true;
    }
  }

  const grpDeleteMatch = /^\/api\/v4\/routing-groups\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && grpDeleteMatch) {
    master.gateway.deleteRoutingGroup(decodeURIComponent(grpDeleteMatch[1]!));
    helpers.sendJson(res, 200, {gateway: master.gateway.getSnapshot()});
    return true;
  }

  const profActivateMatch = /^\/api\/v4\/profiles\/([^/]+)\/activate$/.exec(
    path,
  );
  if (method === 'POST' && profActivateMatch) {
    const gateway = master.gateway.activateProfile(
      decodeURIComponent(profActivateMatch[1]!),
    );
    helpers.sendJson(res, 200, {gateway});
    return true;
  }

  if (method === 'GET' && path === '/api/v4/agents') {
    helpers.sendJson(res, 200, {agents: master.gateway.listAgents()});
    return true;
  }

  if (method === 'POST' && path === '/api/v4/agents') {
    const body = asRecord(await helpers.readJsonBody(req));
    const displayName = reqString(body, 'displayName', 80);
    const roleKey = optEnum(body, 'roleKey', [
      'coordinator',
      'pm_analyst',
      'architect',
      'ui_prototyper',
      'engineer',
      'reviewer',
      'human_teammate',
      'custom',
    ] as const) as AgentRoleKey | undefined;
    const bindingKind = optEnum(body, 'bindingKind', [
      'provider_model',
      'routing_group',
      'cli_harness',
    ] as const) as AgentBindingKind | undefined;
    const harnessId = optEnum(body, 'harnessId', VALID_KERNELS);
    const agent = master.gateway.createAgentPersona({
      displayName,
      handle: optString(body, 'handle', '', 40) || undefined,
      roleKey,
      avatarKey: optString(body, 'avatarKey', '', 40) || undefined,
      accentColor: optString(body, 'accentColor', '', 24) || undefined,
      bindingKind,
      providerId:
        body['providerId'] === null
          ? null
          : optString(body, 'providerId', '', 80) || undefined,
      modelId:
        body['modelId'] === null
          ? null
          : optString(body, 'modelId', '', 120) || undefined,
      routingGroupId:
        body['routingGroupId'] === null
          ? null
          : optString(body, 'routingGroupId', '', 80) || undefined,
      harnessId: body['harnessId'] === null ? null : harnessId,
      systemPrompt: optString(body, 'systemPrompt', '', 2000) || undefined,
    });
    helpers.sendJson(res, 201, {
      agent,
      gateway: master.gateway.getSnapshot(),
    });
    return true;
  }

  const agentDeleteMatch = /^\/api\/v4\/agents\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && agentDeleteMatch) {
    master.gateway.deleteAgentPersona(decodeURIComponent(agentDeleteMatch[1]!));
    helpers.sendJson(res, 200, {
      ok: true,
      gateway: master.gateway.getSnapshot(),
    });
    return true;
  }

  const channelCreateMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/collab\/channels$/.exec(path);
  if (method === 'POST' && channelCreateMatch) {
    const sessionId = decodeURIComponent(channelCreateMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const channel = master.collab.createChannel(sessionId, {
      title: reqString(body, 'title', 60),
      slug: optString(body, 'slug', '', 40) || undefined,
      description: optString(body, 'description', '', 200) || undefined,
    });
    helpers.sendJson(res, 201, {
      channel,
      detail: master.getSessionDetail(sessionId),
    });
    return true;
  }

  const agentMatch = /^\/api\/v4\/agents\/([^/]+)$/.exec(path);
  if (method === 'PATCH' && agentMatch) {
    const body = asRecord(await helpers.readJsonBody(req));
    const bindingKind = optEnum(body, 'bindingKind', [
      'provider_model',
      'routing_group',
      'cli_harness',
    ] as const) as AgentBindingKind | undefined;
    const harnessId = optEnum(body, 'harnessId', VALID_KERNELS);
    const agent = master.gateway.updateAgentBinding(
      decodeURIComponent(agentMatch[1]!),
      {
        displayName: optString(body, 'displayName', '', 80) || undefined,
        bindingKind,
        providerId:
          body['providerId'] === null
            ? null
            : optString(body, 'providerId', '', 80) || undefined,
        modelId:
          body['modelId'] === null
            ? null
            : optString(body, 'modelId', '', 120) || undefined,
        routingGroupId:
          body['routingGroupId'] === null
            ? null
            : optString(body, 'routingGroupId', '', 80) || undefined,
        harnessId: body['harnessId'] === null ? null : harnessId,
        systemPrompt: optString(body, 'systemPrompt', '', 2000) || undefined,
        enabled:
          typeof body['enabled'] === 'boolean' ? body['enabled'] : undefined,
      },
    );
    helpers.sendJson(res, 200, {
      agent,
      gateway: master.gateway.getSnapshot(),
    });
    return true;
  }

  const connectorMatch = /^\/api\/v4\/connectors\/([^/]+)$/.exec(path);
  if (method === 'PUT' && connectorMatch) {
    const body = asRecord(await helpers.readJsonBody(req));
    const connector = master.gateway.updateConnector(
      decodeURIComponent(connectorMatch[1]!),
      {
        enabled:
          typeof body['enabled'] === 'boolean' ? body['enabled'] : undefined,
        config:
          body['config'] &&
          typeof body['config'] === 'object' &&
          !Array.isArray(body['config'])
            ? (body['config'] as Record<string, string>)
            : undefined,
      },
    );
    helpers.sendJson(res, 200, {
      connector,
      gateway: master.gateway.getSnapshot(),
    });
    return true;
  }

  if (method === 'PUT' && path === '/api/v4/privacy-masking') {
    const body = asRecord(await helpers.readJsonBody(req));
    const privacyMasking = master.gateway.updatePrivacyMasking({
      enabled:
        typeof body['enabled'] === 'boolean' ? body['enabled'] : undefined,
      maskSecrets:
        typeof body['maskSecrets'] === 'boolean'
          ? body['maskSecrets']
          : undefined,
      maskEmails:
        typeof body['maskEmails'] === 'boolean'
          ? body['maskEmails']
          : undefined,
    });
    helpers.sendJson(res, 200, {
      privacyMasking,
      gateway: master.gateway.getSnapshot(),
    });
    return true;
  }

  // =========================================================================
  // Vercel-Board Channels, Threads, Unread Queue, Schedules & Live Co-Edited PRD
  // =========================================================================
  const collabReceiptMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/collab\/post-receipts\/([a-z0-9][a-z0-9_-]{7,79})$/i.exec(
      path,
    );
  if (method === 'GET' && collabReceiptMatch) {
    helpers.sendJson(res, 200, {
      received: master.collab.hasChannelPostReceipt(
        decodeURIComponent(collabReceiptMatch[1]!),
        collabReceiptMatch[2]!,
      ),
    });
    return true;
  }
  const historyAction =
    /^\/api\/v4\/sessions\/([^/]+)\/channels\/([^/]+)\/posts\/([^/]+)\/(fork|rewind|undo|redo)$/.exec(
      path,
    );
  if (method === 'POST' && historyAction) {
    const sessionId = decodeURIComponent(historyAction[1]!);
    const channelId = decodeURIComponent(historyAction[2]!);
    const postId = decodeURIComponent(historyAction[3]!);
    const action = historyAction[4] as 'fork' | 'rewind' | 'undo' | 'redo';
    const body = asRecord(await helpers.readJsonBody(req));
    if (
      action !== 'fork' &&
      master.collab.isChannelWriting(sessionId, channelId)
    ) {
      throw new ForgeError(
        'CONFLICT',
        'Wait for the current response to finish.',
        409,
      );
    }
    const db = master.getStore().db;
    const binding = db
      .prepare(
        'SELECT cli_id, model, session_file, provider_session_id, workspace_key FROM session_native_bindings WHERE session_id=? AND channel_id=?',
      )
      .get(sessionId, channelId) as
      | {
          cli_id?: string;
          model?: string;
          session_file?: string | null;
          provider_session_id?: string | null;
          workspace_key?: string | null;
        }
      | undefined;
    const anchorRow = db
      .prepare(
        'SELECT content, author_kind, created_at, rowid FROM v4_collab_posts WHERE id=? AND session_id=? AND channel_id=?',
      )
      .get(postId, sessionId, channelId) as
      | {
          content?: string;
          author_kind?: string;
          created_at?: string;
          rowid?: number;
        }
      | undefined;
    const userTurnIndex =
      anchorRow?.created_at && typeof anchorRow.rowid === 'number'
        ? Number(
            (
              db
                .prepare(
                  "SELECT COUNT(*) AS cnt FROM v4_visible_channel_posts WHERE session_id=? AND channel_id=? AND parent_post_id IS NULL AND author_kind='human' AND (created_at, rowid) < (?, ?)",
                )
                .get(
                  sessionId,
                  channelId,
                  anchorRow.created_at,
                  anchorRow.rowid,
                ) as {cnt?: number} | undefined
            )?.cnt ?? 0,
          )
        : undefined;

    const result = changeChannelHistory(master.getStore(), {
      sessionId,
      channelId,
      postId,
      action,
      language: resolveRequestLanguage(req, body),
      markerId:
        action === 'undo' || action === 'redo'
          ? reqString(body, 'markerId', 80)
          : undefined,
      expectedLastPostId:
        action === 'rewind'
          ? reqString(body, 'expectedLastPostId', 160)
          : undefined,
      requestId:
        body.requestId === undefined
          ? undefined
          : reqString(body, 'requestId', 80),
    });
    const nativeDir = join(master.dataDir, 'native-sessions');
    if (action === 'rewind') {
      const nativeOutcome = binding?.cli_id
        ? await executeNativeRewind({
            pool: master.sessionRunner.persistentPool,
            sessionPrefix: sessionId,
            cliId: binding.cli_id,
            sessionFile: binding.session_file,
            providerSessionId: binding.provider_session_id,
            targetText: anchorRow?.content,
            userTurnIndex,
            outputDir: nativeDir,
          })
        : null;
      await master.sessionRunner.persistentPool
        .invalidateBySessionPrefix(sessionId)
        .catch(() => {});
      if (nativeOutcome?.ok && binding?.cli_id) {
        if (nativeOutcome.resetSession) {
          db.prepare(
            'DELETE FROM session_native_bindings WHERE session_id=? AND channel_id=?',
          ).run(sessionId, channelId);
        } else {
          db.prepare(
            'UPDATE session_native_bindings SET session_file=COALESCE(?, session_file), provider_session_id=COALESCE(?, provider_session_id), updated_at=? WHERE session_id=? AND channel_id=?',
          ).run(
            nativeOutcome.newSessionFile ?? null,
            nativeOutcome.newProviderSessionId ?? null,
            new Date().toISOString(),
            sessionId,
            channelId,
          );
        }
      }
      // Purge rewound session journal entries so live timeline matches native CLI history.
      if (anchorRow?.created_at) {
        db.prepare(
          'DELETE FROM session_journal_entries WHERE session_id=? AND channel_id=? AND created_at >= ?',
        ).run(sessionId, channelId, anchorRow.created_at);
      }
    } else if (action === 'fork' && binding?.cli_id) {
      const forkedNative = await executeNativeFork({
        pool: master.sessionRunner.persistentPool,
        sessionPrefix: sessionId,
        cliId: binding.cli_id,
        sessionFile: binding.session_file,
        providerSessionId: binding.provider_session_id,
        targetText: anchorRow?.content,
        userTurnIndex,
        outputDir: nativeDir,
      });
      if (forkedNative.ok) {
        db.prepare(
          `INSERT OR REPLACE INTO session_native_bindings
            (session_id, channel_id, cli_id, model, session_file, provider_session_id, workspace_key, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
        ).run(
          result.sessionId,
          result.channelId,
          binding.cli_id,
          binding.model ?? '',
          forkedNative.newSessionFile ?? null,
          forkedNative.newProviderSessionId ?? null,
          new Date().toISOString(),
        );
      }
    }
    if (action === 'undo') {
      const batch = master
        .getStore()
        .db.prepare(
          'SELECT run_id FROM orch_chief_batches WHERE post_id IN (SELECT post_id FROM v4_rewind_segments WHERE marker_id=?)',
        )
        .all(String(body.markerId));
      for (const row of batch)
        master.collab.onChiefBatchReady?.(String(row.run_id));
    }
    helpers.sendJson(res, action === 'fork' ? 201 : 200, {
      detail: master.getSessionDetail(result.sessionId),
      channelId: result.channelId,
      draft: result.draft,
      draftAttachments: result.draftAttachments,
    });
    return true;
  }
  const collabPostsMatch = /^\/api\/v4\/sessions\/([^/]+)\/collab\/posts$/.exec(
    path,
  );
  if (collabPostsMatch) {
    const sessionId = decodeURIComponent(collabPostsMatch[1]!);
    if (method === 'GET') {
      const channelId = url.searchParams.get('channelId') ?? undefined;
      helpers.sendJson(res, 200, {
        channels: master.collab.listChannels(sessionId),
        posts: master.collab.listPosts(sessionId, channelId),
        journalEntries: master.collab.listJournal(sessionId, channelId),
        activeTurn: master.collab.getActiveTurn(sessionId, channelId),
      });
      return true;
    }
    if (method === 'POST') {
      const body = asRecord(await helpers.readJsonBody(req));
      const level = body['thinkingLevel'];
      if (
        level !== undefined &&
        level !== 'low' &&
        level !== 'medium' &&
        level !== 'high' &&
        level !== 'xhigh' &&
        level !== 'max'
      )
        throw new ForgeError(
          'VALIDATION_ERROR',
          'Invalid reasoning effort',
          400,
        );
      let keepAlive: ReturnType<typeof setInterval> | undefined;
      const stopKeepAlive = (): void => {
        if (keepAlive !== undefined) {
          clearInterval(keepAlive);
          keepAlive = undefined;
        }
      };
      res.once('close', stopKeepAlive);
      res.once('error', stopKeepAlive);
      try {
        const resData = await master.collab.postToChannel(sessionId, {
          thinkingLevel: level,
          composerRun: parseComposerRun(body.composerRun),
          onAccepted: () => {
            // Long-running turns can exceed HTTP clients' idle timeout. Whitespace is valid before the JSON response.
            keepAlive = setInterval(() => {
              if (res.destroyed || res.writableEnded) {
                stopKeepAlive();
                return;
              }
              try {
                if (!res.headersSent)
                  res.writeHead(201, {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Cache-Control': 'no-store',
                  });
                res.write(' ');
              } catch {
                stopKeepAlive();
              }
            }, 15000);
            keepAlive.unref();
          },
          channelId: optString(body, 'channelId', '', 120) || undefined,
          requestId:
            body['requestId'] === undefined
              ? undefined
              : reqString(body, 'requestId', 80),
          content: optString(body, 'content', '', 96_000),
          parentPostId:
            body['parentPostId'] === null
              ? null
              : optString(body, 'parentPostId', '', 120) || undefined,
          authorName: optString(body, 'authorName', '', 80) || undefined,
          attachments: Array.isArray(body['attachments'])
            ? (body['attachments'] as readonly PostAttachment[])
            : undefined,
          language: resolveRequestLanguage(req, body),
        });
        const response = {
          ...resData,
          detail: master.getSessionDetail(sessionId),
        };
        if (!res.destroyed && !res.writableEnded) {
          if (res.headersSent) res.end(JSON.stringify(response));
          else helpers.sendJson(res, 201, response);
        }
      } catch (error) {
        if (!res.headersSent) throw error;
        if (!res.destroyed && !res.writableEnded) {
          const errCode =
            error instanceof ForgeError ? error.code : 'INTERNAL_ERROR';
          const errMessage =
            error instanceof Error ? error.message : String(error);
          res.end(
            JSON.stringify({
              ok: false,
              error: errMessage,
              code: errCode,
            }),
          );
        }
      } finally {
        stopKeepAlive();
        res.off('close', stopKeepAlive);
        res.off('error', stopKeepAlive);
      }
      return true;
    }
  }

  const postStatusMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/collab\/posts\/([^/]+)\/status$/.exec(path);
  if (method === 'POST' && postStatusMatch) {
    const sessionId = decodeURIComponent(postStatusMatch[1]!);
    const postId = decodeURIComponent(postStatusMatch[2]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const status = optEnum(body, 'status', ['open', 'resolved'] as const);
    const post = master.collab.setThreadStatus(
      sessionId,
      postId,
      status ?? 'resolved',
    );
    helpers.sendJson(res, 200, {
      post,
      detail: master.getSessionDetail(sessionId),
    });
    return true;
  }

  const historicalQuery =
    /^\/api\/v4\/sessions\/([^/]+)\/collab\/posts\/([^/]+)\/requery-workspace$/.exec(
      path,
    );
  if (method === 'POST' && historicalQuery) {
    const sessionId = decodeURIComponent(historicalQuery[1]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const post = master.collab.recoverHistoricalWorkspaceQuery(
      sessionId,
      decodeURIComponent(historicalQuery[2]!),
      resolveRequestLanguage(req, body) ?? 'zh-CN',
    );
    helpers.sendJson(res, 200, {
      post,
      detail: master.getSessionDetail(sessionId),
    });
    return true;
  }
  const unreadDrainMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/collab\/unread\/drain$/.exec(path);
  if (method === 'POST' && unreadDrainMatch) {
    const sessionId = decodeURIComponent(unreadDrainMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req).catch(() => ({})));
    const reqLang = resolveRequestLanguage(req, body);
    const processed = await master.collab.drainUnreadQueue(
      sessionId,
      undefined,
      reqLang ? reqLang === 'en' : undefined,
    );
    helpers.sendJson(res, 200, {
      processed,
      detail: master.getSessionDetail(sessionId),
    });
    return true;
  }

  const docMatch = /^\/api\/v4\/sessions\/([^/]+)\/collab\/doc$/.exec(path);
  if (method === 'GET' && docMatch) {
    const sessionId = decodeURIComponent(docMatch[1]!);
    helpers.sendJson(res, 200, {doc: master.collab.getCollabDoc(sessionId)});
    return true;
  }

  const docBlockMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/collab\/doc\/blocks\/([^/]+)$/.exec(path);
  if (method === 'PATCH' && docBlockMatch) {
    const sessionId = decodeURIComponent(docBlockMatch[1]!);
    const blockId = decodeURIComponent(docBlockMatch[2]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const doc = master.collab.updateDocBlock(sessionId, blockId, {
      alreadyShared: body.alreadyShared === true,
      markdown: optString(body, 'markdown', '', 40_000),
      title: optString(body, 'title', '', 200) || undefined,
      authorName: optString(body, 'authorName', '', 80) || undefined,
    });
    helpers.sendJson(res, 200, {
      doc,
      detail: master.getSessionDetail(sessionId),
    });
    return true;
  }

  const docCommentMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/collab\/doc\/blocks\/([^/]+)\/comment$/.exec(
      path,
    );
  if (method === 'POST' && docCommentMatch) {
    const sessionId = decodeURIComponent(docCommentMatch[1]!);
    const blockId = decodeURIComponent(docCommentMatch[2]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const doc = await master.collab.addDocBlockComment(sessionId, blockId, {
      text: reqString(body, 'text', 2000),
      authorName: optString(body, 'authorName', '', 80) || undefined,
      channelId: optString(body, 'channelId', '', 120) || undefined,
      anchorQuote: optString(body, 'anchorQuote', '', 1000) || undefined,
      suggestedReplacement:
        optString(body, 'suggestedReplacement', '', 4000) || undefined,
      queuedForSteering:
        typeof body['queuedForSteering'] === 'boolean'
          ? body['queuedForSteering']
          : undefined,
      language: resolveRequestLanguage(req, body),
    });
    helpers.sendJson(res, 201, {
      doc,
      detail: master.getSessionDetail(sessionId),
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // Unified Typed Command Registry, Progressive Disclosure & Upstream Packets
  // --------------------------------------------------------------------------
  if (method === 'GET' && path === '/api/v4/commands/catalog') {
    const q = url.searchParams.get('q') ?? '';
    const domainRaw = url.searchParams.get('domain');
    const actorKindRaw = url.searchParams.get('actorKind');
    const limitRaw = url.searchParams.get('limit');
    const actorKind: CommandActorKind =
      actorKindRaw === 'agent' || actorKindRaw === 'system'
        ? actorKindRaw
        : 'human';
    const domain = domainRaw ? (domainRaw as CommandDomain) : undefined;
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
    const entries = master.commands.registry.searchCatalog(q, {
      actorKind,
      domain,
      limit: Number.isFinite(limit) ? limit : undefined,
    });
    helpers.sendJson(res, 200, {entries});
    return true;
  }

  if (method === 'GET' && path === '/api/v4/commands/bundle') {
    const role = url.searchParams.get('role') ?? 'master';
    const maxRaw = url.searchParams.get('maxHotTools');
    const maxHotTools = maxRaw ? Number.parseInt(maxRaw, 10) : undefined;
    const bundle = master.commands.registry.buildAgentToolBundle(role, {
      maxHotTools: Number.isFinite(maxHotTools) ? maxHotTools : undefined,
    });
    helpers.sendJson(res, 200, {bundle});
    return true;
  }

  const cmdDispatchMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/commands\/dispatch$/.exec(path);
  if (method === 'POST' && cmdDispatchMatch) {
    const sessionId = decodeURIComponent(cmdDispatchMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const commandId = reqString(body, 'commandId', 160);
    const argsRaw = body['args'];
    const args =
      argsRaw && typeof argsRaw === 'object' && !Array.isArray(argsRaw)
        ? (argsRaw as Record<string, unknown>)
        : {};
    const actorRaw = body['actor'];
    let actor: CommandActor = {id: 'human', kind: 'human', name: 'Human Lead'};
    if (actorRaw && typeof actorRaw === 'object' && !Array.isArray(actorRaw)) {
      const a = actorRaw as Record<string, unknown>;
      const kind: CommandActorKind =
        a['kind'] === 'agent' || a['kind'] === 'system' ? a['kind'] : 'human';
      actor = {
        id: typeof a['id'] === 'string' && a['id'] ? a['id'] : kind,
        kind,
        ...(typeof a['name'] === 'string' ? {name: a['name']} : {}),
        ...(typeof a['role'] === 'string' ? {role: a['role']} : {}),
      };
    }
    const expectedRevision =
      typeof body['expectedRevision'] === 'number' &&
      Number.isFinite(body['expectedRevision'])
        ? body['expectedRevision']
        : undefined;
    const key = optString(body, 'idempotencyKey', '', 200);
    if (key?.startsWith('approval:') || key?.startsWith('worker:'))
      throw new ForgeError(
        'VALIDATION_ERROR',
        'This idempotency key is reserved for approval receipts.',
        400,
      );
    const result = await master.commands.registry.dispatch(
      {
        sessionId,
        commandId,
        args,
        actor,
        threadId: optString(body, 'threadId', '', 120) || undefined,
        sourcePostId: optString(body, 'sourcePostId', '', 160) || undefined,
        expectedRevision,
        idempotencyKey: key || undefined,
        confirmed:
          !helpers.desktopApprovalTransport &&
          actor.kind === 'human' &&
          body['confirmed'] === true,
      },
      {
        requireApproval: helpers.desktopApprovalTransport,
        untrustedTransport: true,
      },
    );
    if (result.status === 'pending_approval') {
      helpers.sendJson(res, 202, result);
      return true;
    }
    if (result.status === 'rejected') {
      const status =
        result.errorCode === 'FORBIDDEN_ACTOR_SCOPE'
          ? 403
          : result.errorCode === 'CONFLICT_STALE_REVISION' ||
              result.errorCode === 'IDEMPOTENCY_CONFLICT'
            ? 409
            : result.errorCode === 'UNKNOWN_COMMAND' ||
                result.errorCode === 'NOT_FOUND'
              ? 404
              : 400;
      helpers.sendJson(res, status, result);
      return true;
    }
    helpers.sendJson(res, 200, result);
    return true;
  }

  const cmdBatchMatch = /^\/api\/v4\/sessions\/([^/]+)\/commands\/batch$/.exec(
    path,
  );
  if (method === 'POST' && cmdBatchMatch) {
    const sessionId = decodeURIComponent(cmdBatchMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const commandsRaw = body['commands'];
    if (!Array.isArray(commandsRaw)) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Field "commands" must be an array',
        400,
      );
    }
    const items: CommandBatchItem[] = commandsRaw.map((entry, idx) => {
      const item = asRecord(entry, `commands[${idx}]`);
      const argsRaw = item['args'];
      return {
        commandId: reqString(item, 'commandId', 160),
        args:
          argsRaw && typeof argsRaw === 'object' && !Array.isArray(argsRaw)
            ? (argsRaw as Record<string, unknown>)
            : {},
        ...(typeof item['expectedRevision'] === 'number'
          ? {expectedRevision: item['expectedRevision']}
          : {}),
        ...(typeof item['idempotencyKey'] === 'string'
          ? {idempotencyKey: item['idempotencyKey']}
          : {}),
      };
    });
    const actorRaw = body['actor'];
    let actor: CommandActor = {id: 'human', kind: 'human', name: 'Human Lead'};
    if (actorRaw && typeof actorRaw === 'object' && !Array.isArray(actorRaw)) {
      const a = actorRaw as Record<string, unknown>;
      const kind: CommandActorKind =
        a['kind'] === 'agent' || a['kind'] === 'system' ? a['kind'] : 'human';
      actor = {
        id: typeof a['id'] === 'string' && a['id'] ? a['id'] : kind,
        kind,
        ...(typeof a['name'] === 'string' ? {name: a['name']} : {}),
        ...(typeof a['role'] === 'string' ? {role: a['role']} : {}),
      };
    }
    const out = await master.commands.registry.dispatchBatch({
      sessionId,
      actor,
      threadId: optString(body, 'threadId', '', 120) || undefined,
      commands: items,
    });
    helpers.sendJson(res, out.status === 'executed' ? 200 : 400, out);
    return true;
  }

  const cmdUndoMatch = /^\/api\/v4\/sessions\/([^/]+)\/commands\/undo$/.exec(
    path,
  );
  if (method === 'POST' && cmdUndoMatch) {
    const sessionId = decodeURIComponent(cmdUndoMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const executionId = reqString(body, 'executionId', 120);
    const out = await master.commands.registry.undo({
      sessionId,
      executionId,
      actor: {id: 'human', kind: 'human', name: 'Human Lead'},
    });
    helpers.sendJson(res, 200, out);
    return true;
  }

  const cmdApprovalsMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/commands\/approvals$/.exec(path);
  if (method === 'GET' && cmdApprovalsMatch) {
    const sessionId = decodeURIComponent(cmdApprovalsMatch[1]!);
    const statusRaw = url.searchParams.get('status') as ApprovalStatus | null;
    const approvals = master.commands.registry.listApprovals(
      sessionId,
      statusRaw ?? undefined,
    );
    helpers.sendJson(res, 200, {approvals});
    return true;
  }

  const cmdApprovalActionMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/commands\/approvals\/([^/]+)$/.exec(path);
  if (method === 'POST' && cmdApprovalActionMatch) {
    if (helpers.desktopApprovalTransport)
      throw new ForgeError(
        'POLICY_DENIED',
        'Answer this request from the desktop approval controls.',
        403,
      );
    const sessionId = decodeURIComponent(cmdApprovalActionMatch[1]!);
    const approvalId = decodeURIComponent(cmdApprovalActionMatch[2]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const action = optEnum(body, 'action', ['approve', 'reject'] as const);
    if (!action) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Valid approval action ("approve" | "reject") is required',
        400,
      );
    }
    const actorRaw = body['actor'];
    let actor: CommandActor = {id: 'human', kind: 'human', name: 'Human Lead'};
    if (actorRaw && typeof actorRaw === 'object' && !Array.isArray(actorRaw)) {
      const a = actorRaw as Record<string, unknown>;
      const kind: CommandActorKind =
        a['kind'] === 'agent' || a['kind'] === 'system' ? a['kind'] : 'human';
      actor = {
        id: typeof a['id'] === 'string' && a['id'] ? a['id'] : kind,
        kind,
      };
    }
    const out = await master.commands.registry.resolveApproval({
      sessionId,
      approvalId,
      action,
      expectedApprovalRevision:
        typeof body.expectedApprovalRevision === 'number'
          ? body.expectedApprovalRevision
          : undefined,
      actor,
      note: optString(body, 'note', '', 1000) || undefined,
    });
    helpers.sendJson(res, 200, out);
    return true;
  }

  const cmdAuditMatch = /^\/api\/v4\/sessions\/([^/]+)\/commands\/audit$/.exec(
    path,
  );
  if (method === 'GET' && cmdAuditMatch) {
    const sessionId = decodeURIComponent(cmdAuditMatch[1]!);
    const limitRaw = url.searchParams.get('limit');
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
    const audit = master.commands.registry.listAudit(
      sessionId,
      Number.isFinite(limit) ? limit : 50,
    );
    helpers.sendJson(res, 200, {audit});
    return true;
  }

  const packetsMatch = /^\/api\/v4\/sessions\/([^/]+)\/packets$/.exec(path);
  if (method === 'GET' && packetsMatch) {
    const sessionId = decodeURIComponent(packetsMatch[1]!);
    helpers.sendJson(res, 200, {
      packets: master.commands.listPackets(sessionId),
    });
    return true;
  }

  const decisionsMatch = /^\/api\/v4\/sessions\/([^/]+)\/decisions$/.exec(path);
  if (method === 'GET' && decisionsMatch) {
    const sessionId = decodeURIComponent(decisionsMatch[1]!);
    const packetId = url.searchParams.get('packetId') ?? undefined;
    helpers.sendJson(res, 200, {
      decisions: master.commands.listDecisions(sessionId, packetId),
    });
    return true;
  }

  const reviewDecisionsMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/review-decisions$/.exec(path);
  if (reviewDecisionsMatch && (method === 'GET' || method === 'POST')) {
    const session = master
      .getStore()
      .v4.getSessionOrThrow(decodeURIComponent(reviewDecisionsMatch[1]!));
    const ws = session.workspacePath;
    if (!ws) throw new ForgeError('VALIDATION_ERROR', '缺少项目目录。', 400);
    const service = master.specWorkflows;
    const result =
      method === 'POST'
        ? await service.decideReview(
            ws,
            (await helpers.readJsonBody(req)) as Record<string, unknown>,
          )
        : undefined;
    helpers.sendJson(res, 200, {
      cards: service.reviewCards(ws),
      status: result?.status,
    });
    return true;
  }

  const runtimeSpecAmendMatch =
    /^\/api\/v4\/spec-workflow\/([^/]+)\/(amend|history|rollback)$/.exec(path);
  if (runtimeSpecAmendMatch) {
    const workflowId = decodeURIComponent(runtimeSpecAmendMatch[1]!);
    const op = runtimeSpecAmendMatch[2]!;
    const readHeaderSessionId = (): string => {
      const raw =
        req.headers['x-harnessless-session-id'] ?? req.headers['x-session-id'];
      const val = Array.isArray(raw) ? raw[0] : raw;
      return typeof val === 'string' ? val.trim() : '';
    };
    const assertSessionOwnsWorkflow = (
      candidateSessionId: string,
      workspacePath: string,
    ): string => {
      if (!candidateSessionId) {
        throw new ForgeError(
          'VALIDATION_ERROR',
          'sessionId is required for spec workflow operations.',
          400,
        );
      }
      const session = master
        .getStore()
        .v4.getSessionOrThrow(candidateSessionId);
      if (!sameWorkspacePath(session.workspacePath, workspacePath)) {
        throw new ForgeError(
          'POLICY_DENIED',
          'Session does not belong to target spec workflow workspace.',
          403,
        );
      }
      return session.id;
    };
    const parseApprovedBy = (
      raw: unknown,
    ): {
      readonly id: string;
      readonly name: string;
      readonly kind: 'human' | 'agent';
    } => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new ForgeError(
          'VALIDATION_ERROR',
          'approvedBy must be an object with id, name, and kind ("human" | "agent").',
          400,
        );
      }
      const rec = raw as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      const name = typeof rec.name === 'string' ? rec.name.trim() : '';
      const kind = rec.kind;
      if (!id || !name || (kind !== 'human' && kind !== 'agent')) {
        throw new ForgeError(
          'VALIDATION_ERROR',
          'approvedBy requires non-empty id, name, and kind ("human" | "agent").',
          400,
        );
      }
      return {id, name, kind};
    };

    if (method === 'GET' && op === 'history') {
      const workflow = master.specWorkflows.getWorkflow(workflowId);
      const rawSessionId =
        url.searchParams.get('sessionId')?.trim() || readHeaderSessionId();
      assertSessionOwnsWorkflow(rawSessionId, workflow.workspacePath);
      const history = master.specWorkflows.listSpecHistory(workflowId);
      helpers.sendJson(res, 200, {workflowId, history});
      return true;
    }
    if (method === 'POST' && op === 'amend') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const workflow = master.specWorkflows.getWorkflow(workflowId);
      const rawSessionId =
        (typeof body.sessionId === 'string' ? body.sessionId.trim() : '') ||
        readHeaderSessionId();
      const sessionId = assertSessionOwnsWorkflow(
        rawSessionId,
        workflow.workspacePath,
      );

      const rawPatches = Array.isArray(body.patches) ? body.patches : [];
      const patches: DocAnchorReplacement[] = rawPatches.map(entry => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new ForgeError(
            'VALIDATION_ERROR',
            'Each patch must be an object with relPath, beforeExcerpt, afterExcerpt.',
            400,
          );
        }
        const rec = entry as Record<string, unknown>;
        if (
          typeof rec.relPath !== 'string' ||
          typeof rec.beforeExcerpt !== 'string' ||
          typeof rec.afterExcerpt !== 'string'
        ) {
          throw new ForgeError(
            'VALIDATION_ERROR',
            'Each patch requires string relPath, beforeExcerpt, and afterExcerpt.',
            400,
          );
        }
        return {
          relPath: rec.relPath,
          beforeExcerpt: rec.beforeExcerpt,
          afterExcerpt: rec.afterExcerpt,
        };
      });

      const approvedBy = parseApprovedBy(body.approvedBy);

      const result = master.specWorkflows.applyRuntimeSpecAmendment({
        workflowId,
        sessionId,
        summary: typeof body.summary === 'string' ? body.summary : '',
        modifiedReqIds: Array.isArray(body.modifiedReqIds)
          ? body.modifiedReqIds.map(String)
          : [],
        addedReqIds: Array.isArray(body.addedReqIds)
          ? body.addedReqIds.map(String)
          : undefined,
        removedReqIds: Array.isArray(body.removedReqIds)
          ? body.removedReqIds.map(String)
          : undefined,
        patches,
        approvedBy,
        triggerQuestionId:
          typeof body.triggerQuestionId === 'string' &&
          body.triggerQuestionId.trim()
            ? body.triggerQuestionId.trim()
            : undefined,
      });
      helpers.sendJson(res, 200, {
        result,
        workflow: master.specWorkflows.getWorkflow(workflowId),
      });
      return true;
    }
    if (method === 'POST' && op === 'rollback') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const workflow = master.specWorkflows.getWorkflow(workflowId);
      const rawSessionId =
        (typeof body.sessionId === 'string' ? body.sessionId.trim() : '') ||
        readHeaderSessionId();
      const sessionId = assertSessionOwnsWorkflow(
        rawSessionId,
        workflow.workspacePath,
      );
      const approvedBy = parseApprovedBy(body.approvedBy);

      const result = master.specWorkflows.rollbackRuntimeSpecAmendment({
        workflowId,
        targetAmendmentId:
          typeof body.targetAmendmentId === 'string' &&
          body.targetAmendmentId.trim()
            ? body.targetAmendmentId.trim()
            : undefined,
        targetRevision:
          typeof body.targetRevision === 'number' &&
          Number.isInteger(body.targetRevision)
            ? body.targetRevision
            : undefined,
        targetSpecRefSha:
          typeof body.targetSpecRefSha === 'string' &&
          body.targetSpecRefSha.trim()
            ? body.targetSpecRefSha.trim()
            : undefined,
        sessionId,
        reason: typeof body.reason === 'string' ? body.reason : undefined,
        approvedBy,
      });
      helpers.sendJson(res, 200, {
        result,
        workflow: master.specWorkflows.getWorkflow(workflowId),
      });
      return true;
    }
  }

  const docAnnMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/doc-annotations(?:\/([^/]+)\/(vote|resolve))?$/.exec(
      path,
    );
  if (docAnnMatch) {
    const sessionId = decodeURIComponent(docAnnMatch[1]!);
    const annId = docAnnMatch[2] ? decodeURIComponent(docAnnMatch[2]) : '';
    const action = docAnnMatch[3] ?? '';
    const detail = master.getSessionDetail(sessionId);
    const ws = detail.session.workspacePath;
    if (!ws) {
      helpers.sendJson(res, 200, {
        annotations: [],
        gate: {
          ok: true,
          openBlockingCount: 0,
          openVetoCount: 0,
          openAdvisoryCount: 0,
          missingConsensusRoles: {},
          blockingIds: [],
        },
      });
      return true;
    }
    if (method === 'GET' && !annId) {
      const fileParam = url.searchParams.get('file') ?? undefined;
      helpers.sendJson(res, 200, listDocAnnotations(ws, fileParam));
      return true;
    }
    if (method === 'POST' && !annId) {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const created = createDocAnnotation(ws, {
        filePath: String(body.filePath ?? ''),
        lineStart:
          typeof body.lineStart === 'number' ? body.lineStart : undefined,
        lineEnd: typeof body.lineEnd === 'number' ? body.lineEnd : undefined,
        sectionHeading:
          typeof body.sectionHeading === 'string'
            ? body.sectionHeading
            : undefined,
        severity: String(body.severity ?? 'blocking') as DocAnnotationSeverity,
        raisedById: String(body.raisedById ?? 'human'),
        raisedByName: String(body.raisedByName ?? 'Reviewer'),
        claim: String(body.claim ?? ''),
        proposedFix:
          typeof body.proposedFix === 'string' ? body.proposedFix : undefined,
        requiredRoles: Array.isArray(body.requiredRoles)
          ? (body.requiredRoles.map(String) as DocAnnotationRole[])
          : undefined,
      });
      helpers.sendJson(res, 201, {annotation: created});
      return true;
    }
    if (method === 'POST' && annId && action === 'vote') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const updated = voteOnDocAnnotation(ws, annId, {
        actorId: 'human',
        actorName: '人类',
        role: 'human',
        stance: String(body.stance ?? 'agree') as DocAnnotationStance,
        note: typeof body.note === 'string' ? body.note : undefined,
      });
      helpers.sendJson(res, 200, {annotation: updated});
      return true;
    }
    if (method === 'POST' && annId && action === 'resolve') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const updated = resolveDocAnnotation(ws, annId, {
        status: String(body.status ?? 'resolved') as
          'resolved' | 'rejected' | 'open',
        resolvedBy: String(body.resolvedBy ?? 'Human Owner'),
        actorRole: String(body.actorRole ?? 'human') as DocAnnotationRole,
        resolutionNote: String(body.resolutionNote ?? ''),
      });
      helpers.sendJson(res, 200, {annotation: updated});
      return true;
    }
  }

  const signalsMatch =
    /^\/api\/v4\/signals(?:\/([^/]+)\/(claim|resolve|dismiss))?$/.exec(path);
  if (signalsMatch) {
    const sigId = signalsMatch[1] ? decodeURIComponent(signalsMatch[1]) : '';
    const action = signalsMatch[2] ?? '';
    if (method === 'GET' && !sigId) {
      helpers.sendJson(res, 200, {
        signals: master.signals.list({
          projectPath: url.searchParams.get('projectPath') ?? undefined,
          status:
            (url.searchParams.get('status') as SignalStatus | null) ??
            undefined,
          entryMode:
            (url.searchParams.get('entryMode') as SignalEntryMode | null) ??
            undefined,
        }),
      });
      return true;
    }
    if (method === 'POST' && !sigId) {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const result = master.signals.ingest({
        source: String(body.source ?? 'human_chat') as SignalSource,
        projectPath: String(body.projectPath ?? ''),
        projectName:
          typeof body.projectName === 'string' ? body.projectName : undefined,
        severity:
          typeof body.severity === 'string'
            ? (body.severity as SignalSeverity)
            : undefined,
        entryMode:
          typeof body.entryMode === 'string'
            ? (body.entryMode as SignalEntryMode)
            : undefined,
        title: String(body.title ?? ''),
        payload:
          body.payload && typeof body.payload === 'object'
            ? (body.payload as Record<string, unknown>)
            : undefined,
        dedupeKey:
          typeof body.dedupeKey === 'string' ? body.dedupeKey : undefined,
      });
      helpers.sendJson(res, result.deduplicated ? 200 : 201, result);
      return true;
    }
    if (method === 'POST' && sigId && action === 'claim') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      helpers.sendJson(res, 200, {
        signal: master.signals.claim(
          sigId,
          String(body.claimedBy ?? 'chief-supervisor'),
        ),
      });
      return true;
    }
    if (
      method === 'POST' &&
      sigId &&
      (action === 'resolve' || action === 'dismiss')
    ) {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      helpers.sendJson(res, 200, {
        signal: master.signals.setStatus(
          sigId,
          action === 'resolve' ? 'resolved' : 'dismissed',
          typeof body.note === 'string' ? body.note : undefined,
        ),
      });
      return true;
    }
  }

  const brownfieldMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/brownfield-onboard$/.exec(path);
  if (method === 'POST' && brownfieldMatch) {
    const sessionId = decodeURIComponent(brownfieldMatch[1]!);
    const detail = master.getSessionDetail(sessionId);
    const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
    const report = runBrownfieldOnboarding(detail.session.workspacePath, {
      writeDrafts: body.writeDrafts !== false,
    });
    helpers.sendJson(res, 200, report);
    return true;
  }

  const decisionPacketMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/decision-packets(?:\/([^/]+)\/resolve)?$/.exec(
      path,
    );
  if (decisionPacketMatch) {
    const sessionId = decodeURIComponent(decisionPacketMatch[1]!);
    const decId = decisionPacketMatch[2]
      ? decodeURIComponent(decisionPacketMatch[2])
      : '';
    const detail = master.getSessionDetail(sessionId);
    if (method === 'GET' && !decId) {
      helpers.sendJson(res, 200, {
        packets: master.decisionPackets.list(detail.session.workspacePath),
      });
      return true;
    }
    if (method === 'POST' && !decId) {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const packet = master.decisionPackets.create({
        projectPath: detail.session.workspacePath,
        title: String(body.title ?? ''),
        background: String(body.background ?? ''),
        scope: String(body.scope ?? detail.session.title),
        recommendedOption: String(body.recommendedOption ?? ''),
        alternatives: Array.isArray(body.alternatives)
          ? (body.alternatives as {
              id: string;
              label: string;
              tradeoff: string;
            }[])
          : [],
        safeDefaultAction: String(body.safeDefaultAction ?? ''),
        slaMs: typeof body.slaMs === 'number' ? body.slaMs : undefined,
      });
      helpers.sendJson(res, 201, {packet});
      return true;
    }
    if (method === 'POST' && decId) {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const packet = master.decisionPackets.resolve(decId, {
        chosenOption: String(body.chosenOption ?? ''),
        resolvedBy: String(body.resolvedBy ?? 'human'),
      });
      helpers.sendJson(res, 200, {packet});
      return true;
    }
  }

  const wipStatusMatch = /^\/api\/v4\/sessions\/([^/]+)\/wip-status$/.exec(
    path,
  );
  if (method === 'GET' && wipStatusMatch) {
    const sessionId = decodeURIComponent(wipStatusMatch[1]!);
    const detail = master.getSessionDetail(sessionId);
    const ws = detail.session.workspacePath;
    const threads = listUnifiedThreads(master.getStore(), master, sessionId);
    const pendingPackets = master.decisionPackets.list(ws);
    const wip = evaluateProjectWip({
      projectKey: ws,
      items: threads.map(th => ({
        id: th.threadId,
        projectKey: ws,
        title: th.title,
        status: th.status,
        updatedAt: th.updatedAt,
      })),
      pendingDecisions: pendingPackets
        .filter(p => p.status !== 'resolved')
        .map(p => ({stale: p.status === 'stale'})),
    });
    const zeroHeldGate = evaluateVerificationEvidenceForCompletion({
      ok: true,
      probeCount: 1,
      allProbesExitedZero: true,
      writeIsolationPassed: true,
    });
    helpers.sendJson(res, 200, {wip, zeroHeldGate});
    return true;
  }

  const lineageMatch = /^\/api\/v4\/sessions\/([^/]+)\/ownership-lineage$/.exec(
    path,
  );
  if (method === 'GET' && lineageMatch) {
    const sessionId = decodeURIComponent(lineageMatch[1]!);
    const detail = master.getSessionDetail(sessionId);
    const cards = await master.runAcceptance.list(sessionId).catch(() => []);
    const lineage = await buildOwnershipLineage({
      workspacePath: detail.session.workspacePath,
      signals: master.signals,
      decisions: master.decisionPackets,
      evidenceIds: cards
        .map(c => c.evidence?.id)
        .filter((id): id is string => Boolean(id)),
    });
    helpers.sendJson(res, 200, lineage);
    return true;
  }

  const calibrateMatch =
    /^\/api\/v4\/bots\/([^/]+)\/calibrate-preference$/.exec(path);
  if (method === 'POST' && calibrateMatch) {
    const botId = decodeURIComponent(calibrateMatch[1]!);
    const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
    const record = calibrateBotPreference({
      botDirectory: master.botWorkspaces.botDirectory(botId),
      botId,
      mode: body.mode === 'rating_1_4' ? 'rating_1_4' : 'ab_choice',
      prompt: String(body.prompt ?? ''),
      chosenLabel: String(body.chosenLabel ?? ''),
      rating: typeof body.rating === 'number' ? body.rating : undefined,
      distilledRule: String(body.distilledRule ?? ''),
      projectWorkspacePath:
        typeof body.projectWorkspacePath === 'string'
          ? body.projectWorkspacePath
          : undefined,
    });
    helpers.sendJson(res, 201, {calibration: record});
    return true;
  }

  if (path === '/api/v4/verification/sinks') {
    if (method === 'GET') {
      helpers.sendJson(res, 200, master.loopbackSinks.status());
      return true;
    }
    if (method === 'POST') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const action = String(body.action ?? 'status');
      if (action === 'start') {
        const status = await master.loopbackSinks.start();
        helpers.sendJson(res, 200, {status});
        return true;
      }
      if (action === 'stop') {
        const status = await master.loopbackSinks.stop();
        helpers.sendJson(res, 200, {status});
        return true;
      }
      if (action === 'set-fault') {
        const status = master.loopbackSinks.setFaultMode(
          String(body.faultMode ?? 'none') as LoopbackFaultMode,
          typeof body.delayMs === 'number' ? body.delayMs : undefined,
        );
        helpers.sendJson(res, 200, {status});
        return true;
      }
      if (action === 'clear') {
        helpers.sendJson(res, 200, {
          status: master.loopbackSinks.clearCaptures(),
        });
        return true;
      }
      if (action === 'self-test') {
        const result = await master.loopbackSinks.runSelfTestTraffic();
        helpers.sendJson(res, 200, result);
        return true;
      }
      helpers.sendJson(res, 200, {status: master.loopbackSinks.status()});
      return true;
    }
  }

  const regressionLoopMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/verification\/regression-loop$/.exec(path);
  if (regressionLoopMatch) {
    const sessionId = decodeURIComponent(regressionLoopMatch[1]!);
    const detail = master.getSessionDetail(sessionId);
    const ws = detail.session.workspacePath;
    if (method === 'GET') {
      helpers.sendJson(
        res,
        200,
        master.regressionLoop.computeRegretFreeMetrics(ws),
      );
      return true;
    }
    if (method === 'POST') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const action = String(body.action ?? 'record-regression');
      if (action === 'record-delivery') {
        const delivery = master.regressionLoop.recordMergedDelivery({
          projectPath: ws,
          changeId: String(body.changeId ?? 'workspace-main'),
          commitSha: String(body.commitSha ?? 'HEAD'),
          reqIds: Array.isArray(body.reqIds) ? body.reqIds.map(String) : [],
          evidenceId: String(body.evidenceId ?? 'EV-manual'),
          riskLevel: String(body.riskLevel ?? 'Low') as ObjectiveRiskGrade,
        });
        helpers.sendJson(res, 201, {delivery});
        return true;
      }
      if (action === 'grade-risk') {
        const report = gradeObjectiveChangeRisk({
          touchedFiles: Array.isArray(body.touchedFiles)
            ? body.touchedFiles.map(String)
            : [],
          hasSchemaOrMigration: Boolean(body.hasSchemaOrMigration),
          hasNewExternalDependency: Boolean(body.hasNewExternalDependency),
          liveProbeCoverageRatio:
            typeof body.liveProbeCoverageRatio === 'number'
              ? body.liveProbeCoverageRatio
              : 1,
          allProbesPassed: body.allProbesPassed !== false,
        });
        helpers.sendJson(res, 200, {risk: report});
        return true;
      }
      const regression = master.regressionLoop.recordPostMergeRegression({
        projectPath: ws,
        symptom: String(body.symptom ?? ''),
        reproductionCommand: String(body.reproductionCommand ?? 'npm test'),
        suspectCommitSha:
          typeof body.suspectCommitSha === 'string'
            ? body.suspectCommitSha
            : undefined,
        suspectChangeId:
          typeof body.suspectChangeId === 'string'
            ? body.suspectChangeId
            : undefined,
        suspectReqId:
          typeof body.suspectReqId === 'string' ? body.suspectReqId : undefined,
      });
      helpers.sendJson(res, 201, {regression});
      return true;
    }
  }

  const phase2Match =
    /^\/api\/v4\/sessions\/([^/]+)\/phase2\/(tier-b-consistency|invalidation-plan|pr-triage|rewind-checkpoint|capture-checkpoint|checkpoints|restore-scope|reset-breaker)$/.exec(
      path,
    );
  if (phase2Match) {
    const sessionId = decodeURIComponent(phase2Match[1]!);
    const op = phase2Match[2]!;
    const detail = master.getSessionDetail(sessionId);
    const ws = detail.session.workspacePath;
    if (method === 'GET' && op === 'tier-b-consistency') {
      helpers.sendJson(res, 200, runTierBProjectConsistency(ws));
      return true;
    }
    if (method === 'POST' && op === 'invalidation-plan') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      helpers.sendJson(
        res,
        200,
        computeIncrementalInvalidation(
          body as unknown as Parameters<
            typeof computeIncrementalInvalidation
          >[0],
        ),
      );
      return true;
    }
    if (method === 'POST' && op === 'pr-triage') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      helpers.sendJson(
        res,
        200,
        evaluateExternalPrTriage(
          body as unknown as Parameters<typeof evaluateExternalPrTriage>[0],
        ),
      );
      return true;
    }
    if (method === 'GET' && op === 'checkpoints') {
      helpers.sendJson(res, 200, {
        checkpoints: ws ? listExecutionCheckpoints(ws) : [],
      });
      return true;
    }
    if (method === 'POST' && op === 'capture-checkpoint') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const checkpointId = String(
        body.checkpointId ?? `cp-${Date.now().toString(36)}`,
      ).trim();
      const record = await captureExecutionCheckpoint({
        repoPath: ws,
        checkpointId,
        label: typeof body.label === 'string' ? body.label : undefined,
        kind:
          body.kind === 'phase_barrier' || body.kind === 'task'
            ? body.kind
            : 'task',
        taskId: typeof body.taskId === 'string' ? body.taskId : undefined,
        changeId: typeof body.changeId === 'string' ? body.changeId : undefined,
      });
      helpers.sendJson(res, 201, {checkpoint: record});
      return true;
    }
    if (method === 'POST' && op === 'rewind-checkpoint') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const checkpointId =
        typeof body.checkpointId === 'string' ? body.checkpointId.trim() : '';
      const targetSha =
        typeof body.targetSha === 'string' ? body.targetSha.trim() : '';
      if (checkpointId) {
        const existingRecord = getExecutionCheckpoint(ws, checkpointId);
        const result = await rewindExecutionCheckpoint({
          repoPath: ws,
          checkpointId,
          targetSha: targetSha || undefined,
          filePaths: Array.isArray(body.filePaths)
            ? body.filePaths.map(String)
            : undefined,
        });
        const resetTaskIds = resetDownstreamOrchTasksAfterCheckpoint(
          master,
          sessionId,
          existingRecord?.createdAt,
          typeof body.taskId === 'string'
            ? body.taskId
            : existingRecord?.taskId,
        );
        master.publish({
          type: 'checkpoint.rewound',
          sessionId,
          checkpointId: result.checkpointId,
          backupRef: result.backupRef,
          restoredFiles: result.restoredFiles,
          removedFiles: result.removedFiles,
          resetTaskIds,
          rewoundAt: result.rewoundAt,
        });
        publishSessionPlanUpdate(master.getStore(), master.publish, sessionId, {
          journalStore: master.sessionRunner.journalStore,
          workspacePath: ws,
        });
        helpers.sendJson(res, 200, {...result, resetTaskIds});
        return true;
      }
      const result = await rewindPhaseBarrierCheckpoint({
        repoPath: ws,
        targetSha,
      });
      helpers.sendJson(res, 200, result);
      return true;
    }
    if (method === 'POST' && op === 'restore-scope') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const result = await restoreSingleTaskFileScope({
        repoPath: ws,
        targetSha: String(body.targetSha ?? 'HEAD'),
        filePaths: Array.isArray(body.filePaths)
          ? body.filePaths.map(String)
          : [],
      });
      helpers.sendJson(res, 200, result);
      return true;
    }
    if (method === 'POST' && op === 'reset-breaker') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const taskId = String(body.taskId ?? '');
      const expected = String(body.expectedDispatchId ?? '');
      const task = master.orchestration.getTask(taskId);
      const cleared =
        task &&
        master.orchestration.getRun(task.runId)?.sessionId === sessionId &&
        expected
          ? expected.startsWith('DSP-')
            ? master.dispatchOutbox.resetCircuitBreakerByHuman(taskId, expected)
            : master.orchestration.resetCircuitBreakerByHuman(
                sessionId,
                taskId,
                expected,
              )
          : 0;
      helpers.sendJson(res, 200, {cleared});
      return true;
    }
  }

  const phase1TriageMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/phase1\/(triage|grounding|spec-compact|write-cas|adr)$/.exec(
      path,
    );
  if (phase1TriageMatch) {
    const sessionId = decodeURIComponent(phase1TriageMatch[1]!);
    const op = phase1TriageMatch[2]!;
    const detail = master.getSessionDetail(sessionId);
    const ws = detail.session.workspacePath;
    if (method === 'GET' && op === 'grounding') {
      helpers.sendJson(res, 200, runLayer1Grounding(ws));
      return true;
    }
    if (method === 'POST' && op === 'triage') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      helpers.sendJson(
        res,
        200,
        classifyBlastRadius({
          requestText: String(body.requestText ?? ''),
          touchedFilesEstimate:
            typeof body.touchedFilesEstimate === 'number'
              ? body.touchedFilesEstimate
              : undefined,
          touchesInterfaceOrSchema: Boolean(body.touchesInterfaceOrSchema),
          touchesAuthSecurityOrBilling: Boolean(
            body.touchesAuthSecurityOrBilling,
          ),
          introducesNewDependency: Boolean(body.introducesNewDependency),
          touchesUiFlow: Boolean(body.touchesUiFlow),
          isGreenfield: Boolean(body.isGreenfield),
        }),
      );
      return true;
    }
    if (method === 'POST' && op === 'spec-compact') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      helpers.sendJson(
        res,
        200,
        compactAndArchiveSpecChange({
          workspacePath: ws,
          changeId: String(body.changeId ?? ''),
        }),
      );
      return true;
    }
    if (method === 'POST' && op === 'write-cas') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const rel = String(body.relPath ?? '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
      if (!rel || rel.includes('..')) {
        helpers.sendJson(res, 400, {error: 'Invalid spec relative path.'});
        return true;
      }
      const dryRun = Boolean(body.dryRun);
      const content = String(body.content ?? '');
      if (dryRun) {
        helpers.sendJson(
          res,
          200,
          validateOpenSpecDocumentContent(
            content,
            typeof body.expectedType === 'string'
              ? body.expectedType
              : undefined,
          ),
        );
        return true;
      }
      const saved = writeSpecDocumentWithCas({
        filePath: resolvePath(ws, rel),
        content,
        expectedVersion:
          typeof body.expectedVersion === 'string'
            ? body.expectedVersion
            : undefined,
        expectedType:
          typeof body.expectedType === 'string' ? body.expectedType : undefined,
      });
      helpers.sendJson(res, 200, saved);
      return true;
    }
    if (method === 'POST' && op === 'adr') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const file = appendImmutableAdr({
        workspacePath: ws,
        adrId: String(body.adrId ?? `ADR-${Date.now().toString(36)}`),
        title: String(body.title ?? ''),
        decidedBy: String(body.decidedBy ?? 'human'),
        decision: String(body.decision ?? ''),
        rationale: String(body.rationale ?? ''),
        rejectedAlternative:
          typeof body.rejectedAlternative === 'string'
            ? body.rejectedAlternative
            : undefined,
      });
      helpers.sendJson(res, 201, {file});
      return true;
    }
  }

  const execFlowMatch = /^\/api\/v4\/sessions\/([^/]+)\/execution-flow$/.exec(
    path,
  );
  if (execFlowMatch && method === 'GET') {
    const sessionId = decodeURIComponent(execFlowMatch[1]!);
    const detail = master.getSessionDetail(sessionId);
    const ws = detail.session.workspacePath;
    if (!ws) {
      helpers.sendJson(res, 200, {
        sessionId,
        changeId: null,
        parsedTasksMd: null,
        plan: null,
        ledger: null,
        checkpoints: [],
        executionGroups: [],
      });
      return true;
    }
    const watcher = ensureSpecWorkspaceWatcher(master, sessionId, ws);
    const plan = projectSessionPlan(master.getStore(), sessionId, {
      journalStore: master.sessionRunner.journalStore,
      workspacePath: ws,
    });
    const loadedLedger = loadWorkspaceExecutionLedger(ws);
    const changeId =
      url.searchParams.get('changeId')?.trim() ||
      plan.changeId ||
      loadedLedger?.ledger.changeId ||
      availableChanges(ws)[0] ||
      null;
    const parsedTasksMd = changeId
      ? watcher.getLatestParsedTasks(changeId)
      : null;
    const checkpoints = listExecutionCheckpoints(ws);
    let executionGroups: {
      readonly id: string;
      readonly taskIds: readonly string[];
      readonly ownerBotId: string;
      readonly threadId: string | null;
      readonly worktreePath: string | null;
      readonly status: string;
      readonly cardStates: readonly {
        readonly taskId: string;
        readonly checkpointId: string | null;
        readonly commitSha: string | null;
        readonly status: string;
        readonly error: string | null;
      }[];
    }[] = [];
    try {
      executionGroups = master.orchestration
        .listRuns(sessionId)
        .flatMap(run => master.orchestration.listExecutionGroups(run.id))
        .map(group => ({
          id: group.id,
          taskIds: group.taskIds,
          ownerBotId: group.ownerBotId,
          threadId: group.threadId,
          worktreePath: group.worktreePath,
          status: group.status,
          cardStates: group.cardStates.map(card => ({
            taskId: card.taskId,
            checkpointId: card.checkpointId,
            commitSha: card.commitSha,
            status: card.status,
            error: card.error ?? null,
          })),
        }));
    } catch {
      executionGroups = [];
    }
    helpers.sendJson(res, 200, {
      sessionId,
      changeId,
      parsedTasksMd,
      plan,
      ledger: loadedLedger?.ledger ?? null,
      checkpoints,
      executionGroups,
    });
    return true;
  }

  const execLedgerMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/execution-ledger$/.exec(path);
  if (execLedgerMatch && method === 'GET') {
    const sessionId = decodeURIComponent(execLedgerMatch[1]!);
    const detail = master.getSessionDetail(sessionId);
    const ws = detail.session.workspacePath;
    if (!ws) {
      helpers.sendJson(res, 200, {relPath: null, ledger: null});
      return true;
    }
    const loaded = loadWorkspaceExecutionLedger(ws);
    helpers.sendJson(res, 200, loaded ?? {relPath: null, ledger: null});
    return true;
  }

  const mockProtoPreviewMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/mock-prototype\/preview$/.exec(path);
  if (mockProtoPreviewMatch && method === 'GET') {
    const sessionId = decodeURIComponent(mockProtoPreviewMatch[1]!);
    const detail = master.getSessionDetail(sessionId);
    const scenarioParam = (
      url.searchParams.get('scenario') ?? 'normal'
    ).trim() as MockApiScenarioId;
    const changeParam = url.searchParams.get('changeId')?.trim() || undefined;
    const artifact = buildUiMockPrototype(
      detail.session.workspacePath,
      changeParam,
      scenarioParam,
      {previewOnly: true},
    );
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(artifact.html);
    return true;
  }

  const mockProtoApproveMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/mock-prototype\/approve$/.exec(path);
  if (mockProtoApproveMatch && method === 'POST') {
    const sessionId = decodeURIComponent(mockProtoApproveMatch[1]!);
    const detail = master.getSessionDetail(sessionId);
    const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
    const rawStatus =
      typeof body.status === 'string' ? body.status.trim() : 'approved';
    const status: VisualPrototypeStatus =
      rawStatus === 'in_review' ||
      rawStatus === 'drafting' ||
      rawStatus === 'approved'
        ? rawStatus
        : 'approved';
    const stage = saveVisualPrototypeState(
      detail.session.workspacePath,
      typeof body.changeId === 'string' ? body.changeId : undefined,
      {
        status,
        ...(typeof body.summary === 'string' ? {summary: body.summary} : {}),
      },
    );
    helpers.sendJson(res, 200, {stage});
    return true;
  }

  const mockProtoMatch = /^\/api\/v4\/sessions\/([^/]+)\/mock-prototype$/.exec(
    path,
  );
  if (mockProtoMatch && (method === 'GET' || method === 'POST')) {
    const sessionId = decodeURIComponent(mockProtoMatch[1]!);
    const detail = master.getSessionDetail(sessionId);
    const body =
      method === 'POST'
        ? ((await helpers.readJsonBody(req)) as Record<string, unknown>)
        : {};
    const artifact = buildUiMockPrototype(
      detail.session.workspacePath,
      typeof body.changeId === 'string' ? body.changeId : undefined,
      (typeof body.scenario === 'string'
        ? body.scenario
        : 'normal') as MockApiScenarioId,
      {previewOnly: method === 'GET'},
    );
    helpers.sendJson(res, 200, artifact);
    return true;
  }

  const acceptanceDigestMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/acceptance-digest(?:\/(run-probe|image|history|continue))?$/.exec(
      path,
    );
  if (acceptanceDigestMatch) {
    const sessionId = decodeURIComponent(acceptanceDigestMatch[1]!);
    const subAction = acceptanceDigestMatch[2] ?? '';
    const ws = master.getStore().v4.getSessionOrThrow(sessionId).workspacePath;
    if (!ws) {
      helpers.sendJson(res, 404, {
        error: 'Workspace path is unavailable for this session.',
      });
      return true;
    }
    const archiveDir = join(realpathSync(master.dataDir), 'acceptance-history');
    const archive = (changeId: string | null) => {
      const digest = createHash('sha256')
        .update(JSON.stringify([sessionId, ws, changeId]))
        .digest('hex');
      const file = join(archiveDir, digest + '.json');
      if (!existsSync(file) || realpathSync(file) !== file) return;
      const stat = lstatSync(file);
      if (stat.isFile() && stat.nlink === 1 && stat.size <= 4 * 1024 * 1024)
        return file;
    };
    if (method === 'POST' && subAction === 'continue') {
      const body = asRecord(await helpers.readJsonBody(req));
      const result = master.collab.continueVerification(
        sessionId,
        reqString(body, 'changeId', 200),
        reqString(body, 'taskId', 200),
        reqString(body, 'channelId', 200),
      );
      helpers.sendJson(res, 200, result);
      return true;
    }
    if (method === 'GET' && subAction === 'history') {
      if (url.searchParams.get('index') === '1') {
        const changes = existsSync(archiveDir)
          ? [null, ...availableChanges(ws)].filter(id => archive(id))
          : [];
        helpers.sendJson(res, 200, {changes});
        return true;
      }
      const file = archive(url.searchParams.get('changeId'));
      if (!file) {
        helpers.sendJson(res, 404, {error: 'Run archive unavailable.'});
        return true;
      }
      const runs: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (
        !Array.isArray(runs) ||
        !runs.every(
          (r: ArchivedProjectRun) =>
            r &&
            typeof r.title === 'string' &&
            typeof r.text === 'string' &&
            typeof r.source === 'string' &&
            typeof r.startedAt === 'string' &&
            Number.isFinite(Date.parse(r.startedAt)),
        )
      ) {
        helpers.sendJson(res, 422, {error: 'Invalid run archive.'});
        return true;
      }
      const includeNoise = url.searchParams.get('includeNoise') === '1';
      const filteredRuns = includeNoise
        ? runs
        : filterHighSignalArchivedRuns(runs);
      helpers.sendJson(res, 200, {runs: filteredRuns});
      return true;
    }
    if (method === 'GET' && !subAction) {
      const digest = await buildAcceptanceDigest(
        ws,
        url.searchParams.get('changeId'),
        master.getSessionDetail(sessionId).pins,
      );
      helpers.sendJson(res, 200, {
        ...digest,
        hasRunArchive: !!archive(digest.changeId),
      });
      return true;
    }
    if (method === 'GET' && subAction === 'image') {
      const rel = url.searchParams.get('path') ?? '';
      const resolvedImg = resolveWorkspaceVisualArtifactPath(ws, rel);
      if (!resolvedImg) {
        helpers.sendJson(res, 404, {error: 'Visual artifact not found.'});
        return true;
      }
      if (url.searchParams.get('raw') === '1') {
        res.writeHead(200, {
          'Content-Type': resolvedImg.mimeType,
          'Cache-Control': 'no-store',
        });
        await pipeline(createReadStream(resolvedImg.absPath), res);
        return true;
      }
      const base64 = readFileSync(resolvedImg.absPath).toString('base64');
      helpers.sendJson(res, 200, {
        base64,
        mediaType: resolvedImg.mimeType,
      });
      return true;
    }
    if (method === 'POST' && subAction === 'run-probe') {
      const body = (await helpers.readJsonBody(req)) as Record<string, unknown>;
      const probeId = String(body.probeId ?? '').trim();
      const result = await runLiveAcceptanceProbe(ws, probeId);
      helpers.sendJson(res, 200, {result});
      return true;
    }
  }

  const acceptanceMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/quality-acceptance(?:\/([^/]+)\/(test\.md|evidence\.md|report\.json|\d{1,2}))?$/.exec(
      path,
    );
  if (method === 'GET' && acceptanceMatch) {
    const sessionId = decodeURIComponent(acceptanceMatch[1]!);
    const target = acceptanceMatch[2] && decodeURIComponent(acceptanceMatch[2]);
    const selector = acceptanceMatch[3];
    if (!target) {
      const store = master.getStore();
      const session =
        url.searchParams.get('usage') === '1' && store.v4.getSession(sessionId);
      const project = session && projectDirectoryIdentity(store, session);
      helpers.sendJson(res, 200, {
        ...(project
          ? {
              usage: {
                rows: nativeUsage(store.db, project.root),
                limits: resourceLimit(),
              },
            }
          : {}),
        cards: await master.runAcceptance.list(sessionId),
        requests: master.runAcceptance.recoveryRequests(sessionId),
      });
    } else if (selector === 'test.md' || selector === 'evidence.md') {
      helpers.sendJson(res, 200, {
        content: master.runAcceptance.readDocument(sessionId, target, selector),
      });
    } else if (selector === 'report.json') {
      helpers.sendJson(
        res,
        200,
        master.runAcceptance.readReport(sessionId, target),
      );
    } else {
      const {file, bytes} = master.runAcceptance.readFile(
        sessionId,
        target,
        Number(selector),
      );
      helpers.sendJson(res, 200, {
        mediaType: file.mediaType,
        base64: Buffer.from(bytes).toString('base64'),
      });
    }
    return true;
  }

  const operatorReopenMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/swarm\/threads\/([^/]+)\/operator-reopen$/.exec(
      path,
    );
  if (method === 'POST' && operatorReopenMatch) {
    const sessionId = decodeURIComponent(operatorReopenMatch[1]!);
    const threadId = decodeURIComponent(operatorReopenMatch[2]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 400)
        : 'Operator authorized reopen of integrated frozen task';
    const store = master.getStore();
    const row = store.db
      .prepare(
        `SELECT t.id, t.status, t.operation, t.bot_id, c.id AS cp_event_id, c.data_json
         FROM chief_threads t
         JOIN chief_thread_events c ON c.thread_id = t.id
         WHERE t.session_id=? AND t.source_session_id=? AND t.id=? AND t.bot_id='core-builder' AND c.kind='frozen-integration'
         ORDER BY c.id DESC LIMIT 1`,
      )
      .get(sessionId, sessionId, threadId) as
      | {
          id: string;
          status: string;
          operation: string | null;
          bot_id: string;
          cp_event_id: number;
          data_json: string;
        }
      | undefined;
    if (!row) {
      throw new ForgeError(
        'NOT_FOUND',
        '未找到可重开的已集成冻结任务线程。',
        404,
      );
    }
    if (
      row.operation ||
      row.status === 'running' ||
      row.status === 'starting'
    ) {
      throw new ForgeError('CONFLICT', '线程正在运行中，无法重开。', 409);
    }
    const cp = JSON.parse(String(row.data_json)) as {
      commit: string;
      code: string;
      taskId: string;
    };
    const evidenceId = 'op-reopen-' + randomUUID().slice(0, 12);
    const createdAt = new Date().toISOString();
    store.db
      .prepare(
        `INSERT INTO chief_thread_events (thread_id, kind, data_json, created_at)
         VALUES (?, 'operator-reopen', ?, ?)`,
      )
      .run(
        threadId,
        JSON.stringify({
          evidenceId,
          previousCommit: cp.commit,
          taskId: cp.taskId,
          code: cp.code,
          reason,
          approvedBy: 'operator',
          createdAt,
        }),
        createdAt,
      );
    helpers.sendJson(res, 200, {
      ok: true,
      threadId,
      code: cp.code,
      previousCommit: cp.commit,
      evidenceId,
      reason,
    });
    return true;
  }

  const certifyCandidateMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/swarm\/threads\/([^/]+)\/candidate\/certify$/.exec(
      path,
    );
  if (method === 'POST' && certifyCandidateMatch) {
    const body = asRecord(await helpers.readJsonBody(req));
    if (
      Object.keys(body).length !== 1 ||
      typeof body.commit !== 'string' ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(body.commit)
    )
      throw new ForgeError(
        'VALIDATION_ERROR',
        '审核请求只接受候选 Git 提交。厂商与门禁必须来自运行时。',
        400,
      );
    const verdict = await master.certifyCandidate(
      decodeURIComponent(certifyCandidateMatch[1]!),
      decodeURIComponent(certifyCandidateMatch[2]!),
      body.commit,
    );
    helpers.sendJson(res, verdict.payload.certified ? 200 : 422, verdict);
    return true;
  }
  const scopedCandidateMatch =
    /^\/api\/v4\/sessions\/([^/]+)\/swarm\/threads\/([^/]+)\/candidate$/.exec(
      path,
    );
  if (method === 'GET' && scopedCandidateMatch) {
    const sessionId = decodeURIComponent(scopedCandidateMatch[1]!);
    const threadId = decodeURIComponent(scopedCandidateMatch[2]!);
    const rawOffset = url.searchParams.get('offset') ?? '0';
    if (!/^\d{1,7}$/.test(rawOffset)) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Invalid candidate diff offset',
        400,
      );
    }
    helpers.sendJson(
      res,
      200,
      await master.getScopedCandidateReview(sessionId, threadId, {
        requestedCommit: url.searchParams.get('commit') ?? undefined,
        requestedFile: url.searchParams.get('file') ?? undefined,
        offset: Number(rawOffset),
      }),
    );
    return true;
  }

  /* ------------------------------------------------------------------------ */
  /* Unified Live Threads & Real-Time Thread Streams                          */
  /* ------------------------------------------------------------------------ */
  if (method === 'GET' && path === '/api/v4/threads') {
    const sessionId = url.searchParams.get('sessionId') ?? undefined;
    helpers.sendJson(res, 200, {
      threads: listUnifiedThreads(master.getStore(), master, sessionId),
    });
    return true;
  }

  const threadHistory =
    /^\/api\/v4\/sessions\/([^/]+)\/threads\/([^/]+)\/messages\/([^/]+)\/(rewind|fork)$/.exec(
      path,
    );
  if (method === 'POST' && threadHistory) {
    const body = asRecord(await helpers.readJsonBody(req));
    const [, sid, tid, mid, action] = threadHistory;
    const result = await changeThreadMessageHistory(master, {
      sessionId: decodeURIComponent(sid!),
      threadId: decodeURIComponent(tid!),
      anchor: decodeURIComponent(mid!),
      action: action as 'fork' | 'rewind',
      expectedLastPostId:
        action === 'rewind'
          ? reqString(body, 'expectedLastPostId', 240)
          : undefined,
      requestId:
        body.requestId === undefined
          ? undefined
          : reqString(body, 'requestId', 80),
    });
    helpers.sendJson(res, 200, {
      ...result,
      detail: master.getSessionDetail(result.sessionId),
    });
    return true;
  }
  const threadEventsMatch = /^\/api\/v4\/threads\/([^/]+)\/events$/.exec(path);
  if (method === 'GET' && threadEventsMatch) {
    const threadId = decodeURIComponent(threadEventsMatch[1]!);
    const result = getUnifiedThreadEvents(master.getStore(), master, threadId);
    if (!result) {
      throw new ForgeError('NOT_FOUND', `Unknown thread: ${threadId}`, 404);
    }
    helpers.sendJson(res, 200, result);
    return true;
  }

  const threadDecisionResolveMatch =
    /^\/api\/v4\/threads\/([^/]+)\/decisions\/([^/]+)\/resolve$/.exec(path);
  if (method === 'POST' && threadDecisionResolveMatch) {
    const threadId = decodeURIComponent(threadDecisionResolveMatch[1]!);
    const decisionId = decodeURIComponent(threadDecisionResolveMatch[2]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const chosenOptionId = optString(body, 'chosenOptionId', '', 120).trim();
    if (!chosenOptionId) {
      throw new ForgeError('VALIDATION_ERROR', 'Missing chosenOptionId', 400);
    }
    const rationale =
      optString(body, 'rationale', '', 1000).trim() || undefined;
    const senderKindRaw = optString(body, 'senderKind', 'human', 16);
    const senderKind: 'human' | 'bot' =
      senderKindRaw === 'bot' ? 'bot' : 'human';
    const senderName =
      optString(body, 'senderName', '', 120).trim() ||
      (senderKind === 'bot' ? '管家' : '你');
    const composerRun = parseComposerRun(body.composerRun);
    const lang = resolveRequestLanguage(req, body) ?? 'zh-CN';
    const store = master.getStore();
    const chiefThread = getChiefThread(store, threadId);
    if (!chiefThread) {
      throw new ForgeError('NOT_FOUND', 'Thread not found', 404);
    }
    const eventRow = store.db
      .prepare(
        `SELECT id, data_json FROM chief_thread_events
         WHERE thread_id=? AND kind='decision-card'
           AND json_extract(data_json, '$.decisionId')=?
         ORDER BY id DESC LIMIT 1`,
      )
      .get(threadId, decisionId) as
      {id?: number; data_json?: string} | undefined;
    if (!eventRow?.id || !eventRow.data_json) {
      throw new ForgeError(
        'NOT_FOUND',
        '找不到该线程对应的待拍板问题卡片。',
        404,
      );
    }
    const cardData = JSON.parse(String(eventRow.data_json)) as Record<
      string,
      unknown
    >;
    if (cardData.status === 'decided') {
      throw new ForgeError('CONFLICT', '该问题卡片已完成拍板。', 409);
    }
    const options = Array.isArray(cardData.options)
      ? (cardData.options as Array<{id?: string; label?: string}>)
      : [];
    const chosenOption = options.find(opt => opt?.id === chosenOptionId);
    if (!chosenOption) {
      throw new ForgeError('VALIDATION_ERROR', '无效的决策选项。', 400);
    }
    const chosenOptionLabel = String(chosenOption.label || chosenOptionId);
    const decidedBy = senderKind === 'bot' ? `Bot · ${senderName}` : senderName;
    const ts = new Date().toISOString();
    const updatedCard = {
      ...cardData,
      status: 'decided',
      chosenOptionId,
      chosenOptionLabel,
      ...(rationale ? {rationale} : {}),
      decidedBy,
      senderKind,
      senderName,
      decidedAt: ts,
    };
    store.db
      .prepare('UPDATE chief_thread_events SET data_json=? WHERE id=?')
      .run(JSON.stringify(updatedCard), Number(eventRow.id));
    try {
      store.db
        .prepare(
          `UPDATE v4_decision_items
           SET status='decided', chosen_option_id=?, rationale=?, decided_by=?,
               revision=revision+1, updated_at=?
           WHERE id=?`,
        )
        .run(chosenOptionId, rationale ?? null, decidedBy, ts, decisionId);
    } catch {
      // Optional mirror row may not exist for legacy threads.
    }

    const sourceSessionId =
      chiefThread.sourceSessionId || chiefThread.sessionId;
    const sourcePostId =
      chiefThread.sourcePostId ||
      (
        store.db
          .prepare(
            "SELECT id FROM v4_collab_posts WHERE session_id=? AND author_kind='human' ORDER BY rowid DESC LIMIT 1",
          )
          .get(sourceSessionId) as {id?: string} | undefined
      )?.id ||
      `decision-${decisionId}`;

    const continuationInstruction = [
      `针对你刚才提出的问题「${String(cardData.question || '')}」，已由 ${decidedBy} 拍板：`,
      `- 选定方案：${chosenOptionLabel}（${chosenOptionId}）`,
      ...(rationale ? [`- 决策理由：${rationale}`] : []),
      '请立即按照已选定方案继续执行：调用真实工具完成必要的代码修改/检查，运行项目真实测试命令验证通过后给出简洁交付总结。',
    ].join('\n');

    const result = await master.chiefTools.execute(
      'thread_steer',
      {
        threadId,
        action: 'continue',
        instruction: continuationInstruction,
        senderKind,
        senderName,
      },
      {
        composerRun,
        sourceSessionId,
        sourcePostId,
        channelId:
          chiefThread.channelId ||
          master.collab.getPrimaryChannelId(sourceSessionId),
        language: lang,
        readOnly: false,
        authorizedRepoIds: chiefThread.repoId ? [chiefThread.repoId] : [],
        botId: chiefThread.botId,
        callId: `decision-resolve-${decisionId}-${Date.now()}`,
      },
    );
    helpers.sendJson(res, 200, {
      decision: updatedCard,
      thread: getUnifiedThread(store, master, threadId),
      result,
    });
    return true;
  }

  const threadPermissionMatch =
    /^\/api\/v4\/threads\/([^/]+)\/permission-mode$/.exec(path);
  if (
    threadPermissionMatch &&
    (method === 'PUT' || method === 'PATCH' || method === 'POST')
  ) {
    const threadId = decodeURIComponent(threadPermissionMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req));
    if (!isCliPermissionMode(body.permissionMode)) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Invalid permissionMode value',
        400,
      );
    }
    const outcome = await master.updateThreadPermissionMode(
      threadId,
      body.permissionMode,
    );
    helpers.sendJson(res, 200, {
      threadId,
      permissionMode: body.permissionMode,
      ...outcome,
    });
    return true;
  }

  const threadSteerMatch = /^\/api\/v4\/threads\/([^/]+)\/steer$/.exec(path);
  if (method === 'POST' && threadSteerMatch) {
    const threadId = decodeURIComponent(threadSteerMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const composerRun = parseComposerRun(body.composerRun);
    if (composerRun?.mode === 'local') {
      throw new ForgeError(
        'VALIDATION_ERROR',
        '派发线程需要真实执行回执，请选择 Auto 或 Live。',
        400,
      );
    }
    const lang = resolveRequestLanguage(req, body) ?? 'zh-CN';
    const actionRaw = optString(body, 'action', 'continue', 32);
    if (!['continue', 'pause', 'retry'].includes(actionRaw)) {
      throw new ForgeError('VALIDATION_ERROR', 'Unknown thread action', 400);
    }
    const action = actionRaw === 'pause' ? 'pause' : 'continue';
    const instruction = optString(
      body,
      'instruction',
      action === 'pause' ? '暂停当前线程' : '继续执行并汇报最新状态',
      6000,
    );
    const senderKindRaw = optString(body, 'senderKind', '', 16);
    const senderKind =
      senderKindRaw === 'bot' || senderKindRaw === 'human'
        ? senderKindRaw
        : undefined;
    const senderName = optString(body, 'senderName', '', 120) || undefined;
    const store = master.getStore();
    const chiefThread = getChiefThread(store, threadId);
    if (chiefThread) {
      const sourceSessionId =
        chiefThread.sourceSessionId || chiefThread.sessionId;
      const sourcePostId =
        chiefThread.sourcePostId ||
        (
          store.db
            .prepare(
              "SELECT id FROM v4_collab_posts WHERE session_id=? AND author_kind='human' ORDER BY rowid DESC LIMIT 1",
            )
            .get(sourceSessionId) as {id?: string} | undefined
        )?.id;
      if (!sourcePostId) {
        throw new ForgeError(
          'VALIDATION_ERROR',
          '找不到可用于授权该线程调度的人类消息来源。',
          400,
        );
      }
      const result = await master.chiefTools.execute(
        'thread_steer',
        {
          threadId,
          action,
          instruction,
          ...(senderKind ? {senderKind} : {}),
          ...(senderName ? {senderName} : {}),
        },
        {
          composerRun,
          sourceSessionId,
          sourcePostId,
          channelId:
            chiefThread.channelId ||
            master.collab.getPrimaryChannelId(sourceSessionId),
          language: lang,
          readOnly: false,
          authorizedRepoIds: chiefThread.repoId ? [chiefThread.repoId] : [],
          botId: chiefThread.botId,
          callId: `manual-steer-${threadId}-${Date.now()}`,
        },
      );
      helpers.sendJson(res, 200, {
        thread: getUnifiedThread(store, master, threadId),
        result,
      });
      return true;
    }
    throw new ForgeError('NOT_FOUND', `Unknown thread: ${threadId}`, 404);
  }

  /* ------------------------------------------------------------------------ */
  /* Super-Agent Cross-Workflow Overview, Trust Rules & Single-Executor Twin  */
  /* ------------------------------------------------------------------------ */
  if (method === 'GET' && path === '/api/v4/superagent/overview') {
    const lang = resolveRequestLanguage(req) ?? 'zh-CN';
    helpers.sendJson(res, 200, master.superagent.getOverview(lang));
    return true;
  }

  const twinGetMatch = /^\/api\/v4\/sessions\/([^/]+)\/twin-graph$/.exec(path);
  if (method === 'GET' && twinGetMatch) {
    const sessionId = decodeURIComponent(twinGetMatch[1]!);
    const lang = resolveRequestLanguage(req) ?? 'zh-CN';
    const graph = master.superagent.getTwinGraph(
      sessionId,
      lang,
      url.searchParams.get('threadId') ?? undefined,
    );
    helpers.sendJson(res, 200, {graph});
    return true;
  }

  helpers.sendJson(res, 404, {
    code: 'NOT_FOUND',
    error: `Unknown v4 route: ${method} ${path}`,
    message: `Unknown v4 route: ${method} ${path}`,
  });
  return true;
}
