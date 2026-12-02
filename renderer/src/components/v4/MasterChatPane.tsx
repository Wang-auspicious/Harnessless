import type {ChannelHistoryMarker} from '../../../../src/shared/v4-types.ts';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type SetStateAction,
} from 'react';
import {v4Api} from '../../api/v4-client.ts';
import {BOT_INBOX_SESSION_ID} from '../../../../src/shared/bot-chat.ts';
import type {ChannelSendIntent, ChatDrafts} from './chat-drafts.ts';
import {
  exceedsAttachmentBudget,
  readComposerAttachment,
} from './composer-attachments.ts';
import type {
  AgentBindingKind,
  AgentPersonaRecord,
  ArtifactPin,
  CollabChannelRecord,
  CollabDocSnapshot,
  CollabFeedItem,
  CollabPostRecord,
  GatewaySnapshot,
  KernelId,
  MasterChatMessage,
  MasterSession,
  NativeKernelCard,
  PostAttachment,
  SessionExecutionMode,
  TraceProgressItem,
  TurnDiffSnapshot,
  UnreadQueueItem,
  WorkspaceGitInfo,
  WorkspaceTabId,
} from '../../api/v4-types.ts';
import type {
  DiscoveredLocalCli,
  LocalCliId,
} from '../../../../src/engines/local-cli-discovery.ts';
import type {PendingApprovalRecord} from '../../../../src/shared/command-types.ts';
import type {
  SuperAgentOverviewPayload,
  TwinWorkflowGraph,
} from '../../../../src/shared/twin-checkpoint-types.ts';
import type {
  SwarmSnapshot,
  SwarmThreadRecord,
  TaskPhaseId,
} from '../../../../src/shared/swarm-types.ts';
import {AgentBrandIcon, resolveBrandForAgent} from './AgentAvatar.tsx';
import {CdsIcon, FileTypeIcon, StarburstMark} from './CdsIcon.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {MessageActions} from './MessageActions.tsx';
import {HistoricalQueryAction} from './HistoricalQueryAction.tsx';
import {RichMediaAttachment} from './RichMediaAttachment.tsx';
import type {SettingsPageId} from './SettingsModal.tsx';
import {
  SlackChannelWelcome,
  SlackInlineApprovalRow,
  SlackToolTrace,
} from './SlackAgentParts.tsx';
import {SwarmThreadCard} from './SwarmThreadCard.tsx';
import {BotWorkGroup, groupBotWork} from './BotWorkGroup.tsx';
import {
  BotProjectReferences,
  type OpenProjectReference,
} from './BotProjectReferences.tsx';
import {
  scopedEditResumePrefix,
  scopedEditRevalidationCommand,
} from '../../../../src/shared/bot-chat.ts';
import {CHANNELS} from './StudioSidebar.tsx';
import {
  formatRelativeDayLabel,
  localizeAgentName,
  localizeChannelTitle,
  localizeResolvedModelLabel,
  localizeSectionTitle,
  localizeSessionTitle,
  t,
  type StudioLang,
} from './studioLocale.ts';
import {kernelLabel} from './v4-labels.ts';

export type EffortLevelValue = 'low' | 'medium' | 'high' | 'max';

const EFFORT_LEVELS: readonly {
  readonly value: EffortLevelValue;
  readonly label: string;
  readonly description: string;
}[] = [
  {value: 'low', label: 'Low', description: 'Fast direct response'},
  {value: 'medium', label: 'Medium', description: 'Balanced reasoning'},
  {value: 'high', label: 'High', description: 'Deep engineering analysis'},
  {value: 'max', label: 'Extra', description: 'Maximum verification budget'},
];

const MODEL_PIN_LIMIT = 6;
const PINNED_MODELS_STORAGE_KEY = 'mp:composer:pinnedModels:v2';
const EFFORT_STORAGE_KEY = 'mp:composer:effort:v1';

function mapLocalCliToKernelId(cliId: LocalCliId): KernelId {
  if (cliId === 'claude') return 'claude-code';
  if (cliId === 'gemini') return 'gemini-cli';
  if (cliId === 'codex') return 'codex';
  if (cliId === 'pi') return 'pi';
  if (cliId === 'opencode') return 'opencode';
  return 'master';
}

interface ModelCatalogEntry {
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly provider: string;
  readonly bindingKind: AgentBindingKind;
  readonly providerId?: string;
  readonly modelId?: string;
  readonly harnessId?: KernelId;
  readonly contextWindow: number;
}

export interface MasterChatPaneProps {
  readonly draftBuffer: ReturnType<ChatDrafts['forChannel']>;
  readonly session: MasterSession | null;
  readonly specRevision?: number;
  readonly messages: readonly MasterChatMessage[];
  readonly posts: readonly CollabPostRecord[];
  readonly channels: readonly CollabChannelRecord[];
  readonly agents: readonly AgentPersonaRecord[];
  readonly collabDoc?: CollabDocSnapshot;
  readonly collabFeed: readonly CollabFeedItem[];
  readonly pins: readonly ArtifactPin[];
  readonly diffs: readonly TurnDiffSnapshot[];
  readonly kernels: readonly NativeKernelCard[];
  readonly detectedClis?: readonly DiscoveredLocalCli[];
  readonly gateway?: GatewaySnapshot | null;
  readonly recentSessions?: readonly MasterSession[];
  readonly unreadQueue: readonly UnreadQueueItem[];
  readonly pendingCommandApprovals?: readonly PendingApprovalRecord[];
  readonly swarmSnapshot?: SwarmSnapshot | null;
  readonly onLaunchThreadTerminal?: (thread: SwarmThreadRecord) => void;
  readonly onResumeSwarmThread?: (
    threadId: string,
    decision: 'approve' | 'reject',
  ) => Promise<void>;
  readonly onDispatchSwarmThread?: (input: {
    readonly title: string;
    readonly goal: string;
    readonly phaseId: TaskPhaseId;
    readonly fileScope: readonly string[];
  }) => Promise<void>;
  readonly sessionCount: number;
  readonly taskCount: number;
  readonly completedTaskCount: number;
  readonly pendingApprovalsCount: number;
  readonly inspectorOpen: boolean;
  readonly activeTab: WorkspaceTabId;
  readonly activeChannel: string;
  readonly theme: 'light' | 'dark';
  readonly language?: StudioLang;
  readonly prefillMention: {
    readonly handle: string;
    readonly nonce: number;
  } | null;
  readonly busy: boolean;
  readonly errorText: string | null;
  readonly onDismissError: () => void;
  readonly onDemoRun: () => Promise<void>;
  readonly onOpenFolderPrompt: () => Promise<void>;
  readonly onSelectWorkspaceFolder?: (folderPath: string) => Promise<void>;
  readonly onClearWorkspaceFolder?: () => void;
  readonly onSelectCoordinatorModel?: (patch: {
    readonly bindingKind: AgentBindingKind;
    readonly providerId?: string | null;
    readonly modelId?: string | null;
    readonly harnessId?: KernelId | null;
  }) => Promise<void>;
  readonly onSelectChannel: (channelId: string) => void;
  readonly onToggleTab: (tab: WorkspaceTabId) => void;
  readonly onOpenTab: (
    tab: WorkspaceTabId,
    extra?: {
      readonly blockId?: string;
      readonly threadId?: string;
      readonly memberId?: string;
    },
  ) => void;
  readonly onOpenSettings: (page?: SettingsPageId) => void;
  readonly onSendTurn: (
    text: string,
    opts?: {
      readonly targetKernel?: KernelId;
      readonly action?:
        'chat' | 'freeze_spec' | 'decompose' | 'execute' | 'ship';
    },
  ) => Promise<boolean>;
  readonly historyMarkers?: readonly ChannelHistoryMarker[];
  readonly onPostHistory: (
    action: 'fork' | 'rewind' | 'undo' | 'redo',
    target: CollabPostRecord | ChannelHistoryMarker,
    expectedLastPostId?: string,
  ) => Promise<boolean>;
  readonly onPostMessage: (input: {
    readonly channelId: string;
    readonly content: string;
    readonly intent: ChannelSendIntent;
    readonly attachments?: readonly PostAttachment[];
  }) => Promise<boolean>;
  readonly onReactPost: (postId: string, emoji: string) => Promise<void>;
  readonly onRecoverWorkspaceQuery?: (failedId: string) => Promise<void>;
  readonly onToggleResolveThread: (
    postId: string,
    nextStatus: 'open' | 'resolved',
  ) => Promise<void>;
  readonly onSelectPollOption: (
    postId: string,
    attachmentId: string,
    optionId: string,
  ) => Promise<void>;
  readonly onSaveMockupHtml: (
    postId: string,
    attachmentId: string,
    htmlContent: string,
  ) => Promise<void>;
  readonly onSubmitGrilling: (
    messageId: string,
    answers: Readonly<Record<string, string>>,
    acceptRecommended: boolean,
    freezeSpec: boolean,
  ) => Promise<void>;
  readonly onRerunQuantize: () => Promise<void>;
  readonly onToggleExecutionMode: (mode: SessionExecutionMode) => Promise<void>;
  readonly onDrainUnreadQueue: () => Promise<void>;
  readonly onApplyQueuedComments?: (
    prompt?: string,
    commentIds?: readonly string[],
  ) => Promise<boolean>;
  readonly onToggleCommentQueue?: (
    blockId: string,
    commentId: string,
  ) => Promise<void>;
  readonly onResolveCommandApproval?: (
    approvalId: string,
    action: 'approve' | 'reject',
  ) => Promise<void>;
  readonly twinGraph?: TwinWorkflowGraph | null;
  readonly superagentOverview?: SuperAgentOverviewPayload | null;
  readonly onOpenTwinPage?: () => void;
  readonly onOpenAttentionPage?: () => void;
  readonly onAdvanceTwin?: () => Promise<void>;
  readonly onSelectSessionId?: (sessionId: string) => void;
  readonly onOpenProjectReference?: OpenProjectReference;
  readonly focusPostId?: string;
}

const SLASH_COMMANDS: readonly {
  readonly cmd: string;
  readonly descZh: string;
  readonly descEn: string;
  readonly route: 'collab' | 'turn';
  readonly turnAction?: 'decompose' | 'execute' | 'ship';
  readonly openTab?: WorkspaceTabId;
  readonly template: string;
  readonly templateEn?: string;
}[] = [
  {
    cmd: '/projects',
    descZh: '查看工作区里正在推进的项目',
    descEn: 'List active projects in this workspace',
    route: 'collab',
    template: '/projects',
  },
  {
    cmd: '/delegate',
    descZh: '给 Bot 一个目标，由它分工并汇总结果',
    descEn: 'Give the bot a goal to split among specialists',
    route: 'collab',
    template: '/delegate ',
  },
  {
    cmd: '/delegate-edit',
    descZh: '让 Bot 修改指定文件并运行项目验证',
    descEn: 'Have the bot edit specific files and run project checks',
    route: 'collab',
    template: '/delegate-edit ',
  },
  {
    cmd: '/prd',
    descZh: '唤醒产品分析官与协调人补充并修订 Design Doc 共编文档',
    descEn: 'Collaborate on live Design Doc (PRD)',
    route: 'collab',
    openTab: 'doc',
    template: '/prd ',
  },
  {
    cmd: '/spec',
    descZh: '从当前 Design Doc 实时编译生成结构化 Spec 契约并同步白板',
    descEn: 'Compile Design Doc into Spec IR and sync whiteboard',
    route: 'collab',
    openTab: 'doc',
    template: '/spec 从当前 Design Doc 同步结构化 Spec',
    templateEn: '/spec Compile Design Doc into Spec IR',
  },
  {
    cmd: '/whiteboard',
    descZh: '召唤系统架构师在右侧白板绘制系统边界与模块拓扑',
    descEn: 'Update system boundaries on Excalidraw board',
    route: 'collab',
    openTab: 'board',
    template: '/whiteboard ',
  },
  {
    cmd: '/mockup',
    descZh: '召唤 UI 原型师生成可直接预览与编辑源码的 HTML 交互界面',
    descEn: 'Generate editable interactive HTML UI prototype',
    route: 'collab',
    openTab: 'preview',
    template: '/mockup ',
  },
  {
    cmd: '/review',
    descZh: '召集独立审校官评审当前需求歧义与架构边界风险',
    descEn: 'Run multi-agent Design Doc & architecture review',
    route: 'collab',
    openTab: 'doc',
    template: '/review 请核对当前 Design Doc 与架构风险',
    templateEn: '/review Audit current Design Doc & architectural boundaries',
  },
  {
    cmd: '/schedule',
    descZh: '创建周期巡检任务，定时追踪未关闭讨论与文档变更',
    descEn: 'Schedule recurring workspace hygiene check',
    route: 'collab',
    template: '/schedule 每2小时 巡检未决评论与文档一致性',
    templateEn: '/schedule Every2h Review open comments & Design Doc drift',
  },
  {
    cmd: '/decompose',
    descZh: '基于已确认 Spec 拆解多内核并行研发任务树',
    descEn: 'Decompose Spec IR into parallel worktree waves',
    route: 'turn',
    turnAction: 'decompose',
    openTab: 'tasks',
    template: '/decompose',
  },
  {
    cmd: '/execute',
    descZh: '为各并行任务分配独立工作树并触发多智能体编码',
    descEn: 'Execute task waves in isolated git worktrees',
    route: 'turn',
    turnAction: 'execute',
    openTab: 'code',
    template: '/execute',
  },
  {
    cmd: '/ship',
    descZh: '触发编码与审校分离的交叉验收并生成验收报告',
    descEn: 'Run independent Ship verification gates',
    route: 'turn',
    turnAction: 'ship',
    openTab: 'verify',
    template: '/ship',
  },
];

function repoShortName(pathStr?: string): string {
  if (!pathStr || pathStr === '.') {
    return '';
  }
  const parts = pathStr.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? pathStr;
}

function compactTokenCount(val: number): string {
  if (val >= 1000) {
    const k = val / 1000;
    return `${k >= 10 ? Math.round(k) : k.toFixed(1)}k`;
  }
  return String(val);
}

function extractStandaloneUrls(text: string): readonly string[] {
  const found = new Set<string>();
  const re = /(?:^|[\s(])(https?:\/\/[^\s)<>]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const raw = (match[1] ?? '').replace(/[.,;:!?]+$/, '');
    if (raw) {
      found.add(raw);
    }
    if (found.size >= 3) break;
  }
  return Array.from(found);
}

interface AnchoredPopupPos {
  readonly left: number;
  readonly top?: number;
  readonly bottom?: number;
}

function anchorAboveRect(
  triggerEl: HTMLElement | null,
  estWidth: number,
  estHeight: number,
  alignRight = false,
): AnchoredPopupPos {
  if (!triggerEl) {
    return {left: 16, bottom: 48};
  }
  const rect = triggerEl.getBoundingClientRect();
  const margin = 10;
  const rawLeft = alignRight ? rect.right - estWidth : rect.left;
  const left = Math.max(
    margin,
    Math.min(rawLeft, window.innerWidth - estWidth - margin),
  );
  // Anchor bottom-edge directly 6px above the clicked trigger button (exact
  // Magic Pointer behavior: grows straight up from the bottom control row).
  if (rect.top >= Math.min(180, estHeight + 48)) {
    return {
      left: Math.round(left),
      bottom: Math.max(8, Math.round(window.innerHeight - rect.top + 6)),
    };
  }
  return {
    left: Math.round(left),
    top: Math.round(
      Math.min(
        rect.bottom + 6,
        Math.max(42, window.innerHeight - estHeight - margin),
      ),
    ),
  };
}

