// The sidebar thread lists' shared model: caps, paging memory and auto-unfold memory, so a bot's
// threads stop piling up no matter which bot you expand, and every choice survives a re-render.
import {
  BOT_SIDEBAR_WORKER_CAPS,
  type BotSidebarWorkerSummary,
} from '../../../../../shared/bot-group.ts';
import {visibleWithOverflow} from '../../../../../shared/sidebar-list-overflow.ts';

/** Lines a bot shows before "Show N more", plus one step per expansion the owner took. */
export function botWorkerLineLimit(steps: number): number {
  return (
    BOT_SIDEBAR_WORKER_CAPS.runningShown +
    BOT_SIDEBAR_WORKER_CAPS.finishedShown +
    steps * BOT_SIDEBAR_WORKER_CAPS.step
  );
}

/** The threads a bot lists: the first few, plus the open one wherever it ranks. */
export function capBotWorkerLines(
  workers: readonly BotSidebarWorkerSummary[],
  steps: number,
  openThreadId: string | null | undefined,
): {visible: readonly BotSidebarWorkerSummary[]; hiddenCount: number} {
  return visibleWithOverflow(
    workers,
    botWorkerLineLimit(steps),
    worker => worker.threadId === openThreadId,
  );
}

type BotThreadPaging = {readonly steps: number};

const pagingByBot = new Map<string, BotThreadPaging>();

export function pruneBotThreadPaging(liveBotIds: ReadonlySet<string>): void {
  for (const key of pagingByBot.keys()) {
    if (!liveBotIds.has(key)) {
      pagingByBot.delete(key);
    }
  }
}

/** Keeps a bot's expanded pages when scrolling or folding unmounts its row. */
export function botThreadSteps(botId: string): number {
  return pagingByBot.get(botId)?.steps ?? 0;
}

export function setBotThreadSteps(botId: string, steps: number): void {
  if (steps > 0) {
    pagingByBot.set(botId, {steps});
  } else {
    pagingByBot.delete(botId);
  }
}

// What each bot row last saw of the active thread, keyed by the bot's id. A row that unmounts
// (section folded, search, scroll) and mounts again with nothing changed must not unfold a bot
// the owner folded; a change, seen while mounted or since it last saw, still does.
const observed = new Map<string, string>();

/** Records what the row sees now; true when that differs from what it last saw. */
export function observeBotActiveThread(
  botId: string,
  activeThreadId: string | null,
): boolean {
  const seen = activeThreadId ?? '';
  const changed = observed.get(botId) !== seen;
  observed.set(botId, seen);
  return changed;
}

/** Forgets bots no longer listed. */
export function pruneBotActiveThreadMemory(
  liveBotIds: ReadonlySet<string>,
): void {
  for (const key of observed.keys()) {
    if (!liveBotIds.has(key)) {
      observed.delete(key);
    }
  }
}
