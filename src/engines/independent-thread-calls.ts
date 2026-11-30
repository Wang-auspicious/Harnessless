import {sha256Canonical} from '../core/canonical-json.ts';
import type {ForgeStore} from '../store/database.ts';
import {workspacePathKey} from '../store/workspace-path.ts';
import {getChiefThread} from './chief-thread-tools.ts';
import {
  chiefToolSchemas,
  type ChiefToolContext,
} from './chief-tool-contract.ts';
import type {PendingChiefCall} from './chief-turn-journal.ts';

/** Validate the entire cross-project batch before any worker is started. */
export function independentThreadCalls(
  raw: unknown[],
  store: ForgeStore,
  ctx: ChiefToolContext,
  sourceText: string,
  step: number,
  completed: ReadonlySet<string | undefined>,
): PendingChiefCall[] {
  if (raw.length < 2 || raw.length > 4 || ctx.readOnly)
    throw Error('并发批次需要二至四个独立工程的明确执行指令。');
  const roots = new Set<string>();
  return raw.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw Error('并发操作必须是工具对象。');
    const obj = value as Record<string, unknown>;
    if (
      Object.keys(obj).some(
        key => !['tool', 'args', 'authorization'].includes(key),
      ) ||
      obj.tool !== 'thread_steer' ||
      typeof obj.authorization !== 'string' ||
      !obj.authorization.trim() ||
      !sourceText.includes(obj.authorization)
    )
      throw Error(
        '每个并发操作必须有当前人类消息的原文授权，仅支持 thread_steer continue。',
      );
    const args = chiefToolSchemas.thread_steer.parse(obj.args);
    if (args.action !== 'continue') throw Error('仅可并行继续不同工程的线程。');
    const thread = getChiefThread(store, args.threadId);
    const repo = thread && store.getRepository(thread.repoId);
    if (!thread || !repo || !ctx.authorizedRepoIds.includes(repo.id))
      throw Error('批次包含未授权的工程线程。');
    const root = workspacePathKey(repo.localPath);
    if (roots.has(root)) throw Error('同一工程的操作必须串行。');
    roots.add(root);
    const callArgs = obj.args as Record<string, unknown>;
    const callId = sha256Canonical({
      source: ctx.sourcePostId,
      tool: obj.tool,
      args: callArgs,
    });
    if (completed.has(callId)) throw Error('批次包含已完成的调用。');
    return {
      tool: obj.tool,
      args: callArgs,
      authorization: obj.authorization,
      callId,
      step,
    };
  });
}