function popupPosToStyle(pos: AnchoredPopupPos): React.CSSProperties {
  if (pos.bottom !== undefined) {
    return {left: pos.left, bottom: pos.bottom, top: 'auto'};
  }
  return {left: pos.left, top: pos.top ?? 200};
}

function TraceDisclosure({
  items,
  summary,
  language,
}: {
  readonly items: readonly TraceProgressItem[];
  readonly summary: string;
  readonly language: StudioLang;
}): ReactElement {
  const doneCount = items.filter(i => i.status === 'done').length;
  const allDone = items.length > 0 && doneCount === items.length;
  const title = allDone
    ? t(
        language,
        `已执行 ${items.length} 个工具步骤`,
        `Ran ${items.length} ${items.length === 1 ? 'tool' : 'tools'}`,
      )
    : summary || t(language, '正在执行协同任务', 'Running tools');

  return (
    <SlackToolTrace
      title={title}
      mode="plan"
      status={allDone ? 'done' : 'running'}
      language={language}
      steps={items.map((item, idx) => ({
        id: `${item.verb}-${idx}`,
        label: `${item.verb} · ${item.object}`,
        kind: 'tool',
        status: item.status === 'done' ? 'done' : 'running',
        detail: `${item.outcome}${item.kernelId ? ` (${kernelLabel(item.kernelId)})` : ''}${item.detail ? ` — ${item.detail}` : ''}`,
      }))}
    />
  );
}

type ComposerPopupId =
  | 'workspace'
  | 'branch'
  | 'attach'
  | 'slash'
  | 'mention'
  | 'permission'
  | 'model'
  | 'effort'
  | 'usage'
  | null;

