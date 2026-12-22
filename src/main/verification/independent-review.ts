import {randomUUID} from 'node:crypto';
import {nativeScope} from '../providers/native-usage.ts';
import type {verifyPlanNode} from './testing/node-acceptance.ts';
import type {BotManifest} from '../../shared/bot-workspace.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {sha256Text, sha256Canonical} from '../core/canonical-json.ts';
import type {
  LocalCliInvokeResult,
  LocalCliInvokeRequest,
} from '../providers/local-cli-discovery.ts';

const verifiedLocalRun = Symbol('verified local run');

export type ExecutionIdentity = {
  botId: string;
  sessionHash?: string;
  workerId: string;
  model: string;
  [verifiedLocalRun]?: true;
};

export function localExecutionIdentity(
  store: ForgeStore,
  sessionId: string,
  repoId: string,
  workerId: string,
  checkpoint: string,
) {
  const sessionHash = sha256Canonical([
    sessionId,
    repoId,
    workerId,
    checkpoint,
  ]);
  if (
    !workerId.startsWith('local-check-') ||
    store.getMeta('local-checkpoint:' + workerId) !== sessionHash
  )
    return;
  return {
    botId: 'local-operator',
    workerId,
    sessionHash,
    model: '',
    [verifiedLocalRun]: true as const,
  };
}
export type ReviewRole = 'qa' | 'critic';
export type ReviewReceipt = {
  role: ReviewRole;
  botId: string;
  cli: string;
  model: string;
  sessionHash: string;
  requestId: string;
  binding: string;
  packetHash: string;
  replyHash: string;
  durationMs: number;
};

export function hasExecutionReceipt(
  executor: ExecutionIdentity | undefined,
): executor is ExecutionIdentity & {sessionHash: string} {
  return Boolean(
    executor?.botId?.trim() &&
    executor.workerId?.trim() &&
    executor.model?.trim() &&
    isSessionHash(executor.sessionHash),
  );
}

