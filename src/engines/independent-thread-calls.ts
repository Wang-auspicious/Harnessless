import {sha256Canonical} from '../core/canonical-json.ts';
import {scopesOverlap} from '../core/glob-scope.ts';
import {BOT_INBOX_SESSION_ID} from '../shared/bot-chat.ts';
import type {ForgeStore} from '../main/persistence/database.ts';
import {workspacePathKey} from '../main/persistence/workspace-path.ts';
import {getChiefThread} from './chief-thread-tools.ts';
import {
  chiefToolSchemas,
  type ChiefToolContext,
} from './chief-tool-contract.ts';
import type {PendingChiefCall} from './chief-turn-journal.ts';

/** Validate a parallel dispatch batch of thread spawns or thread continuations. */
export function independentThreadCalls(
  raw: unknown[],
  store: ForgeStore,
  ctx: ChiefToolContext,
  sourceText: string,
  step: number,
  completed: ReadonlySet<string | undefined>,
): PendingChiefCall[] {
  if (raw.length < 2 || raw.length > 24 || ctx.readOnly)
    throw Error('并发批次需要 2 至 24 个明确执行指令。');
  const writeRoots = new Set<string>();
  const writeScopesByRoot = new Map<string, string[][]>();
  const batchCallIds = new Set<string>();
  return raw.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw Error('并发操作必须是工具对象。');
    const obj = value as Record<string, unknown>;
    if (
      Object.keys(obj).some(
        key => !['tool', 'args', 'authorization'].includes(key),
      ) ||
      (obj.tool !== 'thread_steer' && obj.tool !== 'thread_spawn') ||
      typeof obj.authorization !== 'string' ||
      !obj.authorization.trim() ||
      !sourceText.includes(obj.authorization)
    )
      throw Error(
        '每个并发操作必须有当前人类消息的原文授权，支持 thread_spawn 或 thread_steer continue。',
      );

    if (obj.tool === 'thread_spawn') {
      const args = chiefToolSchemas.thread_spawn.parse(obj.args);
      if (args.repoId) {
        const repo = store.getRepository(args.repoId);
        if (!repo || !ctx.authorizedRepoIds.includes(repo.id))
          throw Error('批次包含未授权的工程。');
        const root = workspacePathKey(repo.localPath);
        const scope = args.targetFiles ?? [];
        const isEngineeringWrite =
          (!args.threadKind || args.threadKind === 'engineering') &&
          scope.length > 0;
        if (isEngineeringWrite) {
          const priorScopes = writeScopesByRoot.get(root) ?? [];
          if (priorScopes.some(existing => scopesOverlap(existing, scope)))
            throw Error('同一工程存在重叠写入范围的并发创建必须串行。');
          priorScopes.push(scope);
          writeScopesByRoot.set(root, priorScopes);
        }
      }
      const callArgs = obj.args as Record<string, unknown>;
      const callId = sha256Canonical({
        source: ctx.sourcePostId,
        tool: obj.tool,
        args: callArgs,
      });
      if (completed.has(callId) || batchCallIds.has(callId))
        throw Error('批次包含重复或已完成的调用。');
      batchCallIds.add(callId);
      return {
        tool: obj.tool,
        args: callArgs,
        authorization: obj.authorization,
        callId,
        step,
      };
    }

    const args = chiefToolSchemas.thread_steer.parse(obj.args);
    if (args.action !== 'continue') throw Error('仅可并行继续线程。');
    const thread = getChiefThread(store, args.threadId);
    if (!thread) throw Error('批次包含不存在的线程。');
    if (thread.repoId) {
      const repo = store.getRepository(thread.repoId);
      if (!repo || !ctx.authorizedRepoIds.includes(repo.id))
        throw Error('批次包含未授权的工程线程。');
      const root = workspacePathKey(repo.localPath);
      const isEngineeringWrite =
        thread.threadKind === 'engineering' && thread.targetFiles.length > 0;
      if (isEngineeringWrite) {
        if (writeRoots.has(root)) throw Error('同一工程的写入操作必须串行。');
        writeRoots.add(root);
      }
    } else if (
      ctx.sourceSessionId !== BOT_INBOX_SESSION_ID &&
      thread.sessionId !== ctx.sourceSessionId &&
      thread.sourceSessionId !== ctx.sourceSessionId
    ) {
      throw Error('批次包含未授权会话的线程。');
    }

    const callArgs = obj.args as Record<string, unknown>;
    const callId = sha256Canonical({
      source: ctx.sourcePostId,
      tool: obj.tool,
      args: callArgs,
    });
    if (completed.has(callId) || batchCallIds.has(callId))
      throw Error('批次包含重复或已完成的调用。');
    batchCallIds.add(callId);
    return {
      tool: obj.tool,
      args: callArgs,
      authorization: obj.authorization,
      callId,
      step,
    };
  });
}
