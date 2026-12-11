import {createHash} from 'node:crypto';
import type {BotManifest} from '../../shared/bot-workspace.ts';
import {ForgeError} from '../../shared/errors.ts';
import {askBotModelChange} from '../providers/native-provider-prompts.ts';
import type {ChiefToolContext} from './chief-tool-contract.ts';

type BotRoute = Pick<BotManifest, 'primaryCli' | 'model' | 'providerRoute'>;

export function botRouteFingerprint(route: BotRoute): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        route.primaryCli,
        route.model,
        route.providerRoute ?? null,
      ]),
    )
    .digest('hex');
}

export function botExecutionModelLabel(route: BotRoute): string {
  return route.providerRoute
    ? `DeepSeek · ${route.providerRoute.model}`
    : `${route.primaryCli} · ${route.model || 'CLI default'}`;
}

export async function confirmBotModelChange(
  source: ChiefToolContext,
  input: {
    readonly target: string;
    readonly current: string;
    readonly proposed: string;
    readonly reason: string;
    readonly stillCurrent: () => boolean;
    readonly saveDefault?: boolean;
  },
): Promise<void> {
  if (input.current === input.proposed) return;
  const en = source.language === 'en';
  if (!source.publishModelApproval)
    throw new ForgeError(
      'POLICY_DENIED',
      'Changing a Bot model requires confirmation in the workbench.',
      403,
    );
  await askBotModelChange(
    source.sourceSessionId,
    en
      ? `Confirm model change for ${input.target}`
      : `确认切换 ${input.target} 的模型`,
    [
      `${input.current} → ${input.proposed}`,
      input.saveDefault
        ? en
          ? 'Save as the Bot’s default for future tasks.'
          : '同意后保存为此 Bot 后续任务的默认模型。'
        : en
          ? 'Apply to this dispatch or thread.'
          : '同意后用于这次派发或此线程。',
      input.reason,
    ]
      .filter(Boolean)
      .join('\n'),
    source.publishModelApproval,
    source.signal,
  );
  source.signal?.throwIfAborted();
  if (!input.stillCurrent())
    throw new ForgeError(
      'CONFLICT',
      en
        ? 'The Bot route changed while approval was pending. Use the latest settings.'
        : '等待确认期间 Bot 的模型配置已改变。请使用最新设置。',
      409,
    );
}
