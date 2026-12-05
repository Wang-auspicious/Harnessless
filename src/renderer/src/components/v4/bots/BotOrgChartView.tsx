import {useMemo, type ReactElement} from 'react';
import type {
  BotManifest,
  BotThreadView,
} from '../../../../../shared/bot-workspace.ts';
import {clampVisualName} from '../../../../../shared/naming-budget.ts';
import {CdsIcon} from '../CdsIcon.tsx';
import {t, type StudioLang} from '../studioLocale.ts';
import {BotAvatar} from './BotAvatar.tsx';
import type {BotBridgeCounts} from './botApi.ts';
import './bot-org-chart.css';

export interface BotOrgChartViewProps {
  readonly bots: readonly (BotManifest & {
    readonly skills: number;
    readonly activeThreads: number;
  })[];
  readonly threads: readonly BotThreadView[];
  readonly bridgeCounts: Record<string, BotBridgeCounts>;
  readonly selectedBotId: string;
  readonly language: StudioLang;
  readonly ownerName?: string;
  readonly onSelectBot: (botId: string) => void;
  readonly onConfigureBot: (botId: string) => void;
  readonly onNewBotUnder: (parentBotId: string) => void;
  readonly onOpenTemplates: () => void;
  readonly onOpenFlow: (sessionId: string) => void;
  readonly onChiefChat: () => void;
}

interface OrgNode {
  readonly bot: BotManifest & {
    readonly skills: number;
    readonly activeThreads: number;
  };
  readonly children: OrgNode[];
  readonly directThreads: BotThreadView[];
}

function defaultParentForBot(bot: BotManifest): string {
  if (bot.reportsTo) return bot.reportsTo;
  if (bot.kind === 'chief' || bot.id === 'chief-supervisor') return 'user';
  if (bot.kind === 'architect') return 'pm-analyst';
  return 'chief-supervisor';
}

function roleSubtitle(bot: BotManifest, language: StudioLang): string {
  const modelShort = bot.model
    ? (bot.model.split('/').pop() ?? bot.model)
    : bot.primaryCli;
  const roleLabel =
    bot.kind === 'chief'
      ? t(language, '工程总管', 'Chief of staff')
      : bot.kind === 'pm'
        ? t(language, '需求与阶段 PM', 'PM & Specs')
        : bot.kind === 'architect'
          ? t(language, '架构与契约', 'Architecture')
          : bot.kind === 'builder'
            ? t(language, '隔离工作树实现', 'Core Builder')
            : bot.kind === 'critic'
              ? t(language, '异构独立冷审', 'Independent Critic')
              : t(language, '实机质量验收', 'QA Verifier');
  return `${roleLabel} · ${modelShort}`;
}