function isSessionHash(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function workerExecutionIdentity(
  worker: {
    readonly readOnly: boolean;
    readonly botId: string;
    readonly workerId: string;
    readonly artifact?: {
      readonly commitSha: string;
      readonly builderBotId?: string;
      readonly builderSessionHash?: string;
      readonly builderAttestedModel: string;
      readonly verification?: {readonly exitCode: number | null};
    };
  },
  botId: string,
  candidate: string,
  providerSessionId?: string,
) {
  const artifact = worker?.artifact;
  if (
    !candidate ||
    worker?.readOnly !== false ||
    worker.botId !== botId ||
    artifact?.commitSha !== candidate ||
    (artifact.builderBotId !== undefined && artifact.builderBotId !== botId) ||
    artifact.verification?.exitCode !== 0
  )
    return;
  return {
    botId,
    workerId: worker.workerId,
    model: artifact.builderAttestedModel,
    sessionHash:
      artifact.builderSessionHash ??
      (providerSessionId ? sha256Text(providerSessionId) : undefined),
  };
}

export function verifiedWorker(
  ...args: Parameters<typeof workerExecutionIdentity>
) {
  const identity = workerExecutionIdentity(...args);
  return hasExecutionReceipt(identity) ? identity : undefined;
}

export function reviewerIssue(
  bot: BotManifest,
  role: ReviewRole,
  executor: ExecutionIdentity,
) {
  if (!executor[verifiedLocalRun] && !hasExecutionReceipt(executor))
    return '缺少执行者身份、模型或执行会话回执，节点保持待验。';
  if (!bot?.id?.trim() || bot.kind !== role || bot.id === executor.botId)
    return '验收角色不合法或与执行者相同，禁止自行签收。';
  if (bot.status !== 'enabled') return bot.id + ' 未启用，节点保持待验。';
  if (
    bot.providerRoute ||
    !bot.model.trim() ||
    !['codex', 'pi', 'claude', 'gemini'].includes(bot.primaryCli)
  )
    return bot.id + ' 缺少可隔离的原生 CLI 或模型配置。';
  return null;
}

export function validateReviewer(
  bot: BotManifest,
  role: ReviewRole,
  executor: ExecutionIdentity,
) {
  const issue = reviewerIssue(bot, role, executor);
  if (issue) throw Error(issue);
}

export async function independentRead(input: {
  store: ForgeStore;
  bot: BotManifest;
  role: ReviewRole;
  executor: ExecutionIdentity;
  binding: string;
  packet: string;
  instructions: string;
  signal?: AbortSignal;
  pinnedPi?: true;
  images?: LocalCliInvokeRequest['inputImages'];
  invoke: (req: LocalCliInvokeRequest) => Promise<LocalCliInvokeResult>;
}) {
  const {store, bot, role, executor, binding, packet} = input;
  validateReviewer(bot, role, executor);
  const requestId = randomUUID();
  const reply = await input.invoke({
    cliId: bot.primaryCli,
    model: bot.model,
    thinkingLevel: bot.thinkingLevel,
    signal: input.signal,
    readOnly: true,
    strictToolFree: true,
    enableTools: false,
    inheritExternalMcp: false,
    requireProviderEvidence: true,
    requirePinnedPi: input.pinnedPi,
    systemPrompt:
      (role === 'qa' ? 'Independent QA verifier. ' : 'Independent critic. ') +
      input.instructions,
    userPrompt: packet,
    inputImages: input.images,
    timeoutMs: 120000,
  });
  input.signal?.throwIfAborted();
  const sessionHash =
    reply.isolatedSessionHash ??
    (reply.providerSessionId?.trim()
      ? sha256Text(reply.providerSessionId)
      : '');
  if (
    !reply.ok ||
    reply.timedOut ||
    reply.exitCode !== 0 ||
    reply.cliId !== bot.primaryCli ||
    reply.attestedModel !== bot.model ||
    !reply.text.trim() ||
    reply.toolTraces?.length ||
    !isSessionHash(sessionHash)
  )
    throw Error(bot.id + ' 未取得匹配的原生会话与模型回执，保持待验。');
  const receipt: ReviewReceipt = {
    role,
    botId: bot.id,
    cli: reply.cliId,
    model: reply.attestedModel,
    sessionHash,
    requestId,
    binding,
    packetHash: sha256Text(packet),
    replyHash: sha256Text(reply.text),
    durationMs: reply.durationMs,
  };
  const key = 'independent-review:' + sessionHash;
  store.atomic(() => {
    if (sessionHash === executor.sessionHash || store.getMeta(key))
      throw Error('独立复核禁止复用执行会话或已有验收会话。');
    store.setMeta(key, receipt);
  });
  return {text: reply.text, receipt};
}

export function independentPlanReview({
  store,
  sessionId,
  cwd,
  qa,
  critic,
  getBot,
  invoke,
  signal,
}: {
  store: ForgeStore;
  sessionId: string;
  cwd: string;
  qa: BotManifest;
  critic: BotManifest;
  getBot: (id: string) => BotManifest;
  invoke: (req: LocalCliInvokeRequest) => Promise<LocalCliInvokeResult>;
  signal?: AbortSignal;
}): NonNullable<Parameters<typeof verifyPlanNode>[0]['independently']> {
  return async (
    packet,
    instructions,
    executor,
    binding,
    images,
    citationIssue,
    purpose,
  ) => {
    validateReviewer(qa, 'qa', executor);
    validateReviewer(critic, 'critic', executor);
    if (qa.id === critic.id) throw Error('独立审校和 QA 不能使用相同 Bot。');
    const roles = purpose === 'observation' ? [qa] : [qa, critic];
    const settled = await Promise.allSettled(
      roles.map(async (bot, i) => {
        const review = (instruction: string) =>
          independentRead({
            store: store,
            bot,
            role: i === 0 ? 'qa' : 'critic',
            executor,
            binding,
            images,
            packet,
            instructions: instruction,
            signal,
            invoke: req =>
              nativeScope(
                store.db,
                {
                  role: bot.id,
                  workspace: cwd,
                  session: sessionId,
                  operation: binding,
                },
                () => invoke(req),
              ),
          });
        const result = await review(instructions);
        const correction = citationIssue?.(result.text);
        if (!correction) return result;
        const key = 'node-citation-correction:' + binding + ':' + bot.id;
        const reserved = store.atomic(() => {
          if (store.getMeta(key)) return false;
          store.setMeta(key, result.receipt);
          return true;
        });
        return reserved ? review(instructions + '\n' + correction) : result;
      }),
    );
    const reads = settled.map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    for (const bot of roles) {
      const current = getBot(bot.id);
      if (
        current.status !== 'enabled' ||
        current.model !== bot.model ||
        current.primaryCli !== bot.primaryCli ||
        current.kind !== bot.kind ||
        current.providerRoute
      )
        throw Error('复核期间验收配置变化，请重新验收。');
    }
    return reads;
  };
}

export function validReviewPair(
  store: ForgeStore,
  receipts: readonly ReviewReceipt[] | undefined,
  binding: string,
) {
  if (!Array.isArray(receipts) || receipts.length !== 2 || !binding)
    return false;
  const [qa, critic] = receipts;
  return (
    !!qa &&
    !!critic &&
    qa.role === 'qa' &&
    critic.role === 'critic' &&
    qa.botId !== critic.botId &&
    isSessionHash(qa.sessionHash) &&
    isSessionHash(critic.sessionHash) &&
    qa.sessionHash !== critic.sessionHash &&
    qa.requestId !== critic.requestId &&
    qa.packetHash === critic.packetHash &&
    receipts.every(
      r =>
        r.binding === binding &&
        sha256Canonical(
          store.getMeta('independent-review:' + r.sessionHash) ?? null,
        ) === sha256Canonical(r),
    )
  );
}