export function MasterChatPane({
  draftBuffer,
  session,
  messages,
  posts,
  channels,
  agents,
  collabDoc,
  kernels,
  detectedClis,
  gateway,
  recentSessions = [],
  unreadQueue,
  pendingCommandApprovals = [],
  swarmSnapshot = null,
  onLaunchThreadTerminal,
  onResumeSwarmThread,
  inspectorOpen,
  activeTab,
  activeChannel,
  theme,
  language = 'zh-CN',
  prefillMention,
  busy,
  errorText: generalError,
  onDismissError: dismissGeneralError,
  onDemoRun,
  onOpenFolderPrompt,
  onSelectWorkspaceFolder,
  onClearWorkspaceFolder,
  onSelectCoordinatorModel,
  onOpenTab,
  onOpenSettings,
  onSendTurn,
  onPostMessage,
  onPostHistory,
  historyMarkers,
  onToggleResolveThread,
  onSelectPollOption,
  onRecoverWorkspaceQuery,
  onSaveMockupHtml,
  onToggleExecutionMode,
  onDrainUnreadQueue,
  onApplyQueuedComments,
  onToggleCommentQueue,
  onResolveCommandApproval,
  twinGraph,
  superagentOverview,
  onOpenTwinPage,
  onOpenAttentionPage,
  onAdvanceTwin,
  onSelectSessionId,
  onOpenProjectReference,
  focusPostId,
}: MasterChatPaneProps): ReactElement {
  const composerDraft = useSyncExternalStore(
    draftBuffer.subscribe,
    draftBuffer.read,
  );
  const setComposerDraft = draftBuffer.update;
  const errorText = composerDraft.sendError ?? generalError;
  const onDismissError = (): void => {
    setComposerDraft(current => ({...current, sendError: undefined}));
    dismissGeneralError();
  };
  const {
    text: draft,
    attachments: pendingAttachments,
    readingAttachments,
    previousDrafts,
    intent,
  } = composerDraft;
  const setDraft = useCallback(
    (update: SetStateAction<string>): void => {
      setComposerDraft(current => {
        const text =
          typeof update === 'function' ? update(current.text) : update;
        return text === current.text
          ? current
          : {...current, text, intent: undefined, recoveryLimited: undefined};
      });
    },
    [setComposerDraft],
  );
  const setPendingAttachments = (
    update: SetStateAction<readonly PostAttachment[]>,
  ): void => {
    setComposerDraft(current => {
      const attachments =
        typeof update === 'function' ? update(current.attachments) : update;
      return attachments === current.attachments
        ? current
        : {
            ...current,
            attachments,
            intent: undefined,
            recoveryLimited: undefined,
          };
    });
  };
  const submittingDrafts = useRef(
    new Set<MasterChatPaneProps['draftBuffer']>(),
  );
  const lastUserScrollAtRef = useRef(0);
  const [activePopup, setActivePopup] = useState<ComposerPopupId>(null);
  const [popupPos, setPopupPos] = useState<AnchoredPopupPos>({
    left: 24,
    bottom: 84,
  });
  const [slashFilter, setSlashFilter] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [modelMoreOpen, setModelMoreOpen] = useState(false);
  const [usageDetailsOpen, setUsageDetailsOpen] = useState(false);
  const [effort, setEffort] = useState<EffortLevelValue>(() => {
    try {
      const saved = window.localStorage.getItem(EFFORT_STORAGE_KEY);
      if (
        saved === 'low' ||
        saved === 'medium' ||
        saved === 'high' ||
        saved === 'max'
      ) {
        return saved;
      }
    } catch {
      // Ignore storage read errors.
    }
    return 'high';
  });
  const [pinnedModelKeys, setPinnedModelKeys] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(PINNED_MODELS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          return parsed.filter((x): x is string => typeof x === 'string');
        }
      }
    } catch {
      // Ignore storage read errors.
    }
    return [];
  });

  const [threadMenuOpen, setThreadMenuOpen] = useState(false);
  const [selectedPhaseFilter] = useState<TaskPhaseId | null>(null);
  const [worktreeEnabled, setWorktreeEnabled] = useState(true);
  const [additionalFolders, setAdditionalFolders] = useState<string[]>([]);
  const [gitInfo, setGitInfo] = useState<WorkspaceGitInfo | null>(null);

  const [pendingCommentsExpanded, setPendingCommentsExpanded] = useState(false);
  const [linkInputOpen, setLinkInputOpen] = useState(false);
  const [linkUrlDraft, setLinkUrlDraft] = useState('');
  const [mockupInputOpen, setMockupInputOpen] = useState(false);
  const [mockupTitleDraft, setMockupTitleDraft] = useState(
    t(language, '交互原型草稿.html', 'interactive-prototype.html'),
  );
  const [mockupHtmlDraft, setMockupHtmlDraft] = useState(
    t(
      language,
      '<div style="font-family:sans-serif;padding:16px"><h3>交互原型草稿</h3><p>在这里粘贴 HTML 片段，发送后团队成员与智能体可直接在频道流与预览面板查看。</p><button style="padding:8px 14px;border-radius:8px;border:0;background:#141413;color:#fff">主要操作</button></div>',
      '<div style="font-family:sans-serif;padding:16px"><h3>Interactive Mockup Draft</h3><p>Paste HTML here so teammates and agents can inspect and refine it live.</p><button style="padding:8px 14px;border-radius:8px;border:0;background:#141413;color:#fff">Primary Action</button></div>',
    ),
  );
  const [lightbox, setLightbox] = useState<{
    readonly src: string;
    readonly alt: string;
  } | null>(null);
  const [offscreenApprovalIds, setOffscreenApprovalIds] = useState<
    readonly string[]
  >([]);

  const streamViewportRef = useRef<HTMLDivElement | null>(null);
  const lastFocusedPost = useRef<string | undefined>(undefined);
  const streamEndRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const prevPostCountRef = useRef(0);
  const sentDrafts = useRef(new WeakSet<MasterChatPaneProps['draftBuffer']>());
  const composerRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const workspaceBtnRef = useRef<HTMLButtonElement | null>(null);
  const branchBtnRef = useRef<HTMLButtonElement | null>(null);
  const addBtnRef = useRef<HTMLButtonElement | null>(null);
  const mentionBtnRef = useRef<HTMLButtonElement | null>(null);
  const permBtnRef = useRef<HTMLButtonElement | null>(null);
  const modelBtnRef = useRef<HTMLButtonElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const modelOpeningFocus = useRef<'current' | 'first' | 'last'>('current');
  const effortBtnRef = useRef<HTMLButtonElement | null>(null);
  const contextBtnRef = useRef<HTMLButtonElement | null>(null);

  // Sync textarea auto-height smoothly
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(168, Math.max(28, el.scrollHeight))}px`;
  }, [draft]);

  const workspaceBot = session?.id === BOT_INBOX_SESSION_ID;
  const gitRequest = useRef(0);
  const refreshGitInfo = useCallback(async () => {
    const request = ++gitRequest.current;
    if (workspaceBot) {
      setGitInfo(null);
      return;
    }
    try {
      const info = await v4Api.getWorkspaceGitInfo(session?.workspacePath);
      if (request === gitRequest.current) setGitInfo(info);
    } catch {
      if (request === gitRequest.current) setGitInfo(null);
    }
  }, [session?.workspacePath, workspaceBot]);

  useEffect(() => {
    void refreshGitInfo();
  }, [refreshGitInfo]);

  useEffect(() => {
    if (!prefillMention) return;
    const handle = prefillMention.handle.startsWith('@')
      ? prefillMention.handle
      : `@${prefillMention.handle}`;
    setDraft(prev => {
      if (prev.includes(handle)) return prev;
      return prev.trim() ? `${handle} ${prev}` : `${handle} `;
    });
    inputRef.current?.focus();
  }, [prefillMention, setDraft]);

  const queuedComments = useMemo(() => {
    if (!collabDoc) return [];
    const out: {
      readonly blockId: string;
      readonly blockTitle: string;
      readonly comment: CollabDocSnapshot['blocks'][number]['comments'][number];
    }[] = [];
    for (const blk of collabDoc.blocks) {
      const blockTitle = localizeSectionTitle(
        blk.sectionKey,
        blk.title,
        language,
      );
      for (const c of blk.comments) {
        if ((c.status ?? 'open') === 'open' && c.queuedForSteering !== false) {
          out.push({blockId: blk.id, blockTitle, comment: c});
        }
      }
    }
    return out;
  }, [collabDoc, language]);

  const displayChannels = useMemo(() => {
    if (channels.length > 0) {
      return channels.map(ch => ({
        id: ch.id,
        slug: ch.slug,
        title: localizeChannelTitle(ch.slug, ch.title, language),
        subtitle: ch.description,
      }));
    }
    return CHANNELS.map(ch => ({
      id: ch.id,
      slug: ch.id,
      title: language === 'en' ? ch.nameEn : ch.name,
      subtitle: ch.subtitle,
    }));
  }, [channels, language]);

  const currentChannel =
    displayChannels.find(
      c => c.id === activeChannel || c.slug === activeChannel,
    ) ?? displayChannels[0];

  const historyMarker = historyMarkers?.find(
    marker => marker.channelId === currentChannel?.id,
  );
  const channelTopPosts = useMemo(() => {
    const channelIdsMatch = new Set(
      [currentChannel?.id, currentChannel?.slug].filter(Boolean),
    );
    return posts.filter(
      p => !p.parentPostId && channelIdsMatch.has(p.channelId),
    );
  }, [posts, currentChannel]);

  const threadMetaByRoot = useMemo(() => {
    const map = new Map<
      string,
      {
        readonly count: number;
        readonly lastAt: string;
        readonly avatars: readonly string[];
      }
    >();
    for (const p of posts) {
      if (!p.parentPostId) continue;
      const cur = map.get(p.parentPostId) ?? {
        count: 0,
        lastAt: p.createdAt,
        avatars: [],
      };
      const nextAvatars = cur.avatars.includes(p.authorAvatar)
        ? cur.avatars
        : [...cur.avatars, p.authorAvatar].slice(0, 4);
      map.set(p.parentPostId, {
        count: cur.count + 1,
        lastAt: p.createdAt > cur.lastAt ? p.createdAt : cur.lastAt,
        avatars: nextAvatars,
      });
    }
    return map;
  }, [posts]);

  const hasContent =
    Boolean(session) &&
    (channelTopPosts.length > 0 ||
      messages.length > 0 ||
      Boolean(historyMarker));

  useEffect(() => {
    const currentCount = channelTopPosts.length + messages.length;
    const prevCount = prevPostCountRef.current;
    const grew = currentCount > prevCount;
    const initialLoad = prevCount === 0 && currentCount > 0;
    prevPostCountRef.current = currentCount;
    if (!hasContent || !grew) return;
    // Claude Desktop 150ms scroll-pinning cooldown: never steal viewport after manual scroll
    if (
      !sentDrafts.current.has(draftBuffer) &&
      performance.now() - lastUserScrollAtRef.current <= 150
    ) {
      return;
    }
    if (
      initialLoad ||
      isNearBottomRef.current ||
      sentDrafts.current.has(draftBuffer)
    ) {
      sentDrafts.current.delete(draftBuffer);
      streamEndRef.current?.scrollIntoView({
        behavior: 'auto',
        block: 'end',
      });
    }
  }, [channelTopPosts.length, messages.length, hasContent, draftBuffer]);

  useEffect(() => {
    if (!focusPostId) {
      lastFocusedPost.current = undefined;
      return;
    }
    if (lastFocusedPost.current === focusPostId) return;
    const article = streamViewportRef.current?.querySelector<HTMLElement>(
      `[data-testid="${CSS.escape(`collab-post-${focusPostId}`)}"]`,
    );
    if (!article) return;
    lastFocusedPost.current = focusPostId;
    article.scrollIntoView({block: 'center'});
    article.focus({preventScroll: true});
  }, [focusPostId, channelTopPosts]);

  useEffect(() => {
    const root = streamViewportRef.current;
    if (!root || pendingCommandApprovals.length === 0) {
      setOffscreenApprovalIds([]);
      return;
    }
    const targets = Array.from(
      root.querySelectorAll<HTMLElement>('[data-pending-approval-id]'),
    );
    if (targets.length === 0 || typeof IntersectionObserver === 'undefined') {
      setOffscreenApprovalIds([]);
      return;
    }
    const visibleSet = new Set<string>(
      targets.map(el => el.dataset['pendingApprovalId'] ?? '').filter(Boolean),
    );
    const observer = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset['pendingApprovalId'];
          if (!id) continue;
          if (entry.isIntersecting) {
            visibleSet.add(id);
          } else {
            visibleSet.delete(id);
          }
        }
        const nextOffscreen = pendingCommandApprovals
          .map(a => a.approvalId)
          .filter(id => !visibleSet.has(id));
        setOffscreenApprovalIds(nextOffscreen);
      },
      {root, threshold: 0.15},
    );
    for (const el of targets) {
      observer.observe(el);
    }
    return () => observer.disconnect();
  }, [pendingCommandApprovals]);

  useEffect(() => {
    const onDocDown = (e: MouseEvent): void => {
      if (
        composerRef.current &&
        !composerRef.current.contains(e.target as Node)
      ) {
        setActivePopup(null);
        setUsageDetailsOpen(false);
        setModelMoreOpen(false);
      }
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setThreadMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setActivePopup(null);
        setUsageDetailsOpen(false);
        setModelMoreOpen(false);
        setThreadMenuOpen(false);
        setLightbox(null);
      } else if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === 'u'
      ) {
        e.preventDefault();
        fileInputRef.current?.click();
      }
    };
    window.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const openAnchoredPopup = (
    id: Exclude<ComposerPopupId, null>,
    trigger: HTMLElement | null,
    estWidth: number,
    estHeight: number,
    alignRight = false,
  ): void => {
    if (activePopup === id) {
      setActivePopup(null);
      setUsageDetailsOpen(false);
      setModelMoreOpen(false);
      return;
    }
    setPopupPos(anchorAboveRect(trigger, estWidth, estHeight, alignRight));
    setActivePopup(id);
    if (id !== 'usage') setUsageDetailsOpen(false);
    if (id !== 'model') setModelMoreOpen(false);
  };

  const modelOptions = (): HTMLButtonElement[] =>
    Array.from(
      modelMenuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="option"]',
      ) ?? [],
    );

  useEffect(() => {
    if (activePopup !== 'model') return;
    const options = modelOptions();
    const target =
      modelOpeningFocus.current === 'last'
        ? options.at(-1)
        : modelOpeningFocus.current === 'first'
          ? options[0]
          : (options.find(
              option => option.getAttribute('aria-selected') === 'true',
            ) ?? options[0]);
    (
      target ?? modelMenuRef.current?.querySelector<HTMLButtonElement>('button')
    )?.focus();
    modelOpeningFocus.current = 'current';
  }, [activePopup]);

  function closeModelMenu(): void {
    setActivePopup(null);
    setModelMoreOpen(false);
    modelBtnRef.current?.focus();
  }

  function onModelKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeModelMenu();
      return;
    }
    const options = modelOptions();
    if (/^[1-9]$/.test(event.key)) {
      const target = options.find(
        option => option.getAttribute('aria-keyshortcuts') === event.key,
      );
      if (target) {
        event.preventDefault();
        target.click();
      }
      return;
    }
    if (
      !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) ||
      !options.length
    )
      return;
    const current = options.findIndex(
      option => option === document.activeElement,
    );
    const index =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? options.length - 1
          : event.key === 'ArrowDown'
            ? (current + 1) % options.length
            : current <= 0
              ? options.length - 1
              : current - 1;
    event.preventDefault();
    options[index]?.focus();
  }

  const coordinator =
    agents.find(a => a.roleKey === 'coordinator') ?? agents[0];

  // Build full model catalog from real Magpie-grade local CLI discovery first, then configured HTTP providers
  const modelCatalog = useMemo<readonly ModelCatalogEntry[]>(() => {
    const list: ModelCatalogEntry[] = [];
    const seenKeys = new Set<string>();
    const cliOrder: readonly LocalCliId[] = [
      'pi',
      'codex',
      'agy',
      'claude',
      'opencode',
      'gemini',
    ];
    for (const cliId of cliOrder) {
      const cli = (detectedClis ?? []).find(
        c => c.id === cliId && c.available && c.supportsHeadlessPrint,
      );
      if (!cli) continue;
      const harnessId = mapLocalCliToKernelId(cli.id);
      const liveModels = cli.models.filter(
        m => m.reachable !== false && m.authReady !== false,
      );
      for (const m of liveModels.slice(0, 20)) {
        const key = `cli::${cli.id}::${m.id}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const rawLabel = m.label || m.id;
        const parenMatch = /^(.+?)\s*\(([^)]+)\)$/.exec(rawLabel);
        const shortLabel = parenMatch?.[1]?.trim() || rawLabel;
        const subProv = parenMatch?.[2]?.trim() || '';
        const cliShort =
          cli.id === 'pi'
            ? 'Pi'
            : cli.id === 'codex'
              ? 'Codex'
              : cli.id === 'claude'
                ? 'Claude'
                : cli.id === 'agy'
                  ? 'Agy'
                  : cli.id === 'opencode'
                    ? 'OpenCode'
                    : 'Gemini';
        const compactProvider = subProv ? `${cliShort} · ${subProv}` : cliShort;
        list.push({
          key,
          id: m.id,
          label: shortLabel,
          provider: compactProvider,
          bindingKind: 'cli_harness',
          harnessId,
          modelId: m.id,
          contextWindow: m.contextK ? m.contextK * 1000 : 200_000,
        });
      }
    }
    for (const p of gateway?.providers ?? []) {
      const hasConfiguredKey =
        p.kind === 'ollama' || p.apiKeys.some(k => k.enabled);
      if (!hasConfiguredKey) continue;
      for (const m of p.models) {
        const key = `${p.id}::${m.id}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        list.push({
          key,
          id: m.id,
          label: m.label || m.id,
          provider: p.name,
          bindingKind: 'provider_model',
          providerId: p.id,
          modelId: m.id,
          contextWindow: m.contextK ? m.contextK * 1000 : 200_000,
        });
      }
    }
    if (list.length === 0) {
      for (const k of kernels) {
        if (k.kernelId === 'master') continue;
        list.push({
          key: `cli::${k.kernelId}`,
          id: k.kernelId,
          label: k.displayName,
          provider: k.status === 'ready' ? 'CLI Ready' : 'CLI',
          bindingKind: 'cli_harness',
          harnessId: k.kernelId,
          contextWindow: 200_000,
        });
      }
    }
    return list;
  }, [detectedClis, gateway, kernels]);

  const effectivePinnedEntries = useMemo<readonly ModelCatalogEntry[]>(() => {
    const byKey = new Map(modelCatalog.map(m => [m.key, m]));
    const resolved: ModelCatalogEntry[] = [];
    for (const k of pinnedModelKeys) {
      const entry = byKey.get(k);
      if (entry && resolved.length < MODEL_PIN_LIMIT) {
        resolved.push(entry);
      }
    }
    for (const entry of modelCatalog) {
      if (resolved.length >= MODEL_PIN_LIMIT) break;
      if (!resolved.some(r => r.key === entry.key)) {
        resolved.push(entry);
      }
    }
    return resolved;
  }, [modelCatalog, pinnedModelKeys]);

  const togglePinModel = (key: string): void => {
    setPinnedModelKeys(prev => {
      const base =
        prev.length > 0 ? prev : effectivePinnedEntries.map(e => e.key);
      const exists = base.includes(key);
      const next = exists
        ? base.filter(k => k !== key)
        : base.length < MODEL_PIN_LIMIT
          ? [...base, key]
          : base;
      try {
        window.localStorage.setItem(
          PINNED_MODELS_STORAGE_KEY,
          JSON.stringify(next),
        );
      } catch {
        // Ignore quota errors.
      }
      return next;
    });
  };

  // Context window meter math (exact MP CSS tokens --mp-context-progress, data-empty, data-level)
  const tokenBreakdown = useMemo(() => {
    const systemTokens = session ? 3200 : 0;
    const msgChars =
      posts.reduce((sum, p) => sum + p.content.length, 0) +
      messages.reduce((sum, m) => sum + m.content.length, 0);
    const docChars =
      collabDoc?.blocks.reduce((sum, b) => sum + b.markdown.length, 0) ?? 0;
    const attachmentTokens = posts.reduce(
      (sum, p) => sum + p.attachments.length * 420,
      0,
    );
    const messageTokens = Math.round(msgChars / 3.2);
    const memoryTokens = Math.round(docChars / 3.2);
    const contextTokens =
      systemTokens + messageTokens + memoryTokens + attachmentTokens;
    const contextWindow = 200_000;
    const autocompactBuffer = Math.round(contextWindow * 0.2);
    const freeSpace = Math.max(
      0,
      contextWindow - contextTokens - autocompactBuffer,
    );
    const ratio = contextWindow > 0 ? (contextTokens / contextWindow) * 100 : 0;
    const progress = Math.max(0, Math.min(100, Math.round(ratio)));
    const level =
      progress >= 90
        ? 'critical'
        : progress >= 75
          ? 'high'
          : progress >= 35
            ? 'mid'
            : 'low';
    return {
      systemTokens,
      messageTokens,
      memoryTokens,
      attachmentTokens,
      contextTokens,
      contextWindow,
      autocompactBuffer,
      freeSpace,
      ratio,
      progress,
      level,
    };
  }, [session, posts, messages, collabDoc]);

  const attachmentBudgetError = t(
    language,
    '附件总大小不能超过 1.5 MB，请移除部分附件或选择较小的文件。',
    'Attachments total more than 1.5 MB. Remove some attachments or choose smaller files.',
  );
  const showAttachmentBudgetError = (): void => {
    setComposerDraft(current => ({
      ...current,
      sendError: attachmentBudgetError,
    }));
  };

  const tryAddAttachment = (attachment: PostAttachment): boolean => {
    const attachments = [...draftBuffer.read().attachments, attachment];
    if (exceedsAttachmentBudget(attachments)) return false;
    setPendingAttachments(attachments);
    return true;
  };

  const attachFiles = async (fileList: FileList | null): Promise<void> => {
    if (!fileList?.length) return;
    const files = Array.from(fileList);
    setActivePopup(null);
    setComposerDraft(current => ({
      ...current,
      readingAttachments: (current.readingAttachments ?? 0) + 1,
      sendError: current.readingAttachments ? current.sendError : undefined,
    }));
    const errors: string[] = [];
    const truncatedLabel = t(language, '已截断', 'Truncated');
    for (const file of files) {
      try {
        const attachment = await readComposerAttachment(file, truncatedLabel);
        if (!attachment || !tryAddAttachment(attachment)) {
          errors.push(`${file.name} · ${attachmentBudgetError}`);
        }
      } catch {
        errors.push(
          t(
            language,
            `无法读取附件“${file.name}”，请重新选择文件。`,
            `Could not read attachment “${file.name}”. Select the file again.`,
          ),
        );
      }
    }
    setComposerDraft(current => ({
      ...current,
      readingAttachments: (current.readingAttachments ?? 1) - 1 || undefined,
      sendError: errors.length
        ? [current.sendError, ...errors].filter(Boolean).join('\n')
        : current.sendError,
    }));
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>): void => {
    void attachFiles(e.target.files);
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>): void => {
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      void attachFiles(e.dataTransfer.files);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const items = e.clipboardData?.files;
    if (items && items.length > 0) {
      e.preventDefault();
      void attachFiles(items);
    }
  };

  const handleAttachLink = async (): Promise<void> => {
    const raw = linkUrlDraft.trim();
    if (!raw) return;
    const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    let meta = {
      url: normalized,
      domain: normalized,
      title: normalized,
      subtitle: normalized,
    };
    try {
      meta = await v4Api.unfurlLink(normalized);
    } catch {
      try {
        const u = new URL(normalized);
        meta = {
          url: u.toString(),
          domain: u.hostname.replace(/^www\./i, ''),
          title: `${u.hostname}${u.pathname === '/' ? '' : u.pathname}`,
          subtitle: u.toString(),
        };
      } catch {
        return;
      }
    }
    if (
      !tryAddAttachment({
        id: `att-link-${Date.now()}`,
        kind: 'link_preview',
        title: meta.title,
        subtitle: meta.subtitle,
        url: meta.url,
        domain: meta.domain,
      })
    ) {
      showAttachmentBudgetError();
      return;
    }
    setLinkUrlDraft('');
    setLinkInputOpen(false);
  };

  const attachDraftMockup = (): void => {
    if (
      !tryAddAttachment({
        id: `att-html-${Date.now()}`,
        kind: 'html_mockup',
        title:
          mockupTitleDraft.trim() ||
          t(language, '交互原型草稿.html', 'interactive-prototype.html'),
        subtitle: t(language, '实时交互 HTML 草稿', 'Interactive HTML mockup'),
        htmlContent: mockupHtmlDraft,
      })
    ) {
      showAttachmentBudgetError();
      return;
    }
    setMockupInputOpen(false);
    setActivePopup(null);
  };

  const handleSubmit = async (applyCommentsOnly = false): Promise<void> => {
    const trimmed = draft.trim();
    const submitComments =
      queuedComments.length > 0 &&
      (applyCommentsOnly ||
        (pendingAttachments.length === 0 && !trimmed.startsWith('/')))
        ? onApplyQueuedComments
        : undefined;
    if (
      busy ||
      draftBuffer.read().readingAttachments ||
      submittingDrafts.current.has(draftBuffer) ||
      (!trimmed && pendingAttachments.length === 0 && !submitComments)
    ) {
      return;
    }

    const submitted = {
      text: draft,
      attachments: submitComments ? [] : pendingAttachments,
      intent: submitComments
        ? undefined
        : (intent ?? {id: crypto.randomUUID()}),
    };
    const slashUsesTurn = SLASH_COMMANDS.some(
      command =>
        command.route === 'turn' &&
        command.turnAction &&
        (trimmed.toLowerCase() === command.cmd ||
          trimmed.toLowerCase().startsWith(`${command.cmd} `)),
    );
    submittingDrafts.current.add(draftBuffer);
    inputRef.current?.focus({preventScroll: true});
    setComposerDraft(current => ({
      ...current,
      text: '',
      attachments: submitComments ? current.attachments : [],
      intent: undefined,
      sending: submitComments || slashUsesTurn ? undefined : submitted,
    }));
    setActivePopup(null);
    let sent = false;
    try {
      if (submitComments) {
        sent = await submitComments(
          trimmed || undefined,
          queuedComments.map(q => q.comment.id),
        );
      } else {
        sentDrafts.current.add(draftBuffer);
        if (submitted.intent) {
          sent = await sendChatDraft(
            trimmed,
            submitted.attachments,
            submitted.intent,
          );
        }
      }
    } finally {
      submittingDrafts.current.delete(draftBuffer);
      if (sent) {
        setComposerDraft(current => ({...current, sending: undefined}));
      } else {
        sentDrafts.current.delete(draftBuffer);
        setComposerDraft(current => {
          const rest = {...current, sending: undefined};
          if (!submitted.text && submitted.attachments.length === 0)
            return rest;
          if (!current.text && current.attachments.length === 0) {
            return {...rest, ...submitted};
          }
          return {
            ...rest,
            previousDrafts: [...current.previousDrafts, submitted],
          };
        });
      }
    }
  };

  const sendChatDraft = async (
    trimmed: string,
    attachmentsToSend: readonly PostAttachment[],
    sendIntent: ChannelSendIntent,
  ): Promise<boolean> => {
    const lower = trimmed.toLowerCase();
    const matchedSlash = SLASH_COMMANDS.find(
      c => lower === c.cmd || lower.startsWith(`${c.cmd} `),
    );
    if (matchedSlash?.route === 'turn' && matchedSlash.turnAction) {
      if (matchedSlash.openTab) {
        onOpenTab(matchedSlash.openTab);
      }
      return onSendTurn(trimmed, {action: matchedSlash.turnAction});
    }

    if (matchedSlash?.openTab) {
      onOpenTab(matchedSlash.openTab);
    }

    const channelId = currentChannel?.id ?? activeChannel;
    if (sendIntent.payload) {
      if (exceedsAttachmentBudget(sendIntent.payload.attachments ?? [])) {
        showAttachmentBudgetError();
        return false;
      }
      return onPostMessage({
        channelId,
        intent: sendIntent,
        ...sendIntent.payload,
      });
    }

    // Auto-unfurl plain standalone URLs when no explicit link_preview attached
    const extraLinkAttachments: PostAttachment[] = [];
    if (
      !attachmentsToSend.some(a => a.kind === 'link_preview') &&
      trimmed.includes('http')
    ) {
      const urls = extractStandaloneUrls(trimmed);
      for (const u of urls) {
        try {
          const parsed = new URL(u);
          extraLinkAttachments.push({
            id: `att-auto-link-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            kind: 'link_preview',
            title: `${parsed.hostname.replace(/^www\./i, '')}${parsed.pathname === '/' ? '' : parsed.pathname}`,
            subtitle: u,
            url: u,
            domain: parsed.hostname.replace(/^www\./i, ''),
          });
        } catch {
          // Ignore malformed URLs
        }
      }
    }

    const combinedAttachments = [...attachmentsToSend, ...extraLinkAttachments];
    if (exceedsAttachmentBudget(combinedAttachments)) {
      showAttachmentBudgetError();
      return false;
    }
    sendIntent.payload = {
      content:
        trimmed ||
        (combinedAttachments.length > 0
          ? t(
              language,
              '请团队成员查看并评审以下分享的内容与附件。',
              'Shared attachments for team review.',
            )
          : ''),
      attachments:
        combinedAttachments.length > 0 ? combinedAttachments : undefined,
    };
    return onPostMessage({
      channelId,
      intent: sendIntent,
      ...sendIntent.payload,
    });
  };

  const prepareScopedBotCommand = (command: string, prefix = false): void => {
    setComposerDraft(current => {
      if (prefix ? current.text.startsWith(command) : current.text === command)
        return current;
      const {text, attachments, previousDrafts, intent} = current;
      return {
        ...current,
        text: command,
        attachments: [],
        intent: undefined,
        previousDrafts:
          text || attachments.length
            ? [...previousDrafts, {text, attachments, intent}]
            : previousDrafts,
      };
    });
    inputRef.current?.focus();
  };

  const handleDraftChange = (val: string): void => {
    setDraft(val);
    if (val.startsWith('/')) {
      setPopupPos(anchorAboveRect(addBtnRef.current, 320, 260));
      setActivePopup('slash');
      setSlashFilter(val.slice(1).split(/\s+/)[0]?.toLowerCase() ?? '');
    } else if (activePopup === 'slash') {
      setActivePopup(null);
    }
    const lastWord = val.split(/\s+/).pop() ?? '';
    if (lastWord.startsWith('@') && !val.startsWith('/')) {
      setPopupPos(anchorAboveRect(mentionBtnRef.current, 280, 240));
      setActivePopup('mention');
    } else if (!val.endsWith('@') && activePopup === 'mention') {
      setActivePopup(null);
    }
  };

  const filteredSlash = SLASH_COMMANDS.filter(
    c =>
      (!workspaceBot || c.cmd === '/projects' || c.cmd === '/delegate') &&
      (!slashFilter || c.cmd.slice(1).includes(slashFilter)),
  );

  const recentFolderList = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const f of gitInfo?.recentFolders ?? []) {
      if (f && f !== '.' && !seen.has(f)) {
        seen.add(f);
        out.push(f);
      }
    }
    for (const s of recentSessions) {
      if (
        s.workspacePath &&
        s.workspacePath !== '.' &&
        !seen.has(s.workspacePath)
      ) {
        seen.add(s.workspacePath);
        out.push(s.workspacePath);
      }
    }
    return out.slice(0, 6);
  }, [gitInfo?.recentFolders, recentSessions]);

  const activeFolderLabel = repoShortName(session?.workspacePath);
  const currentBranch = gitInfo?.currentBranch ?? 'main';
  const filteredBranches = (gitInfo?.branches ?? ['main']).filter(
    b =>
      !branchFilter.trim() ||
      b.toLowerCase().includes(branchFilter.trim().toLowerCase()),
  );

  const executionMode: SessionExecutionMode = session?.executionMode ?? 'auto';
  const executionLabel =
    executionMode === 'live'
      ? t(language, '实时 CLI', 'Live CLI')
      : executionMode === 'local'
        ? t(language, '仅本地规则', 'Sandbox')
        : t(language, '自动协同', 'Auto');

  const queuedUnreadCount = unreadQueue.filter(
    q => q.status === 'queued',
  ).length;
  const effortMeta =
    EFFORT_LEVELS.find(e => e.value === effort) ?? EFFORT_LEVELS[2]!;
  const effortIndex = EFFORT_LEVELS.findIndex(e => e.value === effort);

  const botWork = useMemo(
    () => groupBotWork(posts, swarmSnapshot?.threads ?? []),
    [posts, swarmSnapshot],
  );

  const postsWithDates = useMemo(() => {
    const out: {
      readonly key: string;
      readonly dateLabel: string | null;
      readonly post: CollabPostRecord;
    }[] = [];
    let lastDayKey = '';
    for (const post of channelTopPosts) {
      if (botWork.groupedRoots.has(post.id)) continue;
      const dayKey = post.createdAt.slice(0, 10);
      const showDate = dayKey !== lastDayKey;
      lastDayKey = dayKey;
      out.push({
        key: post.id,
        dateLabel: showDate
          ? formatRelativeDayLabel(post.createdAt, language)
          : null,
        post,
      });
    }
    return out;
  }, [channelTopPosts, language, botWork]);

  const errorBanner = errorText ? (
    <div
      style={{
        width: 'min(748px, calc(100% - 32px))',
        margin: '10px auto 0',
        padding: '9px 14px',
        borderRadius: 12,
        border: '1px solid var(--cds-hairline-strong)',
        background: 'var(--cds-surface-2)',
        color: 'var(--cds-ink)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        fontSize: 12.5,
      }}
      role="alert"
    >
      <span style={{whiteSpace: 'pre-line', overflowWrap: 'anywhere'}}>
        {errorText}
      </span>
      <button type="button" className="cds-btn is-sm" onClick={onDismissError}>
        {t(language, '关闭', 'Dismiss')}
      </button>
    </div>
  ) : null;

  const composerSeat = (
    <div
      className="mpw-composer-seat"
      ref={composerRef}
      onDragOver={e => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
        }
      }}
      onDrop={handleDrop}
    >
      <div className="mpw-composer-stack">
        {composerDraft.sendError ? errorBanner : null}
        {composerDraft.recoveryLimited ? (
          <div className="mp-pending-comments-bar" role="status">
            {t(
              language,
              '刷新恢复空间不足或不可用。每个窗口最多保存 1 MiB 草稿。部分内容和附件仅保留在当前页面。',
              'Reload recovery storage is full or unavailable. Each window can save up to 1 MiB of drafts. Some content and attachments are kept only on this page.',
            )}
          </div>
        ) : null}
        {previousDrafts.length > 0 ? (
          <div className="mp-pending-comments-bar">
            <button
              type="button"
              className="sd-btn"
              disabled={busy}
              onClick={() => {
                setComposerDraft(current => {
                  const [previous, ...rest] = current.previousDrafts;
                  if (!previous) return current;
                  const {text, attachments, intent} = current;
                  return {
                    ...current,
                    ...previous,
                    previousDrafts:
                      text || attachments.length > 0
                        ? [...rest, {text, attachments, intent}]
                        : rest,
                  };
                });
                inputRef.current?.focus({preventScroll: true});
              }}
            >
              {t(language, '切换到之前的草稿', 'Switch to previous draft')}
            </button>
          </div>
        ) : null}
        {/* Pending Anchored Design Doc Comments Queue Capsule */}
        {queuedComments.length > 0 ? (
          <div
            className="mp-pending-comments-capsule"
            data-testid="composer-pending-comments"
          >
            <div className="mp-pending-comments-bar">
              <button
                type="button"
                className="sd-btn"
                style={{height: 24, fontSize: 11.5}}
                onClick={() => setPendingCommentsExpanded(prev => !prev)}
              >
                <CdsIcon name="BookText" size="xs" />
                <span>
                  {t(
                    language,
                    `${queuedComments.length} 条待应用文档批注`,
                    `${queuedComments.length} ${queuedComments.length === 1 ? 'Comment' : 'Comments'} queued`,
                  )}
                </span>
                <CdsIcon
                  name={pendingCommentsExpanded ? 'CaretDown' : 'CaretRight'}
                  size="xs"
                />
              </button>
              {onApplyQueuedComments ? (
                <button
                  type="button"
                  className="sd-btn is-primary"
                  style={{height: 24, fontSize: 11.5}}
                  disabled={busy || Boolean(readingAttachments)}
                  data-testid="composer-apply-comments-btn"
                  onClick={() => void handleSubmit(true)}
                >
                  {t(language, '立即批量合入文档', 'Apply to Design Doc')}
                </button>
              ) : null}
            </div>
            {pendingCommentsExpanded ? (
              <div className="mp-pending-comment-list">
                {queuedComments.map(({blockId, blockTitle, comment}) => (
                  <div key={comment.id} className="mp-pending-comment-row">
                    <button
                      type="button"
                      className="sd-btn"
                      style={{
                        height: 22,
                        fontSize: 11,
                        flex: '1 1 auto',
                        justifyContent: 'flex-start',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      onClick={() => onOpenTab('doc', {blockId})}
                    >
                      <strong>{blockTitle}</strong>
                      {comment.anchorQuote
                        ? ` · “${comment.anchorQuote.slice(0, 32)}”`
                        : ''}
                      {`: ${comment.text}`}
                    </button>
                    {onToggleCommentQueue ? (
                      <button
                        type="button"
                        className="sd-btn"
                        style={{height: 22, fontSize: 11}}
                        title={t(
                          language,
                          '移出待发送队列',
                          'Remove from queue',
                        )}
                        onClick={() =>
                          void onToggleCommentQueue(blockId, comment.id)
                        }
                      >
                        <CdsIcon name="X" size="xs" />
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Optional Inline Link URL Bar */}
        {linkInputOpen ? (
          <div
            className="sd-card"
            style={{
              marginBottom: 6,
              padding: '8px 10px',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <CdsIcon name="Globe" size="small" />
            <input
              type="url"
              className="sd-input"
              style={{flex: 1}}
              autoFocus
              value={linkUrlDraft}
              onChange={e => setLinkUrlDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleAttachLink();
                }
              }}
              placeholder="https://github.com/... or https://docs..."
            />
            <button
              type="button"
              className="sd-btn is-primary"
              onClick={() => void handleAttachLink()}
            >
              {t(language, '附加链接卡片', 'Attach link')}
            </button>
            <button
              type="button"
              className="sd-btn"
              onClick={() => setLinkInputOpen(false)}
            >
              {t(language, '取消', 'Cancel')}
            </button>
          </div>
        ) : null}

        {/* Optional Inline HTML Mockup Composer */}
        {mockupInputOpen ? (
          <div
            className="sd-card"
            style={{
              marginBottom: 6,
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div
              className="sd-toolbar-row"
              style={{justifyContent: 'space-between'}}
            >
              <strong style={{fontSize: 12}}>
                {t(
                  language,
                  '附加可交互 HTML 原型',
                  'Attach Interactive HTML Mockup',
                )}
              </strong>
              <button
                type="button"
                className="sd-btn"
                onClick={() => setMockupInputOpen(false)}
              >
                {t(language, '关闭', 'Close')}
              </button>
            </div>
            <input
              className="sd-input"
              value={mockupTitleDraft}
              onChange={e => setMockupTitleDraft(e.target.value)}
              placeholder="mockup.html"
            />
            <textarea
              className="sd-doc-editor"
              rows={3}
              value={mockupHtmlDraft}
              onChange={e => setMockupHtmlDraft(e.target.value)}
            />
            <div
              className="sd-toolbar-row"
              style={{justifyContent: 'flex-end'}}
            >
              <button
                type="button"
                className="sd-btn is-primary"
                onClick={attachDraftMockup}
              >
                {t(language, '挂载到消息', 'Attach to message')}
              </button>
            </div>
          </div>
        ) : null}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,video/*,.md,.txt,.json,.ts,.tsx,.js,.jsx,.go,.py,.yaml,.yml,.csv,.pdf,.html,.css"
          style={{display: 'none'}}
          onChange={handleFileInputChange}
        />

        {/* 1:1 MP Context Row (Shown cleanly on Home, hidden in active stream via chat_styles.css) */}
        <div
          className="mp-composer-context-row"
          aria-label="Runtime environment"
        >
          <button
            type="button"
            className="mp-composer-environment"
            id="composer-environment"
            onClick={() => onOpenSettings('models')}
          >
            <CdsIcon name="Laptop" size="small" />
            <span>Local</span>
          </button>

          <button
            ref={workspaceBtnRef}
            type="button"
            className="mp-composer-workspace"
            id="composer-workspace"
            aria-haspopup="menu"
            aria-expanded={activePopup === 'workspace'}
            title={session?.workspacePath || 'Select a folder'}
            onClick={() => {
              void refreshGitInfo();
              openAnchoredPopup('workspace', workspaceBtnRef.current, 240, 230);
            }}
          >
            <CdsIcon name="Folder" size="small" />
            <span id="composer-workspace-label">
              {activeFolderLabel ||
                t(language, '选择项目目录…', 'Select folder…')}
            </span>
          </button>

          {activePopup === 'workspace' ? (
            <div
              className="mp-workspace-menu"
              id="composer-workspace-menu"
              role="menu"
              aria-label="Select working directory"
              style={popupPosToStyle(popupPos)}
            >
              <button
                type="button"
                role="menuitemradio"
                aria-checked={!activeFolderLabel}
                className="mp-workspace-menu-row"
                onClick={() => {
                  setActivePopup(null);
                  onClearWorkspaceFolder?.();
                }}
              >
                <span style={{flex: 1}}>
                  {t(language, '不绑定目录', 'No folder')}
                </span>
                {!activeFolderLabel ? (
                  <CdsIcon
                    name="Check"
                    size="xs"
                    className="mp-workspace-menu-check"
                  />
                ) : null}
              </button>

              {recentFolderList.length > 0 ? (
                <>
                  <div className="mp-workspace-menu-divider" />
                  <div className="mp-workspace-menu-section">
                    {t(language, '最近项目', 'Recent')}
                  </div>
                  {recentFolderList.map(folderPath => {
                    const isSelected = session?.workspacePath === folderPath;
                    return (
                      <button
                        key={folderPath}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isSelected}
                        className="mp-workspace-menu-row"
                        title={folderPath}
                        onClick={() => {
                          setActivePopup(null);
                          if (onSelectWorkspaceFolder) {
                            void onSelectWorkspaceFolder(folderPath);
                          }
                        }}
                      >
                        <span
                          style={{
                            flex: 1,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {repoShortName(folderPath) || folderPath}
                        </span>
                        {isSelected ? (
                          <CdsIcon
                            name="Check"
                            size="xs"
                            className="mp-workspace-menu-check"
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </>
              ) : null}

              <div className="mp-workspace-menu-divider" />
              <button
                type="button"
                role="menuitem"
                className="mp-workspace-menu-row"
                onClick={() => {
                  setActivePopup(null);
                  void onOpenFolderPrompt();
                }}
              >
                <CdsIcon name="FolderPlus" size="small" />
                <span>{t(language, '打开本地文件夹…', 'Open folder…')}</span>
              </button>
            </div>
          ) : null}

          {!workspaceBot && (activeFolderLabel || session) ? (
            <div className="mp-composer-git-context" id="composer-git-context">
              <button
                ref={branchBtnRef}
                type="button"
                className="mp-composer-branch"
                id="composer-branch"
                aria-haspopup="menu"
                aria-expanded={activePopup === 'branch'}
                onClick={() => {
                  void refreshGitInfo();
                  openAnchoredPopup('branch', branchBtnRef.current, 260, 220);
                }}
              >
                <CdsIcon name="GitBranch" size="small" />
                <span id="composer-branch-label">{currentBranch}</span>
              </button>
              <span className="mp-composer-git-divider" aria-hidden="true" />
              <button
                type="button"
                className="mp-composer-worktree"
                id="composer-worktree"
                role="checkbox"
                aria-checked={worktreeEnabled}
                title={t(
                  language,
                  '在隔离 git worktree 中并发执行编码任务',
                  'Work in an isolated git worktree',
                )}
                onClick={() => setWorktreeEnabled(prev => !prev)}
              >
                <span className="mp-worktree-box" aria-hidden="true">
                  <CdsIcon name="Check" size="xs" />
                </span>
                <span>worktree</span>
              </button>
            </div>
          ) : null}

          {activePopup === 'branch' ? (
            <div
              className="mp-branch-menu"
              id="composer-branch-menu"
              role="menu"
              aria-label="Select branch"
              style={popupPosToStyle(popupPos)}
            >
              <div className="mp-branch-menu-search">
                <CdsIcon name="Search" size="small" />
                <input
                  type="search"
                  autoFocus
                  value={branchFilter}
                  onChange={e => setBranchFilter(e.target.value)}
                  placeholder={t(language, '筛选分支…', 'Filter branches…')}
                />
              </div>
              <div className="mp-branch-menu-list">
                {filteredBranches.map(b => (
                  <button
                    key={b}
                    type="button"
                    role="menuitemradio"
                    aria-checked={b === currentBranch}
                    className="mp-branch-menu-row"
                    onClick={() => {
                      setActivePopup(null);
                      if (session?.workspacePath) {
                        void v4Api
                          .checkoutWorkspaceBranch({
                            folderPath: session.workspacePath,
                            branch: b,
                          })
                          .then(() => refreshGitInfo())
                          .catch(() => {});
                      }
                    }}
                  >
                    <span>{b}</span>
                    {b === currentBranch ? (
                      <CdsIcon name="Check" size="xs" />
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <span
            className="mp-composer-additional-folders"
            id="composer-additional-folders"
          >
            {additionalFolders.map(folder => (
              <span key={folder} className="mp-composer-additional-folder">
                <CdsIcon name="Folder" size="small" />
                <span>{repoShortName(folder)}</span>
                <button
                  type="button"
                  aria-label="Remove folder"
                  onClick={() =>
                    setAdditionalFolders(prev => prev.filter(x => x !== folder))
                  }
                >
                  <CdsIcon name="X" size="xs" />
                </button>
              </span>
            ))}
          </span>

          <button
            type="button"
            className="mp-composer-folder-add"
            id="composer-context-folder-add"
            aria-label="Add another folder"
            title={t(language, '添加额外关联目录', 'Add another folder')}
            onClick={() => {
              if (window.forgeops?.pickDirectory) {
                void window.forgeops.pickDirectory().then(picked => {
                  if (picked && !additionalFolders.includes(picked)) {
                    setAdditionalFolders(prev => [...prev, picked]);
                  }
                });
              } else {
                void onOpenFolderPrompt();
              }
            }}
          >
            <CdsIcon name="FolderPlus" size="small" />
          </button>
        </div>

        {/* 1:1 Claude Desktop / Magic Pointer Composer Card */}
        <form
          className="mpw-input-form mp-compact-composer"
          id="composer-form"
          onSubmit={e => {
            e.preventDefault();
            void handleSubmit();
          }}
        >
          <div className="mpw-input-root">
            <div className="mpw-card">
              <div className="mpw-scroll">
                <div className="mpw-input-line">
                  <div
                    className="mpw-grow"
                    style={{minWidth: 0, flex: '1 1 0%', overflow: 'hidden'}}
                  >
                    <textarea
                      ref={inputRef}
                      data-testid="v4-composer-input"
                      className="mpw-input"
                      rows={1}
                      maxLength={12000}
                      value={draft}
                      onChange={e => handleDraftChange(e.target.value)}
                      onPaste={handlePaste}
                      onKeyDown={e => {
                        const native = e.nativeEvent as KeyboardEvent;
                        if (
                          e.key === 'Enter' &&
                          !e.shiftKey &&
                          !native.isComposing &&
                          native.keyCode !== 229
                        ) {
                          e.preventDefault();
                          void handleSubmit();
                        }
                      }}
                      placeholder={
                        hasContent
                          ? t(
                              language,
                              '给主 Agent 发消息，或输入 / 命令',
                              'Message Master Agent, or type /',
                            )
                          : t(
                              language,
                              '今天想推进什么软件目标？',
                              'What would you like to build today?',
                            )
                      }
                      aria-label="Message input"
                    />
                  </div>

                  <button
                    type="submit"
                    data-testid="v4-send-btn"
                    className={`mpw-primary ${busy ? 'is-stop' : ''}`}
                    title={
                      busy
                        ? t(language, '处理中…', 'Running…')
                        : t(language, '发送 (Enter)', 'Send (Enter)')
                    }
                    aria-label={busy ? 'Running' : 'Send'}
                    disabled={
                      busy ||
                      Boolean(readingAttachments) ||
                      (!draft.trim() &&
                        pendingAttachments.length === 0 &&
                        !(queuedComments.length > 0 && onApplyQueuedComments))
                    }
                  >
                    <CdsIcon
                      name={busy ? 'Stop' : 'ArrowReturn'}
                      size="small"
                      strong={!busy}
                    />
                  </button>
                </div>
              </div>

              {/* Pending Attachments INSIDE .mpw-card (1:1 MP DOM position) */}
              {pendingAttachments.length > 0 ? (
                <div
                  className="mp-composer-attachments"
                  id="composer-attachments"
                  aria-label="Attachments"
                >
                  {pendingAttachments.map(att => (
                    <span
                      key={att.id}
                      className={`mchip ${att.kind === 'image' ? 'is-img' : ''}`}
                    >
                      {att.kind === 'image' && att.url ? (
                        <img src={att.url} alt={att.title} />
                      ) : att.kind === 'file' ? (
                        <FileTypeIcon
                          filename={att.fileName ?? att.title}
                          size={14}
                        />
                      ) : att.kind === 'video' ? (
                        <CdsIcon name="Play" size="xs" />
                      ) : att.kind === 'link_preview' ? (
                        <CdsIcon name="Globe" size="xs" />
                      ) : (
                        <CdsIcon name="CodeBlock" size="xs" />
                      )}
                      <small title={att.title}>{att.title}</small>
                      {att.kind === 'file' && att.subtitle ? (
                        <span style={{flexShrink: 0}}>{att.subtitle}</span>
                      ) : null}
                      <button
                        type="button"
                        className="mchip-x"
                        aria-label="Remove attachment"
                        onClick={() =>
                          setPendingAttachments(prev =>
                            prev.filter(x => x.id !== att.id),
                          )
                        }
                      >
                        <CdsIcon name="X" size="xs" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}

              <div className="mpw-row">
                <div className="mpw-tools">
                  <button
                    ref={addBtnRef}
                    type="button"
                    className="mpw-add"
                    id="composer-add"
                    aria-label="Add attachment"
                    aria-haspopup="menu"
                    aria-expanded={activePopup === 'attach'}
                    title={t(
                      language,
                      '添加图片、视频、文件、链接或指令',
                      'Add files, media, links, or commands',
                    )}
                    onClick={() =>
                      openAnchoredPopup('attach', addBtnRef.current, 232, 210)
                    }
                  >
                    <CdsIcon name="Add" size="small" />
                  </button>

                  {activePopup === 'attach' ? (
                    <div
                      className="mp-compact-menu"
                      id="composer-attach-menu"
                      role="menu"
                      aria-label="Add"
                      style={popupPosToStyle(popupPos)}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        className="mp-compact-menu-row"
                        onClick={() => {
                          setActivePopup(null);
                          fileInputRef.current?.click();
                        }}
                      >
                        <span className="mp-menu-icon">
                          <CdsIcon name="Attachment" size="small" />
                        </span>
                        <span className="mp-compact-menu-label">
                          {t(
                            language,
                            '添加文件、图片或视频',
                            'Add files, photos or videos',
                          )}
                        </span>
                        <kbd>Ctrl+U</kbd>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="mp-compact-menu-row"
                        onClick={() => {
                          setActivePopup(null);
                          setLinkInputOpen(true);
                        }}
                      >
                        <span className="mp-menu-icon">
                          <CdsIcon name="Globe" size="small" />
                        </span>
                        <span className="mp-compact-menu-label">
                          {t(language, '附加网址 / 链接', 'Attach URL / link')}
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="mp-compact-menu-row"
                        onClick={() => {
                          setActivePopup(null);
                          setMockupInputOpen(true);
                        }}
                      >
                        <span className="mp-menu-icon">
                          <CdsIcon name="CodeBlock" size="small" />
                        </span>
                        <span className="mp-compact-menu-label">
                          {t(
                            language,
                            '附加 HTML 交互原型',
                            'Attach HTML prototype',
                          )}
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="mp-compact-menu-row"
                        onClick={() => {
                          setActivePopup(null);
                          void onOpenFolderPrompt();
                        }}
                      >
                        <span className="mp-menu-icon">
                          <CdsIcon name="Folder" size="small" />
                        </span>
                        <span className="mp-compact-menu-label">
                          {t(language, '接入工程目录…', 'Add folder…')}
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="mp-compact-menu-row"
                        onClick={() => {
                          setSlashFilter('');
                          setPopupPos(
                            anchorAboveRect(addBtnRef.current, 320, 260),
                          );
                          setActivePopup('slash');
                        }}
                      >
                        <span className="mp-menu-icon">
                          <CdsIcon name="Scroll" size="small" />
                        </span>
                        <span className="mp-compact-menu-label">
                          {t(language, '斜杠工作流指令', 'Slash commands')}
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="mp-compact-menu-row"
                        onClick={() => {
                          setActivePopup(null);
                          onOpenSettings('connectors');
                        }}
                      >
                        <span className="mp-menu-icon">
                          <CdsIcon name="Connectors" size="small" />
                        </span>
                        <span className="mp-compact-menu-label">
                          {t(language, '外部连接器', 'Add connectors')}
                        </span>
                      </button>
                    </div>
                  ) : null}

                  {activePopup === 'slash' ? (
                    <div
                      className="mpw-add-menu mpw-slash-menu"
                      id="composer-add-menu"
                      role="menu"
                      style={popupPosToStyle(popupPos)}
                    >
                      <input
                        type="search"
                        id="composer-slash-search"
                        autoFocus
                        value={slashFilter}
                        onChange={e => setSlashFilter(e.target.value)}
                        placeholder={t(
                          language,
                          '筛选指令 (/prd /spec /ship…)',
                          'Search commands…',
                        )}
                      />
                      <div className="mpw-slash-rows" id="composer-slash-rows">
                        {filteredSlash.map(item => (
                          <button
                            key={item.cmd}
                            type="button"
                            className="mpw-slash-row"
                            onClick={() => {
                              setActivePopup(null);
                              setSlashFilter('');
                              setDraft(
                                language === 'en' && item.templateEn
                                  ? item.templateEn
                                  : item.template,
                              );
                              inputRef.current?.focus();
                            }}
                          >
                            <span className="mpw-slash-text">
                              <span className="mpw-slash-name">{item.cmd}</span>
                              <small>
                                {language === 'en' ? item.descEn : item.descZh}
                              </small>
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  <button
                    ref={mentionBtnRef}
                    type="button"
                    className="mpw-add mp-composer-secondary"
                    id="composer-mention"
                    aria-label="Mention teammate"
                    title={t(language, '@ 召唤团队角色', 'Mention teammate')}
                    aria-expanded={activePopup === 'mention'}
                    onClick={() =>
                      openAnchoredPopup(
                        'mention',
                        mentionBtnRef.current,
                        280,
                        240,
                      )
                    }
                  >
                    <CdsIcon name="Mention" size="small" />
                  </button>

                  {activePopup === 'mention' ? (
                    <div
                      className="mpw-model-menu"
                      role="listbox"
                      aria-label="Mention team member"
                      style={{
                        ...popupPosToStyle(popupPos),
                        minWidth: 270,
                      }}
                    >
                      {agents.map(agent => (
                        <button
                          key={agent.id}
                          type="button"
                          className="mpw-model-row"
                          onClick={() => {
                            setActivePopup(null);
                            setDraft(prev => {
                              const cleaned = prev.endsWith('@')
                                ? prev.slice(0, -1)
                                : prev;
                              return cleaned.trim()
                                ? `${cleaned.trim()} @${agent.handle} `
                                : `@${agent.handle} `;
                            });
                            inputRef.current?.focus();
                          }}
                        >
                          <span className="mpw-model-name">
                            <AgentBrandIcon
                              kernelId={resolveBrandForAgent({
                                avatarKey: agent.avatarKey,
                                bindingKind: agent.bindingKind,
                                providerId: agent.providerId,
                                harnessId: agent.harnessId,
                              })}
                              theme={theme}
                              size={15}
                            />
                            <span className="mpw-model-label">
                              {localizeAgentName(agent, language)} (@
                              {agent.handle})
                            </span>
                          </span>
                          <span className="mpw-model-source">
                            {localizeResolvedModelLabel(
                              agent.resolvedModelLabel,
                              language,
                            )}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}

                  <button
                    ref={permBtnRef}
                    type="button"
                    className="mpw-perm mp-permission-seat"
                    id="composer-permission"
                    aria-haspopup="listbox"
                    aria-expanded={activePopup === 'permission'}
                    title={t(
                      language,
                      '切换执行策略模式',
                      'Agent permissions for this turn',
                    )}
                    onClick={() =>
                      openAnchoredPopup(
                        'permission',
                        permBtnRef.current,
                        220,
                        136,
                      )
                    }
                  >
                    <CdsIcon
                      name="CaretDownSmall"
                      size="xs"
                      className="mpw-perm-chev"
                    />
                    <span className="mpw-perm-label">{executionLabel}</span>
                  </button>

                  {activePopup === 'permission' ? (
                    <div
                      className="mpw-perm-menu mp-permission-menu-seat"
                      id="composer-permission-menu"
                      role="listbox"
                      style={popupPosToStyle(popupPos)}
                    >
                      {(
                        [
                          {
                            id: 'auto',
                            label: t(language, '自动协同 (Auto)', 'Auto'),
                            desc: t(
                              language,
                              '优先真实接入，本地自动兜底',
                              'Route automatically',
                            ),
                          },
                          {
                            id: 'live',
                            label: t(language, '实时 CLI (Live)', 'Live CLI'),
                            desc: t(
                              language,
                              '严格使用真实 API / CLI 内核',
                              'Strict live provider/CLI',
                            ),
                          },
                          {
                            id: 'local',
                            label: t(
                              language,
                              '本地沙箱 (Sandbox)',
                              'Sandbox only',
                            ),
                            desc: t(
                              language,
                              '离线确定性本地推演',
                              'Offline deterministic mode',
                            ),
                          },
                        ] as const
                      ).map(opt => {
                        const isActive = executionMode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="option"
                            aria-selected={isActive}
                            className={`mpw-perm-row ${isActive ? 'is-active' : ''}`}
                            onClick={() => {
                              setActivePopup(null);
                              void onToggleExecutionMode(opt.id);
                            }}
                          >
                            <span className="mpw-perm-row-text">
                              <span className="mpw-perm-action">
                                {opt.label}
                              </span>
                              <small>{opt.desc}</small>
                            </span>
                            <span className="mpw-perm-trail">
                              {isActive ? (
                                <span className="mpw-perm-check">
                                  <CdsIcon name="Check" size="xs" />
                                </span>
                              ) : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>

                {/* Trailing 1:1 MP Model Picker + Effort Slider + Context Ring */}
                <div className="mpw-trailing">
                  <button
                    ref={modelBtnRef}
                    type="button"
                    className="mpw-perm mpw-model"
                    id="composer-model"
                    aria-haspopup="listbox"
                    aria-controls={
                      activePopup === 'model'
                        ? 'composer-model-menu'
                        : undefined
                    }
                    aria-expanded={activePopup === 'model'}
                    onKeyDown={event => {
                      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
                        return;
                      event.preventDefault();
                      const edge = event.key === 'ArrowDown' ? 'first' : 'last';
                      if (activePopup === 'model') {
                        const options = modelOptions();
                        (edge === 'first'
                          ? options[0]
                          : options.at(-1)
                        )?.focus();
                        return;
                      }
                      modelOpeningFocus.current = edge;
                      openAnchoredPopup(
                        'model',
                        modelBtnRef.current,
                        304,
                        260,
                        true,
                      );
                    }}
                    title={t(
                      language,
                      '切换协调模型或查看供应商配置',
                      'Switch model or configure providers',
                    )}
                    onClick={() =>
                      openAnchoredPopup(
                        'model',
                        modelBtnRef.current,
                        304,
                        260,
                        true,
                      )
                    }
                  >
                    {coordinator ? (
                      <AgentBrandIcon
                        kernelId={resolveBrandForAgent({
                          avatarKey: coordinator.avatarKey,
                          bindingKind: coordinator.bindingKind,
                          providerId: coordinator.providerId,
                          harnessId: coordinator.harnessId,
                        })}
                        theme={theme}
                        size={14}
                      />
                    ) : null}
                    <span className="mpw-perm-label" id="composer-model-label">
                      {coordinator?.resolvedModelLabel
                        ? localizeResolvedModelLabel(
                            coordinator.resolvedModelLabel,
                            language,
                          )
                        : t(language, '默认模型', 'Default model')}
                    </span>
                    <CdsIcon
                      name="CaretDownSmall"
                      size="xs"
                      className="mpw-perm-chev"
                    />
                  </button>

                  {activePopup === 'model' ? (
                    <div
                      ref={modelMenuRef}
                      className="mpw-model-menu"
                      id="composer-model-menu"
                      role="listbox"
                      aria-label="Model catalog"
                      onKeyDown={onModelKeyDown}
                      style={{
                        ...popupPosToStyle(popupPos),
                        overflow: 'visible',
                      }}
                    >
                      {effectivePinnedEntries.length === 0 ? (
                        <div className="mpw-model-note">
                          {t(
                            language,
                            '暂无已启用模型，请在设置中添加供应商。',
                            'No models available. Configure providers in Settings.',
                          )}
                        </div>
                      ) : (
                        effectivePinnedEntries.map((entry, idx) => {
                          const isCurrent =
                            coordinator?.bindingKind === entry.bindingKind &&
                            (entry.bindingKind === 'cli_harness'
                              ? coordinator?.harnessId === entry.harnessId &&
                                (!entry.modelId ||
                                  coordinator?.modelId === entry.modelId)
                              : coordinator?.providerId === entry.providerId &&
                                coordinator?.modelId === entry.modelId);
                          const brandId = resolveBrandForAgent({
                            bindingKind: entry.bindingKind,
                            providerId: entry.providerId,
                            harnessId: entry.harnessId,
                          });
                          return (
                            <button
                              key={entry.key}
                              type="button"
                              role="option"
                              aria-selected={isCurrent}
                              aria-keyshortcuts={
                                !isCurrent && idx < 9
                                  ? String(idx + 1)
                                  : undefined
                              }
                              className={`mpw-model-row ${isCurrent ? 'is-active' : ''}`}
                              onClick={() => {
                                closeModelMenu();
                                if (onSelectCoordinatorModel) {
                                  void onSelectCoordinatorModel({
                                    bindingKind: entry.bindingKind,
                                    providerId: entry.providerId ?? null,
                                    modelId: entry.modelId ?? null,
                                    harnessId: entry.harnessId ?? null,
                                  });
                                }
                              }}
                            >
                              <span className="mpw-model-name">
                                <AgentBrandIcon
                                  kernelId={brandId}
                                  theme={theme}
                                  size={14}
                                />
                                <span
                                  className="mpw-model-label"
                                  title={entry.label}
                                >
                                  {entry.label}
                                </span>
                                <span
                                  className="mpw-model-source"
                                  title={entry.provider}
                                >
                                  {entry.provider}
                                </span>
                              </span>
                              {isCurrent ? (
                                <span className="mpw-perm-check">
                                  <CdsIcon name="Check" size="xs" />
                                </span>
                              ) : idx < 9 ? (
                                <kbd className="mpw-model-key">{idx + 1}</kbd>
                              ) : null}
                            </button>
                          );
                        })
                      )}

                      <hr className="mpw-model-divider" />

                      <button
                        type="button"
                        className="mpw-model-row mpw-model-more"
                        aria-expanded={modelMoreOpen}
                        onClick={() => setModelMoreOpen(prev => !prev)}
                      >
                        <span className="mpw-model-name">
                          {t(language, '更多模型 (Pin)', 'More models')}
                        </span>
                        <span className="mpw-model-chevron">
                          <CdsIcon name="CaretRight" size="small" />
                        </span>
                      </button>

                      <button
                        type="button"
                        className="mpw-model-row"
                        onClick={() => {
                          setActivePopup(null);
                          onOpenSettings('models');
                        }}
                      >
                        <span className="mpw-model-name">
                          {t(
                            language,
                            '角色路由与供应商管理…',
                            'Configure providers & roles…',
                          )}
                        </span>
                        <CdsIcon name="Settings" size="xs" />
                      </button>

                      {modelMoreOpen ? (
                        <div
                          className="mpw-model-menu mpw-model-more-panel"
                          role="group"
                          aria-label="More models"
                          style={{
                            left:
                              popupPos.left + 282 + 312 <= window.innerWidth
                                ? popupPos.left + 282
                                : Math.max(12, popupPos.left - 320),
                            ...(popupPos.bottom !== undefined
                              ? {bottom: popupPos.bottom, top: 'auto'}
                              : {
                                  top: Math.max(42, (popupPos.top ?? 200) - 40),
                                }),
                          }}
                        >
                          {modelCatalog.map(entry => {
                            const pinned = effectivePinnedEntries.some(
                              p => p.key === entry.key,
                            );
                            const brandId = resolveBrandForAgent({
                              bindingKind: entry.bindingKind,
                              providerId: entry.providerId,
                              harnessId: entry.harnessId,
                            });
                            return (
                              <button
                                key={entry.key}
                                type="button"
                                role="menuitemcheckbox"
                                aria-checked={pinned}
                                className="mpw-model-pin-row"
                                onClick={() => togglePinModel(entry.key)}
                              >
                                <span className="mpw-model-pin-box">
                                  {pinned ? (
                                    <CdsIcon name="Check" size="xs" />
                                  ) : null}
                                </span>
                                <span className="mpw-model-name">
                                  <AgentBrandIcon
                                    kernelId={brandId}
                                    theme={theme}
                                    size={14}
                                  />
                                  <span
                                    className="mpw-model-label"
                                    title={entry.label}
                                  >
                                    {entry.label}
                                  </span>
                                  <span
                                    className="mpw-model-source"
                                    title={entry.provider}
                                  >
                                    {entry.provider}
                                  </span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <button
                    ref={effortBtnRef}
                    type="button"
                    className="mpw-add mp-composer-secondary"
                    id="composer-effort"
                    aria-label={`Reasoning effort: ${effortMeta.label}`}
                    aria-haspopup="listbox"
                    aria-expanded={activePopup === 'effort'}
                    title={`Reasoning effort: ${effortMeta.label}`}
                    onClick={() =>
                      openAnchoredPopup(
                        'effort',
                        effortBtnRef.current,
                        236,
                        108,
                        true,
                      )
                    }
                  >
                    <span id="composer-effort-label">{effortMeta.label}</span>
                  </button>

                  {activePopup === 'effort' ? (
                    <div
                      className="mpw-perm-menu mp-effort-menu"
                      id="composer-effort-menu"
                      role="dialog"
                      aria-label="Reasoning effort"
                      style={{
                        ...popupPosToStyle(popupPos),
                        padding: '10px 12px',
                      }}
                    >
                      <div className="mp-effort-head">
                        <span className="mp-effort-head-label">Effort</span>
                        <strong className="mp-effort-head-value">
                          {effortMeta.label}
                        </strong>
                        <span
                          className="mp-effort-help"
                          title={effortMeta.description}
                        >
                          <CdsIcon name="Help" size="xs" />
                        </span>
                      </div>
                      <div className="mp-effort-body">
                        <div className="mp-effort-scale">
                          <span>Faster</span>
                          <span>Smarter</span>
                        </div>
                        <div
                          className="mp-effort-track"
                          role="slider"
                          tabIndex={0}
                          aria-label="Reasoning effort"
                          aria-valuemin={1}
                          aria-valuemax={EFFORT_LEVELS.length}
                          aria-valuenow={effortIndex + 1}
                          aria-valuetext={effortMeta.label}
                          onClick={e => {
                            const rect =
                              e.currentTarget.getBoundingClientRect();
                            const usable = rect.width - 16;
                            const ratio =
                              usable > 0
                                ? (e.clientX - rect.left - 8) / usable
                                : 0;
                            const idx = Math.max(
                              0,
                              Math.min(
                                EFFORT_LEVELS.length - 1,
                                Math.round(ratio * (EFFORT_LEVELS.length - 1)),
                              ),
                            );
                            const nextVal = EFFORT_LEVELS[idx]!.value;
                            setEffort(nextVal);
                            try {
                              window.localStorage.setItem(
                                EFFORT_STORAGE_KEY,
                                nextVal,
                              );
                            } catch {
                              // Ignore storage errors.
                            }
                          }}
                          onKeyDown={e => {
                            const delta =
                              e.key === 'ArrowLeft'
                                ? -1
                                : e.key === 'ArrowRight'
                                  ? 1
                                  : 0;
                            if (!delta) return;
                            e.preventDefault();
                            const idx = Math.max(
                              0,
                              Math.min(
                                EFFORT_LEVELS.length - 1,
                                effortIndex + delta,
                              ),
                            );
                            const nextVal = EFFORT_LEVELS[idx]!.value;
                            setEffort(nextVal);
                          }}
                        >
                          <div
                            className="mp-effort-fill"
                            style={{
                              width: `calc(var(--mp-effort-inset) + ${effortIndex / (EFFORT_LEVELS.length - 1)} * (100% - 2 * var(--mp-effort-inset)))`,
                            }}
                          />
                          <div
                            className="mp-effort-thumb"
                            style={{
                              left: `calc(var(--mp-effort-inset) + ${effortIndex / (EFFORT_LEVELS.length - 1)} * (100% - 2 * var(--mp-effort-inset)))`,
                            }}
                          />
                          {EFFORT_LEVELS.map((lvl, idx) => (
                            <i
                              key={lvl.value}
                              className="mp-effort-tick"
                              style={{
                                left: `calc(10px + ${idx / (EFFORT_LEVELS.length - 1)} * (100% - 20px))`,
                              }}
                            />
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {/* 1:1 MP Context Ring using --mp-context-progress + Usage Popover + Breakdown */}
                  <button
                    ref={contextBtnRef}
                    type="button"
                    className="mpw-ring"
                    id="composer-context"
                    aria-label="Context usage"
                    aria-haspopup="dialog"
                    aria-expanded={activePopup === 'usage'}
                    title={`Context ${tokenBreakdown.contextTokens.toLocaleString()} / ${tokenBreakdown.contextWindow.toLocaleString()} tokens`}
                    data-empty={tokenBreakdown.progress <= 0 ? 'true' : 'false'}
                    data-level={tokenBreakdown.level}
                    style={
                      {
                        '--mp-context-progress': String(
                          tokenBreakdown.progress,
                        ),
                      } as React.CSSProperties
                    }
                    onClick={() =>
                      openAnchoredPopup(
                        'usage',
                        contextBtnRef.current,
                        300,
                        86,
                        true,
                      )
                    }
                  >
                    <svg
                      viewBox="0 0 20 20"
                      width="15"
                      height="15"
                      aria-hidden="true"
                    >
                      <circle
                        className="mp-context-track"
                        cx="10"
                        cy="10"
                        r="6.75"
                        pathLength="100"
                      />
                      <circle
                        className="mp-context-value"
                        cx="10"
                        cy="10"
                        r="6.75"
                        pathLength="100"
                      />
                    </svg>
                  </button>

                  {activePopup === 'usage' ? (
                    <div
                      className="mp-usage-popover"
                      id="composer-usage-popover"
                      role="dialog"
                      aria-label="Model usage for this session"
                      style={popupPosToStyle(popupPos)}
                    >
                      <button
                        type="button"
                        className="mp-usage-head"
                        aria-expanded={usageDetailsOpen}
                        aria-controls="composer-usage-breakdown"
                        onClick={() => setUsageDetailsOpen(prev => !prev)}
                      >
                        <span className="mp-usage-head-label">
                          Context window
                        </span>
                        <span className="mp-usage-head-value">
                          {compactTokenCount(tokenBreakdown.contextTokens)} /{' '}
                          {compactTokenCount(tokenBreakdown.contextWindow)} (
                          {Math.round(tokenBreakdown.ratio)}%)
                        </span>
                        <CdsIcon
                          name="CaretRight"
                          size="xs"
                          className="mp-usage-chev"
                        />
                      </button>

                      <div className="mp-usage-bar">
                        <span
                          className="mp-usage-seg is-system"
                          data-kind="system"
                          style={{
                            width: `${(tokenBreakdown.systemTokens / tokenBreakdown.contextWindow) * 100}%`,
                          }}
                        />
                        <span
                          className="mp-usage-seg is-messages"
                          data-kind="messages"
                          style={{
                            width: `${(tokenBreakdown.messageTokens / tokenBreakdown.contextWindow) * 100}%`,
                          }}
                        />
                        <span
                          className="mp-usage-seg is-memory"
                          data-kind="memory"
                          style={{
                            width: `${(tokenBreakdown.memoryTokens / tokenBreakdown.contextWindow) * 100}%`,
                          }}
                        />
                        <span
                          className="mp-usage-seg is-tools"
                          data-kind="tools"
                          style={{
                            width: `${(tokenBreakdown.attachmentTokens / tokenBreakdown.contextWindow) * 100}%`,
                          }}
                        />
                        <span
                          className="mp-usage-seg is-spacer"
                          style={{flex: '1 1 auto'}}
                        />
                        <span
                          className="mp-usage-seg is-autocompact"
                          data-kind="autocompact"
                          style={{
                            width: `${(tokenBreakdown.autocompactBuffer / tokenBreakdown.contextWindow) * 100}%`,
                          }}
                        />
                      </div>
                    </div>
                  ) : null}

                  {activePopup === 'usage' && usageDetailsOpen ? (
                    <div
                      className="mp-usage-popover mp-usage-breakdown"
                      id="composer-usage-breakdown"
                      role="dialog"
                      aria-label="Context window breakdown"
                      style={{
                        left: Math.max(12, popupPos.left - 312),
                        ...(popupPos.bottom !== undefined
                          ? {bottom: popupPos.bottom, top: 'auto'}
                          : {top: Math.max(42, (popupPos.top ?? 200) - 140)}),
                      }}
                    >
                      <div className="mp-usage-head">
                        <span>Context window</span>
                        <span className="mp-usage-head-value">
                          {compactTokenCount(tokenBreakdown.contextTokens)} /{' '}
                          {compactTokenCount(tokenBreakdown.contextWindow)}
                        </span>
                      </div>
                      {(
                        [
                          {
                            kind: 'system',
                            label: 'System & Spec IR',
                            value: tokenBreakdown.systemTokens,
                          },
                          {
                            kind: 'messages',
                            label: 'Channel messages',
                            value: tokenBreakdown.messageTokens,
                          },
                          {
                            kind: 'memory',
                            label: 'Live Design Doc',
                            value: tokenBreakdown.memoryTokens,
                          },
                          {
                            kind: 'tools',
                            label: 'Attachments & files',
                            value: tokenBreakdown.attachmentTokens,
                          },
                          {
                            kind: 'autocompact',
                            label: 'Autocompact buffer',
                            value: tokenBreakdown.autocompactBuffer,
                          },
                          {
                            kind: 'available',
                            label: 'Free space',
                            value: tokenBreakdown.freeSpace,
                          },
                        ] as const
                      ).map(row => {
                        const pct = (
                          (row.value / tokenBreakdown.contextWindow) *
                          100
                        ).toFixed(1);
                        return (
                          <div
                            key={row.kind}
                            className="mp-usage-row mp-usage-context-row"
                            data-kind={row.kind}
                          >
                            <span className="mp-usage-row-label">
                              <span
                                className="mp-usage-swatch"
                                data-kind={row.kind}
                              />
                              <span>{row.label}</span>
                            </span>
                            <span className="mp-usage-row-value">
                              <span>{compactTokenCount(row.value)}</span>
                              <span className="mp-usage-row-pct">{pct}%</span>
                            </span>
                          </div>
                        );
                      })}
                      <div className="mp-usage-divider" />
                      <div className="mp-usage-section">
                        <span className="mp-usage-section-label">
                          {t(
                            language,
                            '点击上下文环即可在右侧查看 Design Doc',
                            'Click Design Doc tab to edit Spec context',
                          )}
                        </span>
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        </form>
      </div>
    </div>
  );

  return (
    <section
      className="mpw-conversation"
      id="view-chat"
      data-home={!hasContent ? 'true' : 'false'}
      data-has-messages={hasContent ? 'true' : 'false'}
      data-testid="v4-master-chat"
    >
      <header className="mpw-header" ref={headerRef}>
        <div className="mpw-title-row">
          <div className="mpw-title-cluster">
            <b className="mpw-title" id="chat-title">
              {session
                ? localizeSessionTitle(session.title, language)
                : t(language, '新建研发流程', 'New workflow')}
            </b>
            {activeFolderLabel && !/^sdlc-v4-demo-/i.test(activeFolderLabel) ? (
              <span className="mp-chat-project">
                <span>{activeFolderLabel}</span>
              </span>
            ) : null}
          </div>

          <div className="mpw-header-actions">
            {(superagentOverview?.stats24h.totalNeedsYou ?? 0) > 0 &&
            onOpenAttentionPage ? (
              <button
                type="button"
                className="cds-header-pill is-attention"
                data-testid="header-needs-you-pill"
                onClick={onOpenAttentionPage}
              >
                <span className="cds-attention-dot" aria-hidden="true" />
                <span>
                  {t(
                    language,
                    `${superagentOverview?.stats24h.totalNeedsYou ?? 0} 项待拍板`,
                    `${superagentOverview?.stats24h.totalNeedsYou ?? 0} need you`,
                  )}
                </span>
              </button>
            ) : null}

            {twinGraph && !workspaceBot && onOpenTwinPage ? (
              <button
                type="button"
                className="cds-header-pill"
                data-testid="header-twin-graph-pill"
                onClick={onOpenTwinPage}
                title={t(
                  language,
                  '查看 PM 细粒度单 Worker 双生检查点图',
                  'Inspect single-executor Twin Checkpoint Graph',
                )}
              >
                <span>
                  {t(language, '双生图', 'Twin Graph')}{' '}
                  {twinGraph.totalCheckpoints > 0
                    ? `${twinGraph.passedCheckpoints}/${twinGraph.totalCheckpoints}`
                    : t(language, '待拆解', 'No plan')}
                </span>
              </button>
            ) : null}

            {collabDoc && !workspaceBot ? (
              <button
                type="button"
                className={`cds-header-pill ${inspectorOpen && (activeTab === 'doc' || activeTab === 'board' || activeTab === 'code') ? 'is-active' : ''}`}
                data-testid="v4-open-doc-btn"
                onClick={() => onOpenTab('doc')}
              >
                <span>{t(language, '协作文档', 'Design Doc')}</span>
              </button>
            ) : null}

            {queuedUnreadCount > 0 ? (
              <button
                type="button"
                className="cds-header-pill"
                disabled={busy}
                onClick={() => void onDrainUnreadQueue()}
              >
                <span>
                  {t(
                    language,
                    `队列 ${queuedUnreadCount}`,
                    `Queue ${queuedUnreadCount}`,
                  )}
                </span>
              </button>
            ) : null}

            <button
              type="button"
              className={`mp-thread-action ${threadMenuOpen ? 'is-on' : ''}`}
              id="thread-more"
              aria-label="More options"
              title={t(language, '更多操作', 'More options')}
              aria-haspopup="menu"
              aria-expanded={threadMenuOpen}
              onClick={() => setThreadMenuOpen(prev => !prev)}
            >
              <CdsIcon name="DotsVertical" size="small" />
            </button>
          </div>
        </div>

        {threadMenuOpen ? (
          <div
            className="mp-thread-menu"
            role="menu"
            style={{top: 44, right: 16}}
          >
            <button
              type="button"
              disabled={busy || !channelTopPosts.length}
              onClick={() => {
                setThreadMenuOpen(false);
                const last = channelTopPosts.at(-1);
                if (last) void onPostHistory('fork', last);
              }}
            >
              {t(language, '分叉会话', 'Fork')}
            </button>
            <button
              type="button"
              onClick={() => {
                setThreadMenuOpen(false);
                void onDemoRun();
              }}
            >
              <span>
                {t(language, '一键初始化协同示例', 'Initialize demo workflow')}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setThreadMenuOpen(false);
                void onOpenFolderPrompt();
              }}
            >
              <span>
                {t(language, '关联本地代码目录', 'Link local repository')}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setThreadMenuOpen(false);
                onOpenSettings('models');
              }}
            >
              <span>
                {t(
                  language,
                  '配置模型供应商与角色绑定…',
                  'Configure providers & agent roles…',
                )}
              </span>
            </button>
          </div>
        ) : null}
      </header>

      {/* Quiet Parallel Workflow Switcher Strip: only appears when >= 2 parallel workflows exist */}
      {hasContent &&
      (superagentOverview?.workflows.length ?? 0) >= 2 &&
      onSelectSessionId ? (
        <div
          className="cds-parallel-strip"
          data-testid="parallel-workflows-strip"
        >
          <div className="cds-parallel-strip-left">
            <span style={{color: 'var(--cds-ink-muted)', flexShrink: 0}}>
              {t(language, '并行流程', 'Parallel')}
            </span>
            <div className="cds-parallel-strip-pills">
              {superagentOverview!.workflows.slice(0, 4).map(wf => {
                const isCur = wf.sessionId === session?.id;
                return (
                  <button
                    key={wf.sessionId}
                    type="button"
                    className={`cds-header-pill ${isCur ? 'is-active' : wf.needsYouCount > 0 ? 'is-attention' : ''}`}
                    style={{height: 24, padding: '0 9px', fontSize: 11.5}}
                    onClick={() => onSelectSessionId(wf.sessionId)}
                  >
                    {wf.needsYouCount > 0 && !isCur ? (
                      <span className="cds-attention-dot" aria-hidden="true" />
                    ) : null}
                    <span
                      style={{
                        maxWidth: 160,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {localizeSessionTitle(wf.title, language)}
                    </span>
                    <span style={{opacity: 0.72}}>
                      {wf.passedCheckpoints}/{wf.totalCheckpoints}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      <div className="mpw-scrollbody">
        {composerDraft.sendError ? null : errorBanner}

        {!hasContent ? (
          <section
            className="mp-studio-home"
            id="studio-home"
            aria-label="Studio home"
            data-testid="v4-home-empty"
          >
            <header className="mp-home-heading">
              <StarburstMark size={44} prismatic spinning={busy} />
              <span className="ac-home-master-pill">
                <span className="ac-home-master-dot" aria-hidden="true" />
                <span>
                  {t(
                    language,
                    '单入口工程总管 · 后台多 Agent 自动协同',
                    'Single Master Agent · Autonomous Background Crew',
                  )}
                </span>
              </span>
              <h1
                id="studio-home-title"
                style={{fontFamily: "'Anthropic Serif', Georgia, serif"}}
              >
                {workspaceBot
                  ? t(
                      language,
                      '哪些项目需要你关注？',
                      'What needs your attention?',
                    )
                  : t(
                      language,
                      '今天想推进哪条软件研发流程？',
                      'What software shall we build today?',
                    )}
              </h1>
              <p className="ac-home-subtitle">
                {t(
                  language,
                  '你只需与主 Agent 对话，需求拆解、架构讨论、代码改动与独立验收交由后台团队自动流转。',
                  'Talk only to the Master Agent. Specs, architecture meetings, code changes, and independent verification flow automatically behind the scenes.',
                )}
              </p>
            </header>
            {workspaceBot && (
              <div className="cds-bot-starters">
                {[
                  t(
                    language,
                    '我正在推进哪些项目？',
                    'Which projects am I working on?',
                  ),
                  t(
                    language,
                    '哪些事项需要我确认？',
                    'Which decisions need my input?',
                  ),
                ].map(content => (
                  <button
                    key={content}
                    type="button"
                    className="cds-btn"
                    disabled={busy}
                    onClick={() =>
                      void onPostMessage({
                        channelId: currentChannel?.id ?? activeChannel,
                        content,
                        intent: {id: crypto.randomUUID()},
                      })
                    }
                  >
                    {content}
                  </button>
                ))}
              </div>
            )}
          </section>
        ) : (
          /* Authentic Claude Desktop Editorial Conversation Stream (7-stop non-linear scroll fade) */
          <div
            className="mpw-stream cds-scroll-fade-y"
            id="stream"
            ref={streamViewportRef}
            onWheel={() => {
              lastUserScrollAtRef.current = performance.now();
            }}
            onTouchMove={() => {
              lastUserScrollAtRef.current = performance.now();
            }}
            onScroll={e => {
              const el = e.currentTarget;
              isNearBottomRef.current =
                el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
            }}
          >
            {offscreenApprovalIds.length > 0 ? (
              <button
                type="button"
                className="sd-offscreen-approval-pill"
                data-testid="sd-offscreen-approval-pill"
                onClick={() => {
                  const firstId = offscreenApprovalIds[0];
                  if (!firstId || !streamViewportRef.current) return;
                  const target = streamViewportRef.current.querySelector(
                    `[data-pending-approval-id="${firstId}"]`,
                  );
                  target?.scrollIntoView({behavior: 'smooth', block: 'center'});
                }}
              >
                <span>
                  {t(
                    language,
                    `视口外有 ${offscreenApprovalIds.length} 条待拍板，点击定位`,
                    `${offscreenApprovalIds.length} pending decision(s) — jump`,
                  )}
                </span>
              </button>
            ) : null}

            <div className="cds-chat-column" data-testid="v4-chat-stream">
              {/* Inline Single-Executor Twin Checkpoint Card (solvable directly inside Master Chat) */}
              {twinGraph && !workspaceBot && twinGraph.totalCheckpoints > 0 ? (
                <div
                  className="cds-inline-twin-card"
                  data-testid="inline-twin-checkpoint-card"
                >
                  <div className="cds-inline-twin-top">
                    <div className="cds-inline-twin-title">
                      <span className="cds-attention-dot" aria-hidden="true" />
                      <span>
                        {twinGraph.source === 'demo'
                          ? t(language, '检查点演示', 'Checkpoint demo')
                          : t(language, '工程检查点', 'Project checkpoints')}
                      </span>
                    </div>
                    <span className="cds-inline-twin-sub">
                      {twinGraph.passedCheckpoints}/{twinGraph.totalCheckpoints}{' '}
                      {t(language, '检查点', 'checkpoints')} · rev{' '}
                      {twinGraph.revision}
                    </span>
                  </div>
                  <div className="cds-progress-track">
                    <div
                      className="cds-progress-fill"
                      style={{
                        width: `${Math.round((twinGraph.passedCheckpoints / Math.max(1, twinGraph.totalCheckpoints)) * 100)}%`,
                      }}
                    />
                  </div>
                  <div className="cds-inline-twin-actions">
                    <span
                      style={{fontSize: 12, color: 'var(--cds-ink-secondary)'}}
                    >
                      {t(
                        language,
                        '查看任务计划、执行记录和人工确认。',
                        'Review the task plan, execution records, and manual confirmations.',
                      )}
                    </span>
                    <div style={{display: 'flex', gap: 6}}>
                      {onAdvanceTwin &&
                      twinGraph.activeNodeId &&
                      (twinGraph.source === 'demo' ||
                        twinGraph.executor.status !== 'working') ? (
                        <button
                          type="button"
                          className="cds-btn is-sm"
                          data-testid="inline-twin-advance-btn"
                          disabled={busy}
                          onClick={() => void onAdvanceTwin()}
                        >
                          {t(language, '确认当前检查点', 'Confirm checkpoint')}
                        </button>
                      ) : null}
                      {onOpenTwinPage ? (
                        <button
                          type="button"
                          className="cds-btn is-sm is-primary"
                          data-testid="inline-twin-open-btn"
                          onClick={onOpenTwinPage}
                        >
                          {t(language, '查看双生图', 'Open Twin Graph')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}

              {postsWithDates.length === 0 && !historyMarker ? (
                <SlackChannelWelcome
                  channelTitle={
                    session
                      ? localizeSessionTitle(session.title, language)
                      : t(language, '新建研发流程', 'New workflow')
                  }
                  theme={theme}
                  language={language}
                  busy={busy}
                  onSelectPrompt={prompt => {
                    sentDrafts.current.add(draftBuffer);
                    void onPostMessage({
                      channelId: currentChannel?.id ?? activeChannel,
                      content: prompt,
                      intent: {id: crypto.randomUUID()},
                    });
                  }}
                />
              ) : null}

              {postsWithDates
                .filter(({post}) => {
                  if (!selectedPhaseFilter) return true;
                  const sw = post.attachments.find(
                    a => a.kind === 'swarm_thread',
                  );
                  if (!sw) return true;
                  const live = swarmSnapshot?.threads.find(
                    th => th.threadId === sw.swarmThreadId,
                  );
                  const phase = live?.phaseId ?? sw.swarmPhase;
                  return phase === selectedPhaseFilter;
                })
                .map(({key, dateLabel, post}) => {
                  const threadMeta = threadMetaByRoot.get(post.id);
                  const replyCount = threadMeta?.count ?? post.replyCount ?? 0;
                  const swarmAtt = post.attachments.find(
                    a => a.kind === 'swarm_thread',
                  );
                  const liveSwarm = swarmAtt?.swarmThreadId
                    ? swarmSnapshot?.threads.find(
                        th => th.threadId === swarmAtt.swarmThreadId,
                      )
                    : undefined;
                  const morandiColor =
                    liveSwarm?.colorToken ?? swarmAtt?.swarmColor ?? null;
                  const imageAtts = post.attachments.filter(
                    a => a.kind === 'image' && Boolean(a.url),
                  );
                  const legacyMeetingAtt = post.attachments.find(
                    a => a.kind === 'meeting_card',
                  );
                  const otherAtts = post.attachments.filter(
                    a =>
                      !(a.kind === 'image' && Boolean(a.url)) &&
                      a.kind !== 'meeting_card' &&
                      a.kind !== 'swarm_thread' &&
                      a.kind !== 'bot_summary' &&
                      a.kind !== 'workspace_project' &&
                      a.kind !== 'tool_trace' &&
                      a.kind !== 'prompt_suggestions',
                  );
                  const timeStr = new Date(post.createdAt).toLocaleTimeString(
                    language === 'en' ? 'en-US' : 'zh-CN',
                    {
                      hour: '2-digit',
                      minute: '2-digit',
                      hour12: language === 'en',
                    },
                  );
                  const isHuman = post.authorKind === 'human';
                  const messageActions = (
                    <MessageActions
                      post={post}
                      timeLabel={timeStr}
                      language={language}
                      busy={busy}
                      lastPostId={channelTopPosts.at(-1)?.id}
                      onHistory={onPostHistory}
                      focusComposer={() => inputRef.current?.focus()}
                    />
                  );
                  const humanAtts = isHuman
                    ? post.attachments.filter(
                        att =>
                          (att.kind === 'image' && Boolean(att.url)) ||
                          att.kind === 'file',
                      )
                    : [];
                  const work = botWork.groups.get(post.id);

                  return (
                    <div key={key}>
                      {dateLabel ? (
                        <div className="cds-date-sep">
                          <span>{dateLabel}</span>
                        </div>
                      ) : null}

                      {isHuman ? (
                        <article
                          className="cds-turn-user"
                          data-testid={`collab-post-${post.id}`}
                          tabIndex={focusPostId === post.id ? -1 : undefined}
                        >
                          <div className="cds-user-bubble">
                            <MpMarkdown
                              text={post.content}
                              onMentionClick={handle => {
                                const clean = handle.startsWith('@')
                                  ? handle
                                  : `@${handle}`;
                                setDraft(prev =>
                                  prev.includes(clean)
                                    ? prev
                                    : prev.trim()
                                      ? `${prev.trim()} ${clean} `
                                      : `${clean} `,
                                );
                                inputRef.current?.focus();
                              }}
                              onImageClick={(src, alt) =>
                                setLightbox({src, alt})
                              }
                            />
                          </div>
                          {humanAtts.length > 0 ? (
                            <div className="sd-feed-attachments">
                              {humanAtts.map(att => (
                                <RichMediaAttachment
                                  key={att.id}
                                  postId={post.id}
                                  attachment={att}
                                  busy={busy}
                                  language={language}
                                  onOpenTab={onOpenTab}
                                  onZoomImage={(src, alt) =>
                                    setLightbox({src, alt})
                                  }
                                />
                              ))}
                            </div>
                          ) : null}
                          {messageActions}
                        </article>
                      ) : (
                        <article
                          className="cds-turn-assistant"
                          data-testid={`collab-post-${post.id}`}
                        >
                          <div className="cds-assistant-meta">
                            <span
                              className="cds-assistant-spark"
                              data-role={
                                /architect|架构/i.test(
                                  `${post.authorId} ${post.authorName}`,
                                )
                                  ? 'architect'
                                  : /pm|product|产品/i.test(
                                        `${post.authorId} ${post.authorName}`,
                                      )
                                    ? 'pm'
                                    : /coder|builder|dev|实现/i.test(
                                          `${post.authorId} ${post.authorName}`,
                                        )
                                      ? 'coder'
                                      : /review|qa|test|审校/i.test(
                                            `${post.authorId} ${post.authorName}`,
                                          )
                                        ? 'reviewer'
                                        : 'master'
                              }
                              aria-hidden="true"
                            >
                              <CdsIcon name="Sparkle" size="xs" />
                            </span>
                            <button
                              type="button"
                              className="cds-assistant-name"
                              onClick={() =>
                                onOpenTab('profile', {memberId: post.authorId})
                              }
                              title={localizeResolvedModelLabel(
                                post.modelLabel,
                                language,
                              )}
                            >
                              {localizeAgentName(
                                {
                                  id: post.authorId,
                                  displayName: post.authorName,
                                },
                                language,
                              )}
                            </button>
                            <HistoricalQueryAction
                              post={post}
                              language={language}
                              busy={busy}
                              onRecover={onRecoverWorkspaceQuery}
                            />
                            {swarmAtt ? (
                              <span className="cds-assistant-lens-pill">
                                {morandiColor ? (
                                  <span
                                    className={`sl-morandi-dot is-${morandiColor}`}
                                    aria-hidden="true"
                                  />
                                ) : null}
                                <span>
                                  {liveSwarm?.title ?? swarmAtt.title}
                                </span>
                              </span>
                            ) : null}
                            {post.threadStatus === 'resolved' ? (
                              <span className="sd-pill is-success">
                                {t(language, '已确认', 'Resolved')}
                              </span>
                            ) : null}
                          </div>

                          <div className="cds-editorial-body">
                            <MpMarkdown
                              text={post.content}
                              onMentionClick={handle => {
                                const clean = handle.startsWith('@')
                                  ? handle
                                  : `@${handle}`;
                                setDraft(prev =>
                                  prev.includes(clean)
                                    ? prev
                                    : prev.trim()
                                      ? `${prev.trim()} ${clean} `
                                      : `${clean} `,
                                );
                                inputRef.current?.focus();
                              }}
                              onImageClick={(src, alt) =>
                                setLightbox({src, alt})
                              }
                            />

                            <BotProjectReferences
                              post={post}
                              language={language}
                              onOpenProject={onOpenProjectReference}
                            />
                            {swarmAtt ? (
                              <SwarmThreadCard
                                attachment={swarmAtt}
                                liveThread={liveSwarm}
                                replyCount={replyCount}
                                language={language}
                                busy={busy}
                                onOpenThread={() =>
                                  onOpenTab('thread', {threadId: post.id})
                                }
                                onLaunchNativeTerminal={onLaunchThreadTerminal}
                                onResumeThread={onResumeSwarmThread}
                              />
                            ) : legacyMeetingAtt ? (
                              <div className="cds-thread-disclosure">
                                <button
                                  type="button"
                                  className="cds-thread-link-btn"
                                  data-testid="sd-swarm-open-btn"
                                  onClick={() =>
                                    onOpenTab('thread', {threadId: post.id})
                                  }
                                >
                                  {legacyMeetingAtt.meetingTitle ||
                                    legacyMeetingAtt.title}
                                </button>
                              </div>
                            ) : null}

                            {imageAtts.length > 0 ? (
                              <div
                                className={
                                  imageAtts.length >= 2
                                    ? 'sd-image-grid'
                                    : 'sd-feed-attachments'
                                }
                              >
                                {imageAtts.map(att => (
                                  <RichMediaAttachment
                                    key={att.id}
                                    postId={post.id}
                                    attachment={att}
                                    busy={busy}
                                    language={language}
                                    onOpenTab={onOpenTab}
                                    onZoomImage={(src, alt) =>
                                      setLightbox({src, alt})
                                    }
                                  />
                                ))}
                              </div>
                            ) : null}

                            {otherAtts.length > 0 ? (
                              <div className="sd-feed-attachments">
                                {otherAtts.map(att => (
                                  <RichMediaAttachment
                                    key={att.id}
                                    postId={post.id}
                                    attachment={att}
                                    busy={busy}
                                    language={language}
                                    onOpenTab={onOpenTab}
                                    onSelectPollOption={onSelectPollOption}
                                    onSaveMockupHtml={onSaveMockupHtml}
                                    onZoomImage={(src, alt) =>
                                      setLightbox({src, alt})
                                    }
                                  />
                                ))}
                              </div>
                            ) : null}
                          </div>

                          <div
                            className={`cds-turn-actions ${!swarmAtt && replyCount > 0 ? 'has-replies' : ''}`}
                          >
                            <button
                              type="button"
                              className="cds-quiet-action"
                              data-testid={`open-thread-${post.id}`}
                              onClick={() =>
                                onOpenTab('thread', {threadId: post.id})
                              }
                            >
                              <CdsIcon name="Chat" size="xs" />
                              <span>
                                {replyCount > 0
                                  ? `${replyCount} ${t(language, '条回复', 'replies')}`
                                  : t(language, '线程', 'Thread')}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="cds-quiet-action"
                              onClick={() =>
                                void onToggleResolveThread(
                                  post.id,
                                  post.threadStatus === 'resolved'
                                    ? 'open'
                                    : 'resolved',
                                )
                              }
                            >
                              <CdsIcon name="Check" size="xs" />
                              <span>
                                {post.threadStatus === 'resolved'
                                  ? t(language, '重开', 'Reopen')
                                  : t(language, '确认', 'Resolve')}
                              </span>
                            </button>
                          </div>
                          {messageActions}
                        </article>
                      )}
                      {work && (
                        <BotWorkGroup
                          work={work}
                          language={language}
                          busy={busy}
                          onOpen={rootId =>
                            onOpenTab('thread', {threadId: rootId})
                          }
                          onLaunchNativeTerminal={onLaunchThreadTerminal}
                          onResumeThread={onResumeSwarmThread}
                          onOpenProject={onOpenProjectReference}
                          onContinueFailedEdit={(threadId, paths) =>
                            prepareScopedBotCommand(
                              scopedEditResumePrefix(threadId, paths),
                              true,
                            )
                          }
                          onRevalidateFailedEdit={threadId =>
                            prepareScopedBotCommand(
                              scopedEditRevalidationCommand(threadId),
                            )
                          }
                        />
                      )}
                    </div>
                  );
                })}

              {historyMarker && (
                <div className="history-marker" role="group">
                  <span>
                    {historyMarker.state === 'rewound'
                      ? t(language, '已回退到这里', 'Rewound here')
                      : t(language, '已撤销回退', 'Rewind undone')}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void onPostHistory(
                        historyMarker.state === 'rewound' ? 'undo' : 'redo',
                        historyMarker,
                      )
                    }
                  >
                    {historyMarker.state === 'rewound'
                      ? t(language, '撤销回退', 'Undo rewind')
                      : t(language, '重新回退', 'Redo rewind')}
                  </button>
                </div>
              )}

              {/* Collapsible Execution Traces */}
              {messages
                .filter(m => m.traceItems && m.traceItems.length > 0)
                .map(msg => (
                  <div
                    key={msg.id}
                    style={{
                      paddingLeft: 28,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    {msg.traceItems && msg.traceItems.length > 0 ? (
                      <TraceDisclosure
                        items={msg.traceItems}
                        summary={msg.content.slice(0, 72)}
                        language={language}
                      />
                    ) : null}
                  </div>
                ))}

              {busy ? (
                <div className="mp-chat-turn-status" style={{paddingLeft: 28}}>
                  <span className="mp-chat-thinking-mark">
                    <StarburstMark size={16} spinning />
                  </span>
                  <span className="mp-chat-turn-status-copy">
                    <span className="mp-chat-turn-status-label">
                      {t(
                        language,
                        '主 Super-Agent 正在静默协同并同步产物…',
                        'Master Super-Agent is coordinating quietly…',
                      )}
                    </span>
                  </span>
                </div>
              ) : null}

              {pendingCommandApprovals.map(approval => (
                <SlackInlineApprovalRow
                  key={approval.approvalId}
                  approval={approval}
                  theme={theme}
                  language={language}
                  busy={busy}
                  onResolve={onResolveCommandApproval}
                />
              ))}

              <div ref={streamEndRef} />
            </div>
          </div>
        )}

        {composerSeat}
        {!hasContent && !workspaceBot ? (
          <div className="sd-home-quiet-hint">
            <button
              type="button"
              data-testid="v4-demo-run-btn"
              disabled={busy}
              onClick={() => void onDemoRun()}
            >
              {t(language, '一键开启协同示例', 'Start collaborative demo')}
            </button>
            {' · '}
            <button
              type="button"
              data-testid="v4-open-folder-btn"
              disabled={busy}
              onClick={() => void onOpenFolderPrompt()}
            >
              {t(language, '关联本地仓库', 'Open local repository')}
            </button>
            {' · '}
            <button type="button" onClick={() => onOpenSettings('models')}>
              {t(
                language,
                `配置模型与专职角色 (${agents.length || 5})`,
                `Configure models & specialists (${agents.length || 5})`,
              )}
            </button>
          </div>
        ) : null}
      </div>

      {lightbox ? (
        <div
          className="sd-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setLightbox(null)}
        >
          <img src={lightbox.src} alt={lightbox.alt} />
        </div>
      ) : null}
    </section>
  );
}