export function BotOrgChartView({
  bots,
  threads,
  bridgeCounts,
  selectedBotId,
  language,
  ownerName = 'zjz65',
  onSelectBot,
  onConfigureBot,
  onNewBotUnder,
  onOpenTemplates,
  onOpenFlow,
  onChiefChat,
}: BotOrgChartViewProps): ReactElement {
  const {topNodes, totalThreads} = useMemo(() => {
    const byId = new Map(bots.map(b => [b.id, b]));
    const threadsByBot = new Map<string, BotThreadView[]>();
    for (const th of threads) {
      const owner =
        th.botId && byId.has(th.botId) ? th.botId : 'chief-supervisor';
      const arr = threadsByBot.get(owner) ?? [];
      arr.push(th);
      threadsByBot.set(owner, arr);
    }

    const nodeMap = new Map<string, OrgNode>();
    for (const b of bots) {
      nodeMap.set(b.id, {
        bot: b,
        children: [],
        directThreads: threadsByBot.get(b.id) ?? [],
      });
    }

    const roots: OrgNode[] = [];
    const visited = new Set<string>();
    const createsCycle = (childId: string, parentId: string): boolean => {
      let cur: string | null | undefined = parentId;
      let depth = 0;
      while (cur && depth < 16) {
        if (cur === childId) return true;
        const p = byId.get(cur);
        cur = p ? defaultParentForBot(p) : null;
        depth++;
      }
      return false;
    };

    for (const b of bots) {
      const node = nodeMap.get(b.id)!;
      const parentId = defaultParentForBot(b);
      if (
        parentId !== 'user' &&
        parentId !== b.id &&
        nodeMap.has(parentId) &&
        !createsCycle(b.id, parentId)
      ) {
        nodeMap.get(parentId)!.children.push(node);
      } else {
        roots.push(node);
      }
      visited.add(b.id);
    }

    // Sort children deterministically: chief -> pm -> architect -> builder -> critic -> qa
    const kindOrder: Record<string, number> = {
      chief: 0,
      pm: 1,
      architect: 2,
      builder: 3,
      critic: 4,
      qa: 5,
    };
    const sortTree = (list: OrgNode[]): void => {
      list.sort(
        (a, b) =>
          (kindOrder[a.bot.kind] ?? 9) - (kindOrder[b.bot.kind] ?? 9) ||
          a.bot.name.localeCompare(b.bot.name),
      );
      for (const n of list) sortTree(n.children);
    };
    sortTree(roots);

    return {topNodes: roots, totalThreads: threads.length};
  }, [bots, threads]);

  const renderBranch = (node: OrgNode): ReactElement => {
    const {bot, children, directThreads} = node;
    const isSelected = selectedBotId === bot.id;
    const counts = bridgeCounts[bot.id];
    const isPaused = bot.status === 'paused';
    const dotStatus: 'working' | 'waiting' | 'idle' | 'paused' = isPaused
      ? 'paused'
      : directThreads.length > 0 || (bot.activeThreads ?? 0) > 0
        ? 'working'
        : (counts?.needsYou ?? 0) > 0
          ? 'waiting'
          : 'idle';

    const hasSubItems = children.length > 0 || directThreads.length > 0;

    return (
      <li key={bot.id} className="org-tree-item">
        <div
          role="button"
          tabIndex={0}
          className={`org-node-card ${isSelected ? 'is-selected' : ''} ${bot.kind === 'chief' ? 'is-chief' : ''}`}
          data-testid={`org-node-${bot.id}`}
          onClick={() => onSelectBot(bot.id)}
          onDoubleClick={() => onConfigureBot(bot.id)}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onSelectBot(bot.id);
            }
          }}
        >
          <span
            className={`org-status-dot is-${dotStatus}`}
            aria-hidden="true"
          />
          <BotAvatar
            bot={bot}
            size={36}
            rounded="circle"
            statusDot={dotStatus}
          />
          <div className="org-node-copy">
            <div className="org-node-title-row">
              <strong>{clampVisualName(bot.name, 22)}</strong>
              {bot.kind === 'chief' ? (
                <span className="org-node-pill">Chief</span>
              ) : bot.kind === 'pm' ? (
                <span className="org-node-pill is-pm">PM</span>
              ) : null}
            </div>
            <span className="org-node-sub">{roleSubtitle(bot, language)}</span>
          </div>
          <div className="org-node-hover-actions">
            <button
              type="button"
              className="org-mini-btn"
              title={t(language, '在其下新增下属 Bot', 'Add subordinate Bot')}
              onClick={e => {
                e.stopPropagation();
                onNewBotUnder(bot.id);
              }}
            >
              +
            </button>
            <button
              type="button"
              className="org-mini-btn"
              title={t(language, '编辑 Bot 配置与 SOUL', 'Configure Bot')}
              onClick={e => {
                e.stopPropagation();
                onConfigureBot(bot.id);
              }}
            >
              <CdsIcon name="Settings" size="xs" />
            </button>
          </div>
        </div>

        {hasSubItems ? (
          <ul className="org-tree-children">
            {children.map(child => renderBranch(child))}
            {directThreads.map(th => (
              <li key={`th-${th.id}`} className="org-tree-item is-thread-leaf">
                <button
                  type="button"
                  className="org-thread-card"
                  data-testid={`org-thread-${th.id}`}
                  onClick={() => onOpenFlow(th.sessionId)}
                  title={`${th.title} (${th.repo})`}
                >
                  <span
                    className={`org-thread-dot ${th.stage === 'running' ? 'is-running' : 'is-ready'}`}
                  />
                  <div className="org-thread-copy">
                    <strong>{clampVisualName(th.title, 24)}</strong>
                    <span>
                      {t(language, '直属线程', 'Direct thread')} · {th.repo}
                    </span>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </li>
    );
  };

  return (
    <div className="org-canvas-shell" data-testid="bot-org-chart-view">
      <header className="org-canvas-header">
        <div>
          <h1 className="org-canvas-title">
            {t(language, '你的智能体团队', 'Your team')}
          </h1>
          <p className="org-canvas-subtitle">
            {t(
              language,
              `1 位负责人与 ${bots.length} 个专职 Bot · ${totalThreads} 条直属/委派线程`,
              `1 human lead and ${bots.length} specialist Bots · ${totalThreads} active threads`,
            )}
          </p>
        </div>

        <div className="org-canvas-actions">
          <button
            type="button"
            className="bset-ghost-btn is-sm"
            onClick={onOpenTemplates}
          >
            {t(language, '模板库', 'Templates')}
          </button>
          <button
            type="button"
            className="bset-ghost-btn is-sm"
            onClick={onChiefChat}
          >
            {t(language, '向总管发指令', 'Chat with Chief')}
          </button>
          <button
            type="button"
            className="bset-primary-btn is-sm"
            data-testid="org-add-bot-btn"
            onClick={() => onNewBotUnder('chief-supervisor')}
          >
            + {t(language, '新建 Bot', 'New Bot')}
          </button>
        </div>
      </header>

      <div className="org-tree-viewport">
        <ul className="org-tree-root">
          <li className="org-tree-item is-root-human">
            <div
              className="org-node-card is-human"
              data-testid="org-node-human"
            >
              <div className="org-human-avatar" aria-hidden="true">
                {ownerName.slice(0, 2).toUpperCase()}
              </div>
              <div className="org-node-copy">
                <div className="org-node-title-row">
                  <strong>{ownerName}</strong>
                  <span className="org-node-pill is-human">You</span>
                </div>
                <span className="org-node-sub">
                  {t(
                    language,
                    '工程负责人 · 顶层决策者',
                    'You · Engineering Lead',
                  )}
                </span>
              </div>
            </div>

            {topNodes.length > 0 ? (
              <ul className="org-tree-children">
                {topNodes.map(rootNode => renderBranch(rootNode))}
              </ul>
            ) : null}
          </li>
        </ul>
      </div>
    </div>
  );
}
