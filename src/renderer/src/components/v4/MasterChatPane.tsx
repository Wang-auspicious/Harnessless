import {ApprovalReceipt} from './approval/ApprovalReceipt.tsx';
import {ChatApprovalDock} from './approval/ChatApprovalDock.tsx';
import type {SuperAgentAttentionItem} from '../../../../shared/twin-checkpoint-types.ts';
import {SLASH_COMMANDS} from './composer-commands.ts';
import {
  ComposerAddMenu,
  composerCommands,
  useComposerSkills,
} from './ComposerAddMenu.tsx';
import {ComposerRunControls} from './ComposerRunControls.tsx';
import {RunErrorAlert} from './RunErrorAlert.tsx';
import {
  anchorAboveRect,
  popupPosToStyle,
  type AnchoredPopupPos,
} from './composer-popup.ts';
import {postToolActivity} from './post-tool-activity.ts';
import {
  ConversationFiles,
  ConversationFileReceipts,
  fileReceipt,
} from './ConversationFileReceipts.tsx';
import {postTurnTails} from './turn-file-activity.ts';
import {useTranscriptView} from './transcript-view.ts';
import {TranscriptViewMenu} from './TranscriptViewMenu.tsx';
import {buildComposerModels, isUnavailableCliModel} from './composer-models.ts';
import {
  ComposerInput,
  ComposerContext,
  ComposerSeat,
  useComposerRun,
  hasCliEffort,
} from './ConversationComposer.tsx';
import type {ConversationRunOptions} from '../../../../shared/v4-types.ts';
import type {ChatReasoningEffort} from '../../../../shared/v4-types.ts';
import type {ChannelHistoryMarker} from '../../../../shared/v4-types.ts';
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type ReactElement,
  type SetStateAction,
} from 'react';
import {resolveApiMediaUrl, v4Api, v4Fetch} from '../../api/v4-client.ts';
import type {ChannelSendIntent, ChatDrafts} from './chat-drafts.ts';
import type {
  AgentPersonaRecord,
  ArtifactPin,
  BotDelegationSpan,
  ChiefToolLiveEvent,
  ChiefTurnLiveState,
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
  TurnDiffSnapshot,
  UnifiedThreadProjection,
  UnreadQueueItem,
  WorkspaceGitInfo,
  WorkspaceTabId,
} from '../../api/v4-types.ts';
import type {DiscoveredLocalCli} from '../../../../main/providers/local-cli-discovery.ts';
import type {PendingApprovalRecord} from '../../../../shared/command-types.ts';
import type {
  SuperAgentOverviewPayload,
  TwinWorkflowGraph,
} from '../../../../shared/twin-checkpoint-types.ts';
import type {
  SwarmSnapshot,
  SwarmThreadRecord,
  TaskPhaseId,
} from '../../../../shared/swarm-types.ts';
import {AgentBrandIcon, resolveBrandForAgent} from './AgentAvatar.tsx';
import {BotAvatar} from './bots/BotAvatar.tsx';
import {resolveBotVisual} from './bots/resolveBotIdentity.ts';
import {CdsIcon, FileTypeIcon, StarburstMark} from './CdsIcon.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {
  ConversationTurn,
  ConversationTail,
  ConversationTranscript,
} from './ConversationTurn.tsx';
import {MessageActions} from './MessageActions.tsx';
import {HistoricalQueryAction} from './HistoricalQueryAction.tsx';
import {RichMediaAttachment} from './RichMediaAttachment.tsx';
import type {SettingsPageId} from './SettingsModal.tsx';
import {SlackChannelWelcome} from './SlackAgentParts.tsx';
import {SwarmThreadCard} from './SwarmThreadCard.tsx';
import {ClaudeSessionLaunchCard} from './ClaudeSessionLaunchCard.tsx';
import {
  ImageCarouselLightbox,
  type LightboxImageItem,
} from './ImageCarouselLightbox.tsx';
import {
  BackgroundCommandRow,
  SessionCompactedDivider,
  TurnWrapUpCard,
} from './TurnWrapUpCard.tsx';
import type {TurnWrapUpOption} from '../../../../shared/v4-types.ts';
import {
  ChiefTurnActivity,
  TurnActivityBlocks,
  ClaudeToolActivityStack,
  TurnInlineNoticeRow,
  type StreamToolCallItem,
} from './ClaudeStreamCards.tsx';
import {
  ACTIVE_STYLE_STORAGE_KEY,
  BUILTIN_OUTPUT_STYLES,
  loadCustomOutputStyles,
  saveCustomOutputStyle,
  type OutputStyleId,
  type OutputStylePreset,
} from './ClaudeUiPrimitives.tsx';
import {BotWorkGroup, groupBotWork} from './BotWorkGroup.tsx';
import {ProjectAcceptanceCards} from './QualityAcceptanceCard.tsx';
import {InteractiveBreadcrumbBar} from './InteractiveBreadcrumbBar.tsx';
import {
  PlanStreamCard,
  planFromPost,
  chiefPlanPhase,
  queuedPlanPhase,
} from './PlanStreamCard.tsx';
import {
  BotProjectReferences,
  type OpenProjectReference,
} from './BotProjectReferences.tsx';
import {
  BOT_INBOX_SESSION_ID,
  scopedEditResumePrefix,
  scopedEditRevalidationCommand,
} from '../../../../shared/bot-chat.ts';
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

export interface MasterChatPaneProps {
  readonly draftBuffer: ReturnType<ChatDrafts['forChannel']>;
  readonly session: MasterSession | null;
  readonly specRevision?: number;
  readonly messages: readonly MasterChatMessage[];
  readonly posts: readonly CollabPostRecord[];
  readonly delegationSpans?: readonly BotDelegationSpan[];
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
  readonly onRefreshModels?: () => void;
  readonly onOpenDecision?: (item: SuperAgentAttentionItem) => void;
  readonly chiefDefault?: Pick<
    import('../../../../shared/bot-group.ts').BotSidebarBotSummary,
    'primaryCli' | 'model' | 'apiModel'
  >;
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
  readonly onRenameSession: (session: MasterSession) => void;
  readonly onOpenFolderPrompt: () => Promise<void>;
  readonly onSelectWorkspaceFolder?: (folderPath: string) => Promise<void>;
  readonly onClearWorkspaceFolder?: () => void;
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
  readonly onInterruptTurn?: () => Promise<void>;
  readonly onRetryTurn?: (input: {
    readonly noticePostId: string;
    readonly composerRun?: ConversationRunOptions;
    readonly thinkingLevel?: ChatReasoningEffort;
  }) => Promise<boolean>;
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
    action: 'fork' | 'rewind' | 'undo' | 'redo' | 'edit',
    target: CollabPostRecord | ChannelHistoryMarker,
    expectedLastPostId?: string,
    editText?: string,
  ) => Promise<boolean>;
  readonly onPostMessage: (input: {
    readonly thinkingLevel?: ChatReasoningEffort;
    readonly composerRun?: ConversationRunOptions;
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
    expectedApprovalRevision: number,
  ) => Promise<boolean>;
  readonly twinGraph?: TwinWorkflowGraph | null;
  readonly superagentOverview?: SuperAgentOverviewPayload | null;
  readonly onOpenTwinPage?: () => void;
  readonly onAdvanceTwin?: () => Promise<void>;
  readonly onSelectSessionId?: (sessionId: string) => void;
  readonly onOpenProjectReference?: OpenProjectReference;
  readonly onRespondWrapUp?: (
    postId: string,
    wrapUpId: string,
    option: TurnWrapUpOption,
  ) => Promise<void>;
  readonly onInspectBackgroundTask?: (taskId: string) => void;
  readonly focusPostId?: string;
  readonly chiefLiveState?: ChiefTurnLiveState | null;
  readonly chiefToolEvents?: readonly ChiefToolLiveEvent[];
  readonly liveThreads?: readonly UnifiedThreadProjection[];
  readonly onOpenLiveThread?: (thread: UnifiedThreadProjection) => void;
  readonly onOpenTerminal?: () => void;
}

function repoShortName(pathStr?: string): string {
  if (!pathStr || pathStr === '.') {
    return '';
  }
  const parts = pathStr.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? pathStr;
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

type ComposerPopupId =
  | 'workspace'
  | 'branch'
  | 'attach'
  | 'slash'
  | 'mention'
  | 'permission'
  | 'model'
  | 'effort'
  | null;

function isBotOrchestratorPost(post: CollabPostRecord): boolean {
  return (
    post.authorId === 'chief-supervisor' ||
    post.authorId === 'chief' ||
    post.authorId === 'master' ||
    post.authorId === 'agent-coordinator' ||
    post.authorName === '工程总管' ||
    post.authorName === 'Forge Bot' ||
    post.authorName === 'Harnessless Bot' ||
    post.authorName === 'Master Chief'
  );
}

export function MasterChatPane(props: MasterChatPaneProps): ReactElement {
  const receipts = useMemo(
    () =>
      props.posts
        .filter(post => post.authorKind !== 'human')
        .flatMap(post => post.attachments),
    [props.posts],
  );
  return (
    <ConversationFiles
      key={props.session?.id}
      sessionId={props.session?.id}
      attachments={receipts}
      language={props.language ?? 'zh-CN'}
    >
      <MasterChatContent {...props} />
    </ConversationFiles>
  );
}
function MasterChatContent({
  draftBuffer,
  session,
  messages,
  posts,
  delegationSpans: _delegationSpans = [],
  channels,
  agents,
  collabDoc,
  kernels,
  detectedClis,
  gateway,
  recentSessions = [],
  unreadQueue,
  pendingCommandApprovals = [],
  chiefDefault,
  onRefreshModels,
  onOpenDecision,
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
  onRenameSession,
  onSelectWorkspaceFolder,
  onClearWorkspaceFolder,
  onToggleTab,
  onOpenTab,
  onOpenSettings,
  onInterruptTurn,
  onRetryTurn,
  onSendTurn,
  onPostMessage,
  onPostHistory,
  historyMarkers,
  onSelectPollOption,
  onRecoverWorkspaceQuery,
  onSaveMockupHtml,
  onApplyQueuedComments,
  onToggleCommentQueue,
  onResolveCommandApproval,
  twinGraph,
  superagentOverview,
  onOpenTwinPage,
  onOpenProjectReference,
  onRespondWrapUp,
  onInspectBackgroundTask,
  focusPostId,
  chiefLiveState = null,
  chiefToolEvents = [],
  liveThreads = [],
  onOpenLiveThread,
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
    maxHeight: window.innerHeight - 104,
  });
  const [slashFilter, setSlashFilter] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);
  const [skillsOnly, setSkillsOnly] = useState(false);
  type ComposerTokenItem = {
    readonly id: string;
    readonly kind: 'command' | 'mention' | 'ref';
    readonly raw: string;
    readonly label: string;
    readonly icon: string;
  };
  const tokensByDraftRef = useRef(
    new WeakMap<
      MasterChatPaneProps['draftBuffer'],
      readonly ComposerTokenItem[]
    >(),
  );
  const [, bumpComposerTokens] = useState(0);
  const composerTokens = tokensByDraftRef.current.get(draftBuffer) ?? [];
  const setComposerTokens = useCallback(
    (
      next:
        | readonly ComposerTokenItem[]
        | ((
            prev: readonly ComposerTokenItem[],
          ) => readonly ComposerTokenItem[]),
    ) => {
      const prev = tokensByDraftRef.current.get(draftBuffer) ?? [];
      const resolved = typeof next === 'function' ? next(prev) : next;
      tokensByDraftRef.current.set(draftBuffer, resolved);
      bumpComposerTokens(v => v + 1);
    },
    [draftBuffer],
  );
  const [branchFilter, setBranchFilter] = useState('');
  const [runOptions, setRunOptions] = useComposerRun(
    'chat:' + (session?.id ?? 'new') + ':' + activeChannel,
  );
  const chiefHome =
    session?.id === BOT_INBOX_SESSION_ID ? chiefDefault : undefined;
  const displayRun =
    chiefHome && !runOptions.cliId && !runOptions.providerId
      ? {
          ...runOptions,
          ...(chiefHome.apiModel ?? {
            cliId: chiefHome.primaryCli,
            model: chiefHome.model || undefined,
          }),
        }
      : runOptions;
  const unavailableModel = isUnavailableCliModel(
    detectedClis,
    displayRun.cliId,
    displayRun.model,
  );
  const thinkingLevel = runOptions.thinkingLevel ?? 'high';
  const [threadMenuOpen, setThreadMenuOpen] = useState(false);
  const [sessionSubmenu, setSessionSubmenu] = useState<
    'open-in' | 'transcript' | 'output-style' | null
  >(null);
  const [outputStyle, setOutputStyle] = useState<OutputStyleId>(() => {
    try {
      return window.localStorage.getItem(ACTIVE_STYLE_STORAGE_KEY) || 'default';
    } catch {
      return 'default';
    }
  });
  const [customStyles, setCustomStyles] = useState<OutputStylePreset[]>(() =>
    loadCustomOutputStyles(),
  );
  const [newStyleModalOpen, setNewStyleModalOpen] = useState(false);
  const [newStyleName, setNewStyleName] = useState('');
  const [newStyleDesc, setNewStyleDesc] = useState('');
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
    readonly images: readonly LightboxImageItem[];
    readonly index: number;
  } | null>(null);
  const openSingleLightbox = useCallback((src: string, alt: string) => {
    setLightbox({
      images: [{src, alt, fileName: alt}],
      index: 0,
    });
  }, []);
  const openGalleryLightbox = useCallback(
    (images: readonly LightboxImageItem[], index: number) => {
      if (!images.length) return;
      setLightbox({images, index});
    },
    [],
  );
  const [selectionBar, setSelectionBar] = useState<{
    readonly text: string;
    readonly left: number;
    readonly top: number;
  } | null>(null);

  const streamViewportRef = useRef<HTMLDivElement | null>(null);

  const quoteIntoComposer = useCallback(
    (rawText: string) => {
      const cleaned = rawText.trim();
      if (!cleaned) return;
      const snippet =
        cleaned.length > 420 ? `${cleaned.slice(0, 420)}…` : cleaned;
      const quoted = snippet
        .split(/\r?\n/)
        .map(line => `> ${line}`)
        .join('\n');
      setDraft(prev =>
        prev.trim() ? `${prev.trim()}\n\n${quoted}\n\n` : `${quoted}\n\n`,
      );
      window.requestAnimationFrame(() => inputRef.current?.focus());
    },
    [setDraft],
  );

  useEffect(() => {
    const updateSelectionBar = () => {
      const container = streamViewportRef.current;
      const sel = window.getSelection();
      if (!container || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionBar(null);
        return;
      }
      const text = sel.toString().trim();
      if (text.length < 2) {
        setSelectionBar(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!container.contains(range.commonAncestorContainer)) {
        setSelectionBar(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setSelectionBar(null);
        return;
      }
      const centerX = rect.left + rect.width / 2;
      const left = Math.max(88, Math.min(window.innerWidth - 88, centerX));
      const top = Math.max(48, rect.top - 42);
      setSelectionBar({text, left, top});
    };
    const onMouseUp = () => window.setTimeout(updateSelectionBar, 0);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setSelectionBar(null);
    };
    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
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

  const sessionThreads = liveThreads.filter(
    th =>
      session &&
      (th.sessionId === session.id || th.sourceSessionId === session.id),
  );
  const matchingTurn =
    chiefLiveState &&
    session?.id === chiefLiveState.sessionId &&
    currentChannel?.id === chiefLiveState.channelId &&
    !posts.some(post => post.id === chiefLiveState.postId && post.parentPostId)
      ? chiefLiveState
      : null;
  const activeTurn =
    matchingTurn &&
    matchingTurn.phase !== 'done' &&
    matchingTurn.phase !== 'failed'
      ? matchingTurn
      : null;
  const retryNoticePostId = useMemo(() => {
    let lastNoticeIdx = -1;
    let lastCompletedAssistantIdx = -1;
    for (let i = 0; i < channelTopPosts.length; i++) {
      const p = channelTopPosts[i];
      if (!p) continue;
      const noticeAtt = p.attachments.find(
        a => a.kind === 'turn_notice' && Boolean(a.notice),
      );
      if (noticeAtt?.notice) {
        if (!noticeAtt.notice.settled) {
          lastNoticeIdx = i;
        }
      } else if (p.authorKind !== 'human' && p.content.trim()) {
        lastCompletedAssistantIdx = i;
      }
    }
    if (lastNoticeIdx >= 0 && lastNoticeIdx > lastCompletedAssistantIdx) {
      return channelTopPosts[lastNoticeIdx]?.id ?? null;
    }
    return null;
  }, [channelTopPosts]);

  const {settledNoticeTargetByPostId, deferredHumanPostIds} = useMemo(() => {
    const targetMap = new Map<string, string>();
    const deferredSet = new Set<string>();
    for (let i = 0; i < channelTopPosts.length; i++) {
      const p = channelTopPosts[i];
      if (!p) continue;
      const settledNotice = p.attachments.find(
        a => a.kind === 'turn_notice' && a.notice?.settled === true,
      );
      if (!settledNotice) continue;
      const rawPrefix = p.id.startsWith('chief-reply-')
        ? p.id.slice('chief-reply-'.length).replace(/-r\d+$/, '')
        : undefined;
      const human =
        (rawPrefix
          ? channelTopPosts.find(
              c => c.id === rawPrefix && c.authorKind === 'human',
            )
          : undefined) ??
        channelTopPosts
          .slice(0, i)
          .reverse()
          .find(c => c.authorKind === 'human');
      if (human) {
        const hasLaterCompleted = channelTopPosts
          .slice(i + 1)
          .some(
            later =>
              later.authorKind !== 'human' &&
              later.content.trim().length > 0 &&
              !later.attachments.some(a => a.kind === 'turn_notice'),
          );
        if (!hasLaterCompleted) {
          targetMap.set(p.id, human.id);
          deferredSet.add(human.id);
        }
      }
    }
    return {
      settledNoticeTargetByPostId: targetMap,
      deferredHumanPostIds: deferredSet,
    };
  }, [channelTopPosts]);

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
    // 150ms scroll-pinning cooldown: never steal viewport after manual scroll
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
    const onDocDown = (e: MouseEvent): void => {
      if (
        composerRef.current &&
        !composerRef.current.contains(e.target as Node)
      ) {
        setActivePopup(null);
      }
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setThreadMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setActivePopup(null);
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
      return;
    }
    setPopupPos(anchorAboveRect(trigger, estWidth, estHeight, alignRight));
    setActivePopup(id);
  };

  const coordinator =
    agents.find(a => a.roleKey === 'coordinator') ?? agents[0];

  const modelCatalog = useMemo(
    () => buildComposerModels(detectedClis, gateway, kernels),
    [detectedClis, gateway, kernels],
  );

  const activeEntry = modelCatalog.find(entry =>
    displayRun.cliId || displayRun.providerId
      ? entry.cliId === displayRun.cliId &&
        entry.providerId === displayRun.providerId &&
        entry.modelId === displayRun.model
      : entry.modelId === coordinator?.modelId &&
        (entry.providerId
          ? entry.providerId === coordinator?.providerId
          : entry.harnessId === coordinator?.harnessId),
  );
  const activeCli =
    activeEntry?.cliId ??
    displayRun.cliId ??
    (coordinator?.bindingKind === 'cli_harness'
      ? coordinator.harnessId
      : undefined);
  const canSetEffort = activeEntry?.providerId
    ? activeEntry.supportsEffort
    : hasCliEffort(activeCli ?? undefined);
  const activeModelRetryLabel =
    activeEntry?.label || displayRun.model || undefined;
  const handleRetryNoticeTurn = async (
    noticePost: CollabPostRecord,
  ): Promise<boolean> => {
    const nextRun: ConversationRunOptions = {
      ...displayRun,
      mode: displayRun.mode ?? session?.executionMode ?? 'auto',
      thinkingLevel: canSetEffort ? thinkingLevel : undefined,
    };
    if (onRetryTurn) {
      return onRetryTurn({
        noticePostId: noticePost.id,
        composerRun: nextRun,
        thinkingLevel: canSetEffort ? thinkingLevel : undefined,
      });
    }
    const channelId = currentChannel?.id ?? activeChannel;
    const matchedPromptId = noticePost.id.startsWith('chief-reply-')
      ? noticePost.id.slice('chief-reply-'.length)
      : undefined;
    const noticeIndex = channelTopPosts.findIndex(p => p.id === noticePost.id);
    const fallbackHuman =
      (matchedPromptId
        ? channelTopPosts.find(
            p => p.id === matchedPromptId && p.authorKind === 'human',
          )
        : undefined) ??
      channelTopPosts
        .slice(0, noticeIndex >= 0 ? noticeIndex : channelTopPosts.length)
        .reverse()
        .find(p => p.authorKind === 'human');
    const retryContent =
      fallbackHuman?.content.trim() ||
      t(
        language,
        '继续完成上一步未完成的任务。',
        'Continue the previous task.',
      );
    return onPostMessage({
      channelId,
      intent: {id: crypto.randomUUID()},
      composerRun: nextRun,
      thinkingLevel: canSetEffort ? thinkingLevel : undefined,
      content: retryContent,
      attachments: fallbackHuman?.attachments.length
        ? fallbackHuman.attachments
        : undefined,
    });
  };
  const attachFiles = (fileList: FileList | null): void => {
    if (!fileList || fileList.length === 0) return;
    Array.from(fileList).forEach(file => {
      const isImage = file.type.startsWith('image/');
      const isVideo = file.type.startsWith('video/');
      const isText =
        file.type.startsWith('text/') ||
        /\.(md|txt|json|ts|tsx|js|jsx|go|py|yaml|yml|toml|csv|css|html)$/i.test(
          file.name,
        );
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        if (!result) return;
        if (isImage) {
          const attId = `att-img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          void (async () => {
            try {
              const uploaded = await v4Fetch<{
                id: string;
                url: string;
                mimeType: string;
                fileName: string;
                fileSizeBytes: number;
              }>('/api/v4/media', {
                method: 'POST',
                body: {
                  dataUrl: result,
                  fileName: file.name,
                },
              });
              setPendingAttachments(prev => [
                ...prev,
                {
                  id: attId,
                  kind: 'image',
                  mediaId: uploaded.id,
                  title: uploaded.fileName,
                  fileName: uploaded.fileName,
                  mimeType: uploaded.mimeType,
                  fileSizeBytes: uploaded.fileSizeBytes,
                  url: uploaded.url,
                },
              ]);
              return;
            } catch {
              // Fall back to in-memory preview when daemon media upload is unavailable.
            }
            setPendingAttachments(prev => [
              ...prev,
              {
                id: attId,
                kind: 'image',
                title: file.name,
                fileName: file.name,
                mimeType: file.type,
                fileSizeBytes: file.size,
                url: result,
              },
            ]);
          })();
        } else if (isVideo) {
          setPendingAttachments(prev => [
            ...prev,
            {
              id: `att-vid-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              kind: 'video',
              title: file.name,
              fileName: file.name,
              mimeType: file.type,
              fileSizeBytes: file.size,
              url: result,
            },
          ]);
        } else {
          setPendingAttachments(prev => [
            ...prev,
            {
              id: `att-file-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              kind: 'file',
              title: file.name,
              fileName: file.name,
              mimeType: file.type || 'application/octet-stream',
              fileSizeBytes: file.size,
              markdownContent: isText ? result.slice(0, 16_000) : undefined,
              url: isText ? undefined : result,
            },
          ]);
        }
      };
      if (isText && !isImage && !isVideo) {
        reader.readAsText(file);
      } else {
        reader.readAsDataURL(file);
      }
    });
    setActivePopup(null);
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>): void => {
    attachFiles(e.target.files);
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>): void => {
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      attachFiles(e.dataTransfer.files);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const items = e.clipboardData?.files;
    if (items && items.length > 0) {
      e.preventDefault();
      attachFiles(items);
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
    setPendingAttachments(prev => [
      ...prev,
      {
        id: `att-link-${Date.now()}`,
        kind: 'link_preview',
        title: meta.title,
        subtitle: meta.subtitle,
        url: meta.url,
        domain: meta.domain,
      },
    ]);
    setLinkUrlDraft('');
    setLinkInputOpen(false);
  };

  const attachDraftMockup = (): void => {
    setPendingAttachments(prev => [
      ...prev,
      {
        id: `att-html-${Date.now()}`,
        kind: 'html_mockup',
        title:
          mockupTitleDraft.trim() ||
          t(language, '交互原型草稿.html', 'interactive-prototype.html'),
        subtitle: t(language, '实时交互 HTML 草稿', 'Interactive HTML mockup'),
        htmlContent: mockupHtmlDraft,
      },
    ]);
    setMockupInputOpen(false);
    setActivePopup(null);
  };

  const handleSubmit = async (applyCommentsOnly = false): Promise<void> => {
    if (unavailableModel && !applyCommentsOnly) {
      document.getElementById('composer-model')?.click();
      return;
    }
    const tokenPrefix = composerTokens
      .map(tok => tok.raw)
      .join(' ')
      .trim();
    const trimmed = [tokenPrefix, draft.trim()]
      .filter(Boolean)
      .join(' ')
      .trim();
    const submitComments =
      queuedComments.length > 0 &&
      (applyCommentsOnly ||
        (pendingAttachments.length === 0 && !trimmed.startsWith('/')))
        ? onApplyQueuedComments
        : undefined;
    if (
      busy ||
      submittingDrafts.current.has(draftBuffer) ||
      (!trimmed && pendingAttachments.length === 0 && !submitComments)
    ) {
      return;
    }

    const submitted = {
      text: trimmed,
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
    setComposerTokens([]);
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
    sendIntent.payload = {
      composerRun: {
        ...runOptions,
        mode: executionMode,
        thinkingLevel: canSetEffort ? thinkingLevel : undefined,
      },
      thinkingLevel: canSetEffort ? thinkingLevel : undefined,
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

  const commitComposerToken = (token: {
    readonly kind: 'command' | 'mention' | 'ref';
    readonly raw: string;
    readonly label: string;
    readonly icon: string;
  }): void => {
    setComposerTokens(prev => {
      if (token.kind === 'command') {
        const rest = prev.filter(t => t.kind !== 'command');
        return [{...token, id: `cmd-${token.raw}`}, ...rest];
      }
      if (prev.some(t => t.raw === token.raw)) return prev;
      return [
        ...prev,
        {...token, id: `${token.kind}-${token.raw}-${Date.now()}`},
      ];
    });
  };

  const handleDraftChange = (val: string): void => {
    setSlashIndex(0);
    if (!val.startsWith('/') || val === '/') setSkillsOnly(false);
    if (val.toLowerCase() === '/skills ') {
      selectSlash('/skills');
      return;
    }
    // Auto-commit "/command " when user hits space after a known slash command
    const spaceCmd = /^(\/[a-zA-Z_-]+)\s+([\s\S]*)$/.exec(val);
    if (spaceCmd) {
      const matched = SLASH_COMMANDS.find(
        c => c.cmd.toLowerCase() === spaceCmd[1]!.toLowerCase(),
      );
      if (matched) {
        commitComposerToken({
          kind: 'command',
          raw: matched.cmd,
          label: matched.cmd,
          icon: matched.cmd === '/whiteboard' ? 'Edit' : 'Sparkle',
        });
        setDraft(spaceCmd[2] ?? '');
        setSlashFilter('');
        if (activePopup === 'slash') setActivePopup(null);
        return;
      }
    }

    setDraft(val);
    // Only show slash menu while typing the initial /command with NO whitespace
    if (val.startsWith('/') && !/\s/.test(val)) {
      const cardEl = addBtnRef.current?.closest(
        '.mpw-card',
      ) as HTMLElement | null;
      setPopupPos(anchorAboveRect(cardEl ?? addBtnRef.current, 360, 260));
      setActivePopup('slash');
      setSlashFilter(val.slice(1).toLowerCase());
      return;
    } else if (activePopup === 'slash') {
      setActivePopup(null);
      setSlashFilter('');
    }

    // Mention popup: active only when trailing token starts with @ and has no space
    const lastWord = val.split(/\s+/).pop() ?? '';
    if (lastWord.startsWith('@') && lastWord.length >= 1 && !/\s$/.test(val)) {
      const cardEl = addBtnRef.current?.closest(
        '.mpw-card',
      ) as HTMLElement | null;
      setPopupPos(anchorAboveRect(cardEl ?? addBtnRef.current, 280, 240));
      setActivePopup('mention');
    } else if (activePopup === 'mention') {
      setActivePopup(null);
    }
  };

  const skills = useComposerSkills(
    activePopup === 'slash' || activePopup === 'attach',
  );
  const filteredSlash = composerCommands(skills, slashFilter, skillsOnly);
  function selectSlash(cmd: string) {
    setSlashIndex(0);
    setSlashFilter('');
    if (cmd === '/skills') {
      setSkillsOnly(true);
      setActivePopup('slash');
      setDraft('/');
    } else {
      commitComposerToken({
        kind: 'command',
        raw: cmd,
        label: cmd,
        icon: cmd === '/whiteboard' ? 'Edit' : 'Sparkle',
      });
      if (/^\/[^\s]*$/.test(draft)) setDraft('');
      setActivePopup(null);
    }
    inputRef.current?.focus();
  }
  useEffect(() => {
    if (activePopup === 'slash')
      composerRef.current
        ?.querySelector('.mpw-slash-row[aria-selected=true]')
        ?.scrollIntoView({block: 'nearest'});
  }, [activePopup, slashIndex]);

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

  const contextEstimate = useMemo(
    () => ({
      messages: Math.round(
        (posts.reduce((n, post) => n + post.content.length, 0) +
          messages.reduce((n, message) => n + message.content.length, 0)) /
          3.2,
      ),
      documents: Math.round(
        (collabDoc?.blocks.reduce((n, block) => n + block.markdown.length, 0) ??
          0) / 3.2,
      ),
      attachments: posts.reduce(
        (n, post) => n + post.attachments.length * 420,
        0,
      ),
      system: session ? 3200 : 0,
    }),
    [posts, messages, collabDoc, session],
  );
  const executionMode = runOptions.mode ?? session?.executionMode ?? 'auto';

  const botWork = useMemo(
    () => groupBotWork(posts, swarmSnapshot?.threads ?? []),
    [posts, swarmSnapshot],
  );

  const chiefPlans = new Map(
    channelTopPosts.flatMap(post => {
      const snapshot = post.id.startsWith('chief-reply-')
        ? planFromPost(post)
        : null;
      return snapshot === null
        ? []
        : [[post.id.slice('chief-reply-'.length), snapshot] as const];
    }),
  );
  const lastUserPost = channelTopPosts
    .filter(post => post.authorKind === 'human')
    .at(-1)?.id;
  const priorPlan =
    activeTurn &&
    activeTurn.postId === lastUserPost &&
    activeTurn.planItems === undefined
      ? [...chiefPlans.entries()]
          .filter(([id]) => id !== activeTurn.postId)
          .at(-1)?.[1]
      : undefined;
  const postsWithDates = useMemo(() => {
    const out: {
      readonly key: string;
      readonly dateLabel: string | null;
      readonly post: CollabPostRecord;
    }[] = [];
    let lastDayKey = '';
    for (const post of channelTopPosts) {
      if (botWork.groupedRoots.has(post.id)) continue;
      if (post.authorKind !== 'human') {
        const trimmed = post.content.trim();
        if (
          trimmed === '已受理只读派工，正在请求统筹模型制定分工。' ||
          trimmed ===
            'Accepted for read-only delegation. Requesting a plan from the coordinator model.' ||
          trimmed === '已发起实时模型调用。' ||
          trimmed === 'Requested a live model response.'
        ) {
          continue;
        }
      }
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
  const showThinking = useTranscriptView() !== 'normal';
  const fileTails = useMemo(() => {
    const activeIds = new Set(
      unreadQueue.filter(q => q.status !== 'done').map(q => q.postId),
    );
    if (activeTurn) activeIds.add(activeTurn.postId);
    return postTurnTails(
      postsWithDates.map(entry => entry.post),
      postToolActivity,
      activeIds,
      showThinking,
    );
  }, [postsWithDates, unreadQueue, activeTurn, showThinking]);

  const chatApprovals = pendingCommandApprovals.filter(
    a =>
      a.status === 'pending' &&
      a.sessionId === session?.id &&
      (a.postId
        ? posts.some(
            p => p.id === a.postId && p.channelId === currentChannel?.id,
          )
        : currentChannel?.id === displayChannels[0]?.id),
  );
  const chatDecisions = (superagentOverview?.needsYou ?? []).filter(
    item =>
      item.sessionId === session?.id &&
      item.decision?.status === 'open' &&
      item.decision.source?.channelId === currentChannel?.id,
  );
  const waitingCount = chatApprovals.length + chatDecisions.length;
  const composerSeat = (
    <ComposerSeat
      prompt={
        <ChatApprovalDock
          approvals={chatApprovals}
          decisions={chatDecisions}
          onOpenDecision={onOpenDecision}
          language={language}
          busy={busy}
          onResolve={onResolveCommandApproval}
        />
      }
      ref={composerRef}
      onDragOver={e => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
        }
      }}
      onDrop={handleDrop}
    >
      {unavailableModel && (
        <small role="status">
          {t(
            language,
            '这个模型已不可用，请在下方选择其他模型。',
            'This model is unavailable. Choose another below.',
          )}
        </small>
      )}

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
                disabled={busy}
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
                      title={t(language, '移出待发送队列', 'Remove from queue')}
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
          <div className="sd-toolbar-row" style={{justifyContent: 'flex-end'}}>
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
      <div className="mp-composer-context-row" aria-label="Runtime environment">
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
            if (window.harnessless?.pickDirectory) {
              void window.harnessless.pickDirectory().then(picked => {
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

      {/* Unified Pill Composer + External Footer Row */}
      {errorText ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '0 6px 6px',
            fontSize: 12.5,
            color: 'var(--ws-ink-secondary)',
          }}
          role="status"
        >
          <span>{errorText}</span>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={onDismissError}
          >
            {t(language, '关闭', 'Dismiss')}
          </button>
        </div>
      ) : null}
      <form
        className="mpw-input-form mp-compact-composer mp-claude-composer"
        id="composer-form"
        onSubmit={e => {
          e.preventDefault();
          void handleSubmit();
        }}
      >
        <div className="mpw-input-root">
          <div className="mpw-card is-claude-pill">
            {pendingAttachments.length > 0 ? (
              <div
                className="mp-composer-attachments"
                id="composer-attachments"
                aria-label="Attachments"
              >
                {pendingAttachments.map(att => {
                  const isImage = att.kind === 'image' && Boolean(att.url);
                  const fileName = att.fileName ?? att.title;
                  const extMatch = fileName.match(/\.([a-z0-9]{1,8})$/i);
                  const badgeLabel =
                    extMatch?.[1]?.toUpperCase() ??
                    (att.kind === 'video'
                      ? 'VIDEO'
                      : att.kind === 'link_preview'
                        ? 'LINK'
                        : att.kind === 'html_mockup'
                          ? 'HTML'
                          : 'FILE');
                  const sizeText =
                    typeof att.fileSizeBytes === 'number' &&
                    att.fileSizeBytes > 0
                      ? att.fileSizeBytes >= 1024 * 1024
                        ? `${(att.fileSizeBytes / (1024 * 1024)).toFixed(1)} MB`
                        : att.fileSizeBytes >= 1024
                          ? `${Math.max(1, Math.round(att.fileSizeBytes / 1024))} KB`
                          : `${att.fileSizeBytes} B`
                      : (att.domain ?? att.subtitle ?? '');

                  return (
                    <span
                      key={att.id}
                      className={`mchip ${isImage ? 'is-img' : 'is-file'}`}
                    >
                      {isImage ? (
                        <img
                          src={resolveApiMediaUrl(att.url)}
                          alt={att.title}
                        />
                      ) : (
                        <span className="mchip-file-body">
                          <span className="mchip-file-meta">
                            <span className="mchip-file-name" title={att.title}>
                              {att.title}
                            </span>
                            {sizeText ? (
                              <span className="mchip-file-sub">{sizeText}</span>
                            ) : null}
                          </span>
                          <span className="mchip-file-badge">
                            {att.kind === 'file' ? (
                              <FileTypeIcon filename={fileName} size={12} />
                            ) : att.kind === 'video' ? (
                              <CdsIcon name="Play" size="xs" />
                            ) : att.kind === 'link_preview' ? (
                              <CdsIcon name="Globe" size="xs" />
                            ) : (
                              <CdsIcon name="CodeBlock" size="xs" />
                            )}
                            <span>{badgeLabel}</span>
                          </span>
                        </span>
                      )}
                      {!isImage ? (
                        <small title={att.title}>{att.title}</small>
                      ) : null}
                      <button
                        type="button"
                        className="mchip-x"
                        aria-label={t(
                          language,
                          `移除附件 ${att.title}`,
                          `Remove ${att.title}`,
                        )}
                        title={t(language, '移除附件', 'Remove attachment')}
                        onClick={() =>
                          setPendingAttachments(prev =>
                            prev.filter(x => x.id !== att.id),
                          )
                        }
                      >
                        <CdsIcon name="X" size="xs" />
                      </button>
                    </span>
                  );
                })}
              </div>
            ) : null}
            <ComposerInput
              add={
                <button
                  ref={addBtnRef}
                  type="button"
                  className="mpw-add is-claude-plus"
                  id="composer-add"
                  aria-label="Add attachment"
                  aria-haspopup="menu"
                  aria-expanded={activePopup === 'attach'}
                  title={t(
                    language,
                    '添加文件、图片、文件夹、斜杠命令或插件',
                    'Add files, folder, commands, connectors, or plugins',
                  )}
                  onClick={() =>
                    openAnchoredPopup('attach', addBtnRef.current, 236, 210)
                  }
                >
                  <CdsIcon name="Add" size="small" />
                </button>
              }
              tokens={composerTokens.map(tok => (
                <button
                  key={tok.id}
                  type="button"
                  className={`mp-composer-token-chip is-${tok.kind}`}
                  data-testid={`composer-token-${tok.kind}`}
                  title={t(language, '点击移除标签', 'Click to remove token')}
                  onClick={() => {
                    setComposerTokens(prev =>
                      prev.filter(item => item.id !== tok.id),
                    );
                    inputRef.current?.focus();
                  }}
                >
                  <CdsIcon name={tok.icon} size="xs" />
                  <span>{tok.label}</span>
                </button>
              ))}
              field={{
                ref: inputRef,
                'data-testid': 'v4-composer-input',

                maxLength: 12000,
                value: draft,
                onChange: e => handleDraftChange(e.target.value),
                onPaste: handlePaste,
                onKeyDown: e => {
                  const native = e.nativeEvent as KeyboardEvent;
                  if (
                    e.key === 'Backspace' &&
                    draft === '' &&
                    composerTokens.length > 0
                  ) {
                    e.preventDefault();
                    setComposerTokens(prev => prev.slice(0, -1));
                    return;
                  }
                  if (
                    activePopup === 'slash' &&
                    !native.isComposing &&
                    native.keyCode !== 229 &&
                    filteredSlash.length
                  ) {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      setSlashIndex(
                        i =>
                          (i +
                            (e.key === 'ArrowDown'
                              ? 1
                              : filteredSlash.length - 1)) %
                          filteredSlash.length,
                      );
                      return;
                    }
                    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                      e.preventDefault();
                      selectSlash(
                        (filteredSlash[slashIndex] ?? filteredSlash[0]!).cmd,
                      );
                      return;
                    }
                  }
                  if (e.key === 'Escape' && activePopup) {
                    e.preventDefault();
                    setActivePopup(null);
                    return;
                  }
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    !native.isComposing &&
                    native.keyCode !== 229
                  ) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                },
                placeholder:
                  composerTokens.length > 0
                    ? t(language, '继续输入内容…', 'Continue typing…')
                    : t(
                        language,
                        '输入 / 使用命令，或直接发消息',
                        'Type / for commands',
                      ),
                'aria-label': 'Message input',
              }}
              submit={
                <button
                  type={busy ? 'button' : 'submit'}
                  data-testid="v4-send-btn"
                  className={`mpw-primary ${busy ? 'is-stop' : ''} ${draft.trim() || composerTokens.length > 0 || pendingAttachments.length > 0 ? 'is-ready' : 'is-quiet'}`}
                  title={
                    busy
                      ? t(language, '停止响应', 'Stop generating')
                      : t(language, '发送 (Enter)', 'Send (Enter)')
                  }
                  aria-label={busy ? 'Stop' : 'Send'}
                  disabled={
                    !busy &&
                    !draft.trim() &&
                    composerTokens.length === 0 &&
                    pendingAttachments.length === 0 &&
                    !(queuedComments.length > 0 && onApplyQueuedComments)
                  }
                  onClick={
                    busy
                      ? () => {
                          void onInterruptTurn?.();
                        }
                      : undefined
                  }
                >
                  <CdsIcon
                    name={busy ? 'Stop' : 'ArrowReturn'}
                    size="small"
                    strong={!busy}
                  />
                </button>
              }
            />
          </div>

          {activePopup === 'attach' && (
            <ComposerAddMenu
              language={language}
              placement={popupPos}
              skills={skills}
              connectors={gateway?.connectors}
              onFiles={() => {
                setActivePopup(null);
                fileInputRef.current?.click();
              }}
              onFolder={async () => {
                setActivePopup(null);
                const path = await window.harnessless?.pickDirectory();
                if (path)
                  commitComposerToken({
                    kind: 'ref',
                    raw: path,
                    label: repoShortName(path),
                    icon: 'Folder',
                  });
                inputRef.current?.focus();
              }}
              onSlash={() => {
                setSkillsOnly(false);
                setSlashIndex(0);
                setSlashFilter('');
                setPopupPos(anchorAboveRect(addBtnRef.current, 360, 260));
                setActivePopup('slash');
                inputRef.current?.focus();
              }}
              onSelect={raw => {
                commitComposerToken({
                  kind: raw.startsWith('/') ? 'command' : 'ref',
                  raw,
                  label: raw,
                  icon: 'Sparkle',
                });
                setActivePopup(null);
                inputRef.current?.focus();
              }}
              onManageConnectors={() => {
                setActivePopup(null);
                onOpenSettings('connectors');
              }}
            />
          )}
          {activePopup === 'slash' ? (
            <div
              className="mpw-add-menu mpw-slash-menu"
              id="composer-add-menu"
              role="listbox"
              style={popupPosToStyle(popupPos)}
            >
              <div className="mpw-slash-rows" id="composer-slash-rows">
                {filteredSlash.length === 0 ? (
                  <div className="mpw-slash-empty">
                    {t(language, '无匹配命令', 'No matching commands')}
                  </div>
                ) : (
                  filteredSlash.map((item, index) => (
                    <button
                      key={item.cmd}
                      type="button"
                      className="mpw-slash-row"
                      role="option"
                      aria-selected={index === slashIndex}
                      onClick={() => selectSlash(item.cmd)}
                    >
                      <span className="mpw-slash-text">
                        <span className="mpw-slash-name">{item.cmd}</span>
                        <small>
                          {language === 'en' ? item.descEn : item.descZh}
                        </small>
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : null}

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
                    commitComposerToken({
                      kind: 'mention',
                      raw: `@${agent.handle}`,
                      label: `@${agent.handle}`,
                      icon: 'Agent',
                    });
                    setDraft(prev =>
                      prev.replace(/(?:^|\s)@[^\s]*$/, '').trim(),
                    );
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
                      {localizeAgentName(agent, language)} (@{agent.handle})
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

          {/* Clean Right-Aligned External Footer Bar (1:1 Image 4) */}
          <div className="mpw-claude-footer">
            <button
              ref={mentionBtnRef}
              type="button"
              className="mpw-mention-anchor-hidden"
              id="composer-mention"
              aria-hidden="true"
              tabIndex={-1}
              onClick={() =>
                openAnchoredPopup('mention', mentionBtnRef.current, 280, 240)
              }
            />

            <div
              style={{display: 'contents'}}
              onPointerDownCapture={() => {
                if (activePopup) setActivePopup(null);
              }}
            >
              <ComposerRunControls
                language={language}
                theme={theme}
                modelCatalog={modelCatalog}
                coordinator={coordinator}
                onRefreshModels={onRefreshModels}
                runOptions={displayRun}
                setRunOptions={setRunOptions}
                executionMode={executionMode}
                activeEntry={activeEntry}
                canSetEffort={canSetEffort}
                onOpenSettings={() => onOpenSettings('models')}
                context={
                  <ComposerContext
                    language={language}
                    estimate={contextEstimate}
                    limit={activeEntry?.contextWindow}
                  />
                }
              />
            </div>
          </div>
        </div>
      </form>
    </ComposerSeat>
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
        <InteractiveBreadcrumbBar
          projectName={session?.projectName || activeFolderLabel}
          currentTitle={
            session
              ? localizeSessionTitle(session.title, language)
              : t(language, '新建研发流程', 'New workflow')
          }
          statusTone={
            busy || Boolean(activeTurn)
              ? 'running'
              : waitingCount > 0
                ? 'attention'
                : hasContent
                  ? 'done'
                  : 'idle'
          }
          statusLabel={
            busy || Boolean(activeTurn)
              ? t(language, '运行中', 'Running')
              : waitingCount > 0
                ? t(language, '等待拍板', 'Needs input')
                : t(language, '就绪', 'Ready')
          }
          statusDetail={
            sessionThreads.length > 0
              ? t(
                  language,
                  `${sessionThreads.length} 条关联执行线程`,
                  `${sessionThreads.length} linked threads`,
                )
              : undefined
          }
          inspectorOpen={inspectorOpen}
          activeTab={activeTab}
          menuOpen={threadMenuOpen}
          language={language}
          onClickProject={() => onToggleTab('doc')}
          onToggleTitleMenu={() => setThreadMenuOpen(prev => !prev)}
          onOpenFullTwinGraph={
            twinGraph && !workspaceBot && onOpenTwinPage
              ? onOpenTwinPage
              : undefined
          }
          onToggleFlow={() => onToggleTab('dag')}
          onToggleDocs={() => {
            if (
              inspectorOpen &&
              activeTab === 'doc' &&
              !document.getElementById('workspace-inspector')
            ) {
              onOpenTab('doc');
              return;
            }
            onToggleTab('doc');
          }}
        />

        {threadMenuOpen ? (
          <div
            className="mp-thread-menu is-claude-session-menu"
            data-testid="session-title-menu"
            role="menu"
            style={{top: 44, left: 16}}
          >
            <button
              type="button"
              className={`mp-session-menu-row ${sessionSubmenu === 'open-in' ? 'is-open' : ''}`}
              onMouseEnter={() => setSessionSubmenu('open-in')}
              onClick={() =>
                setSessionSubmenu(s => (s === 'open-in' ? null : 'open-in'))
              }
            >
              <span>{t(language, '打开方式', 'Open in')}</span>
              <CdsIcon name="CaretRight" size="xs" />
            </button>

            <hr className="mpw-model-divider" />

            <button
              type="button"
              className="mp-session-menu-row"
              onMouseEnter={() => setSessionSubmenu(null)}
              onClick={() => {
                setThreadMenuOpen(false);
                setSessionSubmenu(null);
                if (session) onRenameSession(session);
              }}
              disabled={
                !session || workspaceBot || session.sessionKind !== 'workspace'
              }
            >
              <span>{t(language, '重命名', 'Rename')}</span>
              <kbd>R</kbd>
            </button>

            <button
              type="button"
              className="mp-session-menu-row"
              disabled={busy || !channelTopPosts.length}
              onMouseEnter={() => setSessionSubmenu(null)}
              onClick={() => {
                setThreadMenuOpen(false);
                setSessionSubmenu(null);
                const last = channelTopPosts.at(-1);
                if (last) void onPostHistory('fork', last);
              }}
            >
              <span>{t(language, '分叉会话', 'Fork')}</span>
              <kbd>F</kbd>
            </button>

            <hr className="mpw-model-divider" />

            <button
              type="button"
              className={`mp-session-menu-row ${sessionSubmenu === 'transcript' ? 'is-open' : ''}`}
              onMouseEnter={() => setSessionSubmenu('transcript')}
              onClick={() =>
                setSessionSubmenu(s =>
                  s === 'transcript' ? null : 'transcript',
                )
              }
            >
              <span>{t(language, '对话视图', 'Transcript view')}</span>
              <CdsIcon name="CaretRight" size="xs" />
            </button>

            <button
              type="button"
              className={`mp-session-menu-row ${sessionSubmenu === 'output-style' ? 'is-open' : ''}`}
              data-testid="session-output-style-trigger"
              onMouseEnter={() => setSessionSubmenu('output-style')}
              onClick={() =>
                setSessionSubmenu(s =>
                  s === 'output-style' ? null : 'output-style',
                )
              }
            >
              <span>{t(language, '输出风格', 'Output style')}</span>
              <CdsIcon name="CaretRight" size="xs" />
            </button>

            <hr className="mpw-model-divider" />

            <button
              type="button"
              className="mp-session-menu-row"
              onMouseEnter={() => setSessionSubmenu(null)}
              onClick={() => {
                setThreadMenuOpen(false);
                setSessionSubmenu(null);
                onOpenSettings('models');
              }}
            >
              <span>{t(language, '归档', 'Archive')}</span>
              <kbd>A</kbd>
            </button>

            <button
              type="button"
              className="mp-session-menu-row is-danger"
              onMouseEnter={() => setSessionSubmenu(null)}
              onClick={() => {
                setThreadMenuOpen(false);
                setSessionSubmenu(null);
                onClearWorkspaceFolder?.();
              }}
            >
              <span>{t(language, '删除', 'Delete')}</span>
              <kbd>D</kbd>
            </button>

            {sessionSubmenu === 'open-in' ? (
              <div className="mp-session-submenu" role="menu">
                <button
                  type="button"
                  className="mp-session-menu-row"
                  onClick={() => {
                    setThreadMenuOpen(false);
                    setSessionSubmenu(null);
                    void onOpenFolderPrompt();
                  }}
                >
                  <span>{t(language, '本地代码目录…', 'Local folder…')}</span>
                  <kbd>1</kbd>
                </button>
                <button
                  type="button"
                  className="mp-session-menu-row"
                  onClick={() => {
                    setThreadMenuOpen(false);
                    setSessionSubmenu(null);
                    onOpenTab('dag');
                  }}
                >
                  <span>{t(language, '执行流 (Flow)', 'Execution Flow')}</span>
                  <kbd>2</kbd>
                </button>
                <button
                  type="button"
                  className="mp-session-menu-row"
                  onClick={() => {
                    setThreadMenuOpen(false);
                    setSessionSubmenu(null);
                    onOpenTab('doc');
                  }}
                >
                  <span>{t(language, '协作文档与规格', 'Design Doc')}</span>
                  <kbd>3</kbd>
                </button>
              </div>
            ) : null}

            {sessionSubmenu === 'transcript' ? (
              <div className="mp-session-submenu" role="menu">
                <TranscriptViewMenu
                  language={language}
                  onClose={() => {
                    setThreadMenuOpen(false);
                    setSessionSubmenu(null);
                  }}
                />
              </div>
            ) : null}

            {sessionSubmenu === 'output-style' ? (
              <div
                className="mp-session-submenu is-output-style"
                data-testid="output-style-submenu"
                role="menu"
              >
                {[...BUILTIN_OUTPUT_STYLES, ...customStyles].map(style => {
                  const isActive = outputStyle === style.id;
                  return (
                    <button
                      key={style.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isActive}
                      className="mp-session-menu-row"
                      title={
                        language === 'en'
                          ? style.description
                          : style.descriptionZh
                      }
                      onClick={() => {
                        setOutputStyle(style.id);
                        try {
                          window.localStorage.setItem(
                            ACTIVE_STYLE_STORAGE_KEY,
                            style.id,
                          );
                        } catch {
                          // ignore
                        }
                        setThreadMenuOpen(false);
                        setSessionSubmenu(null);
                      }}
                    >
                      <span>
                        {language === 'en' ? style.name : style.nameZh}
                      </span>
                      {isActive ? (
                        <span className="mpw-claude-check">
                          <CdsIcon name="Check" size="xs" />
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                <hr className="mpw-model-divider" />
                <button
                  type="button"
                  className="mp-session-menu-row"
                  onClick={() => {
                    setThreadMenuOpen(false);
                    setSessionSubmenu(null);
                    setNewStyleModalOpen(true);
                  }}
                >
                  <span>{t(language, '新建风格…', 'New style…')}</span>
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {newStyleModalOpen ? (
          <div
            className="mp-style-modal-backdrop"
            role="dialog"
            aria-modal="true"
            onClick={() => setNewStyleModalOpen(false)}
          >
            <div
              className="mp-style-modal-card"
              onClick={ev => ev.stopPropagation()}
            >
              <h4>{t(language, '新建输出风格', 'New output style')}</h4>
              <p>
                {t(
                  language,
                  '描述你期望的表达语气、篇幅与结构，保存后立即出现在输出风格菜单中。',
                  'Describe the style, tone, and structure. It applies to the next turn immediately.',
                )}
              </p>
              <input
                type="text"
                className="sd-input"
                value={newStyleName}
                onChange={e => setNewStyleName(e.target.value)}
                placeholder={t(
                  language,
                  '风格名称（例如：严苛审稿人）',
                  'Name (optional)',
                )}
              />
              <textarea
                rows={3}
                className="sd-input"
                value={newStyleDesc}
                onChange={e => setNewStyleDesc(e.target.value)}
                placeholder={t(
                  language,
                  '结论先行，先给差异证据再展开细节，无客套废话。',
                  'Short answers first, then detail. No filler words.',
                )}
              />
              <div className="mp-style-modal-actions">
                <button
                  type="button"
                  className="cds-btn is-sm"
                  onClick={() => setNewStyleModalOpen(false)}
                >
                  {t(language, '取消', 'Cancel')}
                </button>
                <button
                  type="button"
                  className="cds-btn is-sm is-primary"
                  disabled={!newStyleDesc.trim()}
                  onClick={() => {
                    const name =
                      newStyleName.trim() ||
                      t(language, '自定义风格', 'Custom style');
                    const id = `custom-${Date.now()}`;
                    const nextList = saveCustomOutputStyle({
                      id,
                      name,
                      nameZh: name,
                      description: newStyleDesc.trim(),
                      descriptionZh: newStyleDesc.trim(),
                      promptDirective: `Output style (${name}): ${newStyleDesc.trim()}`,
                      custom: true,
                    });
                    setCustomStyles(nextList);
                    setOutputStyle(id);
                    try {
                      window.localStorage.setItem(ACTIVE_STYLE_STORAGE_KEY, id);
                    } catch {
                      // ignore
                    }
                    setNewStyleName('');
                    setNewStyleDesc('');
                    setNewStyleModalOpen(false);
                  }}
                >
                  {t(language, '保存并启用', 'Create & apply')}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </header>

      <div className="mpw-scrollbody">
        {errorText ? (
          <RunErrorAlert
            message={errorText}
            language={language}
            onDismiss={onDismissError}
          />
        ) : null}

        {!hasContent ? (
          <section
            className="mp-studio-home"
            id="studio-home"
            aria-label="Studio home"
            data-testid="v4-home-empty"
          >
            <header className="mp-home-heading">
              <StarburstMark size={40} prismatic spinning={busy} />
              <h1 id="studio-home-title">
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
            </header>
          </section>
        ) : (
          /* Editorial Conversation Stream (reading rhythm + 7-stop scroll fade) */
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
              const distFromBottom =
                el.scrollHeight - el.scrollTop - el.clientHeight;
              const near = distFromBottom <= 48;
              isNearBottomRef.current = near;

              setSelectionBar(null);
            }}
          >
            <ConversationTranscript
              scope={
                String(session?.id) +
                ':' +
                currentChannel?.id +
                ':' +
                hasContent
              }
              data-testid="v4-chat-stream"
            >
              {postsWithDates.length === 0 && !historyMarker ? (
                <SlackChannelWelcome
                  channelTitle={
                    session
                      ? localizeSessionTitle(session.title, language)
                      : t(language, '新建研发流程', 'New workflow')
                  }
                  botName={
                    session?.id === BOT_INBOX_SESSION_ID
                      ? t(language, 'Harnessless Bot', 'Harnessless Bot')
                      : t(language, '原生工作线程', 'Native Thread')
                  }
                  theme={theme}
                  language={language}
                  busy={busy}
                  onSelectPrompt={prompt => {
                    setComposerDraft(prev => ({...prev, text: prompt}));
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
                  const approval = pendingCommandApprovals.find(
                    item => item.postId === post.id,
                  );
                  if (approval)
                    return (
                      <ApprovalReceipt
                        key={key}
                        approval={approval}
                        language={language}
                      />
                    );
                  if (post.modelLabel?.startsWith('Approval Gate ·'))
                    return null;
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
                  const imageAtts = post.attachments.filter(
                    a => a.kind === 'image' && Boolean(a.url),
                  );
                  const legacyMeetingAtt = post.attachments.find(
                    a => a.kind === 'meeting_card',
                  );
                  const turnNoticeAtt = post.attachments.find(
                    a => a.kind === 'turn_notice' && Boolean(a.notice),
                  );
                  const turnNotice = turnNoticeAtt?.notice;
                  const wrapUpAtts = post.attachments.filter(
                    a => a.kind === 'turn_wrap_up' && Boolean(a.wrapUp),
                  );
                  const bgCmdAtts = post.attachments.filter(
                    a =>
                      a.kind === 'background_command' &&
                      Boolean(a.backgroundTask),
                  );
                  const compactedAtt = post.attachments.find(
                    a =>
                      a.kind === 'session_compacted' && Boolean(a.compaction),
                  );
                  const otherAtts = post.attachments.filter(
                    a =>
                      !(a.kind === 'image' && Boolean(a.url)) &&
                      a.kind !== 'meeting_card' &&
                      a.kind !== 'swarm_thread' &&
                      a.kind !== 'bot_summary' &&
                      a.kind !== 'workspace_project' &&
                      a.kind !== 'tool_trace' &&
                      a.kind !== 'prompt_suggestions' &&
                      a.kind !== 'turn_notice' &&
                      a.kind !== 'turn_wrap_up' &&
                      a.kind !== 'background_command' &&
                      a.kind !== 'session_compacted' &&
                      (post.authorKind === 'human' || !fileReceipt(a)),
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
                  const humanImageAtts = isHuman
                    ? post.attachments.filter(
                        att => att.kind === 'image' && Boolean(att.url),
                      )
                    : [];
                  const humanFileAtts = isHuman
                    ? post.attachments.filter(att => att.kind === 'file')
                    : [];
                  const humanImageGallery: LightboxImageItem[] =
                    humanImageAtts.map(att => ({
                      src: att.url!,
                      alt: att.fileName || att.title,
                      fileName: att.fileName || att.title,
                    }));
                  const {
                    items: mappedPostTools,
                    activity,
                    summary: reasoningSummary,
                  } = postToolActivity(post);
                  const work = botWork.groups.get(post.id);
                  const savedPlan = planFromPost(post);
                  const replyForHuman = isHuman
                    ? channelTopPosts.find(
                        candidate => candidate.id === 'chief-reply-' + post.id,
                      )
                    : undefined;
                  const replyHasNoticePlan = Boolean(
                    replyForHuman?.attachments.some(
                      a => a.kind === 'turn_notice' && a.notice,
                    ) &&
                    replyForHuman &&
                    planFromPost(replyForHuman),
                  );
                  const hasNewerActivePlan = Boolean(
                    activeTurn?.planItems?.length ||
                    (savedPlan &&
                      channelTopPosts.some(
                        later =>
                          later.createdAt > post.createdAt &&
                          planFromPost(later) !== null,
                      )),
                  );
                  const directPhase =
                    turnNotice &&
                    savedPlan?.some(item => item.status !== 'completed') &&
                    !hasNewerActivePlan
                      ? 'interrupted'
                      : queuedPlanPhase(post, unreadQueue);
                  if (
                    savedPlan !== null &&
                    !turnNotice &&
                    !post.content.trim() &&
                    post.attachments.every(att => att.traceMode === 'plan')
                  ) {
                    return (
                      <PlanStreamCard
                        key={key}
                        planId={post.id}
                        items={savedPlan}
                        language={language}
                        phase={directPhase}
                      />
                    );
                  }

                  return (
                    <Fragment key={key}>
                      {dateLabel ? (
                        <div className="cds-date-sep">
                          <span>{dateLabel}</span>
                        </div>
                      ) : null}

                      {compactedAtt?.compaction ? (
                        <SessionCompactedDivider
                          compaction={compactedAtt.compaction}
                          language={language}
                        />
                      ) : null}

                      {isHuman ? (
                        <ConversationTurn
                          human
                          actions={messageActions}
                          testId={`collab-post-${post.id}`}
                          tabIndex={focusPostId === post.id ? -1 : undefined}
                          beforeBubble={
                            humanImageAtts.length > 0 ? (
                              <div
                                className={`cds-user-image-grid${humanImageAtts.length === 1 ? ' is-single' : ''}`}
                                data-testid="user-image-grid"
                              >
                                {humanImageAtts.map((att, imgIdx) => (
                                  <button
                                    key={att.id}
                                    type="button"
                                    className="cds-user-image-thumb"
                                    data-testid="user-image-thumb"
                                    aria-label={att.fileName || att.title}
                                    onClick={() =>
                                      openGalleryLightbox(
                                        humanImageGallery,
                                        imgIdx,
                                      )
                                    }
                                  >
                                    <img
                                      src={resolveApiMediaUrl(att.url)}
                                      alt={att.fileName || att.title}
                                      loading="lazy"
                                    />
                                  </button>
                                ))}
                              </div>
                            ) : null
                          }
                          additions={
                            humanFileAtts.length > 0 ? (
                              <div className="sd-feed-attachments">
                                {humanFileAtts.map(att => (
                                  <RichMediaAttachment
                                    key={att.id}
                                    postId={post.id}
                                    attachment={att}
                                    busy={busy}
                                    language={language}
                                    onOpenTab={onOpenTab}
                                    onZoomImage={openSingleLightbox}
                                  />
                                ))}
                              </div>
                            ) : null
                          }
                        >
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
                            onImageClick={openSingleLightbox}
                          />
                        </ConversationTurn>
                      ) : (
                        <ConversationTurn
                          human={false}
                          actions={messageActions}
                          testId={`collab-post-${post.id}`}
                          heading={
                            session?.id === BOT_INBOX_SESSION_ID ? (
                              <div className="mp-chat-speaker-quiet">
                                {(() => {
                                  const botVis =
                                    resolveBotVisual(post.authorId) ??
                                    (isBotOrchestratorPost(post)
                                      ? resolveBotVisual('chief-supervisor')
                                      : null);
                                  return botVis ? (
                                    <span
                                      className="bot-speaker-mascot"
                                      aria-hidden="true"
                                    >
                                      <BotAvatar
                                        avatar={botVis.avatar}
                                        avatarColor={botVis.avatarColor}
                                        avatarOutfit={botVis.avatarOutfit}
                                        name={
                                          language === 'zh-CN'
                                            ? botVis.nameZh
                                            : botVis.nameEn
                                        }
                                        size={20}
                                        rounded="circle"
                                      />
                                    </span>
                                  ) : (
                                    <span
                                      className="ws-agent-circle-avatar is-xs"
                                      aria-hidden="true"
                                    >
                                      {post.authorId.includes('archive') ||
                                      post.authorName.includes('归档') ? (
                                        <CdsIcon name="FileText" size="xs" />
                                      ) : (
                                        <AgentBrandIcon
                                          kernelId={resolveBrandForAgent({
                                            avatarKey:
                                              post.authorAvatar ||
                                              post.authorId,
                                          })}
                                          theme={theme}
                                          size={13}
                                        />
                                      )}
                                    </span>
                                  );
                                })()}
                                <button
                                  type="button"
                                  className="cds-assistant-name"
                                  onClick={() =>
                                    onOpenTab('profile', {
                                      memberId: post.authorId,
                                    })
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
                                {post.threadStatus === 'resolved' ? (
                                  <span className="sd-pill is-success">
                                    {t(language, '已确认', 'Resolved')}
                                  </span>
                                ) : null}
                              </div>
                            ) : undefined
                          }
                        >
                          {(() => {
                            const isDispatchNoise =
                              Boolean(swarmAtt) &&
                              /^(?:已派发(?:只读分析|线程|任务)[「「]|Dispatched\s+(?:read-only\s+)?(?:thread|analysis))/iu.test(
                                post.content.trim(),
                              );
                            const dispatchTitle =
                              liveSwarm?.title ?? swarmAtt?.title ?? '';
                            const openSwarmThread = () => {
                              const matchingLive =
                                liveSwarm &&
                                liveThreads.find(
                                  lt => lt.threadId === liveSwarm.threadId,
                                );
                              if (matchingLive && onOpenLiveThread) {
                                onOpenLiveThread(matchingLive);
                              } else {
                                onOpenTab('thread', {
                                  threadId: post.id,
                                });
                              }
                            };
                            const swarmCardState =
                              liveSwarm?.status === 'running'
                                ? 'running'
                                : liveSwarm?.status === 'queued'
                                  ? 'starting'
                                  : liveSwarm?.status === 'awaiting_human'
                                    ? 'needs_you'
                                    : liveSwarm?.status === 'failed'
                                      ? 'failed'
                                      : 'done';

                            return (
                              <>
                                <TurnActivityBlocks
                                  activity={activity}
                                  summary={reasoningSummary}
                                  items={mappedPostTools}
                                  language={language}
                                  onOpenLightbox={openGalleryLightbox}
                                />
                                {swarmAtt && dispatchTitle ? (
                                  <ClaudeSessionLaunchCard
                                    title={dispatchTitle}
                                    caption={
                                      liveSwarm?.summary &&
                                      liveSwarm.summary.trim() !==
                                        dispatchTitle.trim()
                                        ? liveSwarm.summary
                                        : undefined
                                    }
                                    meta={
                                      liveSwarm?.modelLabel?.trim() ||
                                      (post.modelLabel &&
                                      post.modelLabel !== 'Bot Dispatch'
                                        ? post.modelLabel
                                        : undefined)
                                    }
                                    pullRequest={liveSwarm?.pullRequest}
                                    state={swarmCardState}
                                    language={language}
                                    threadId={
                                      liveSwarm?.threadId ??
                                      swarmAtt.swarmThreadId
                                    }
                                    testId="sd-swarm-open-btn"
                                    onOpen={openSwarmThread}
                                  />
                                ) : null}
                                {bgCmdAtts.map(att => (
                                  <BackgroundCommandRow
                                    key={att.id}
                                    task={att.backgroundTask!}
                                    language={language}
                                    onInspect={onInspectBackgroundTask}
                                  />
                                ))}
                                {wrapUpAtts.map(att => (
                                  <TurnWrapUpCard
                                    key={att.id}
                                    postId={post.id}
                                    wrapUp={att.wrapUp!}
                                    language={language}
                                    busy={busy}
                                    onRespond={onRespondWrapUp}
                                  />
                                ))}
                                {turnNotice ? (
                                  <TurnInlineNoticeRow
                                    notice={turnNotice}
                                    language={language}
                                    canRetry={
                                      post.id === retryNoticePostId &&
                                      !turnNotice.settled &&
                                      !activeTurn
                                    }
                                    busy={busy}
                                    activeModelLabel={activeModelRetryLabel}
                                    hasIncompletePlan={Boolean(
                                      savedPlan?.some(
                                        item => item.status !== 'completed',
                                      ),
                                    )}
                                    onRetryTurn={() =>
                                      handleRetryNoticeTurn(post)
                                    }
                                  />
                                ) : null}
                                {savedPlan &&
                                  (!post.id.startsWith('chief-reply-') ||
                                    Boolean(turnNotice)) && (
                                    <PlanStreamCard
                                      planId={post.id}
                                      items={savedPlan}
                                      language={language}
                                      phase={directPhase}
                                    />
                                  )}
                                {!isDispatchNoise &&
                                !(
                                  turnNotice &&
                                  (!post.content.trim() ||
                                    turnNotice.kind === 'interrupted' ||
                                    post.content.trim() ===
                                      turnNotice.details?.trim())
                                ) ? (
                                  <div className="mp-chat-answer">
                                    <MpMarkdown
                                      text={post.content}
                                      onMentionClick={handle => {
                                        const clean = handle.startsWith('@')
                                          ? handle
                                          : `@${handle}`;
                                        commitComposerToken({
                                          kind: 'mention',
                                          raw: clean,
                                          label: clean,
                                          icon: 'Agent',
                                        });
                                        inputRef.current?.focus();
                                      }}
                                      onImageClick={openSingleLightbox}
                                    />
                                  </div>
                                ) : null}
                              </>
                            );
                          })()}

                          <ConversationFileReceipts
                            attachments={post.attachments}
                            {...fileTails.get(post.id)}
                            settled={fileTails.has(post.id)}
                            save={(id, text) =>
                              onSaveMockupHtml(post.id, id, text)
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
                            <ClaudeSessionLaunchCard
                              title={
                                legacyMeetingAtt.meetingTitle ||
                                legacyMeetingAtt.title
                              }
                              state="done"
                              language={language}
                              testId="sd-swarm-open-btn"
                              onOpen={() =>
                                onOpenTab('thread', {threadId: post.id})
                              }
                            />
                          ) : null}

                          {imageAtts.length > 0 ? (
                            <div
                              className={
                                imageAtts.length >= 2
                                  ? 'cds-assistant-image-grid'
                                  : 'sd-feed-attachments'
                              }
                            >
                              {imageAtts.map((att, imgIdx) => {
                                const gallery: LightboxImageItem[] =
                                  imageAtts.map(a => ({
                                    src: a.url!,
                                    alt: a.fileName || a.title,
                                    fileName: a.fileName || a.title,
                                  }));
                                return (
                                  <RichMediaAttachment
                                    key={att.id}
                                    postId={post.id}
                                    attachment={att}
                                    busy={busy}
                                    language={language}
                                    onOpenTab={onOpenTab}
                                    onZoomImage={() =>
                                      openGalleryLightbox(gallery, imgIdx)
                                    }
                                  />
                                );
                              })}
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
                                  onZoomImage={openSingleLightbox}
                                />
                              ))}
                            </div>
                          ) : null}
                        </ConversationTurn>
                      )}
                      {(() => {
                        const liveTargetHumanId = isHuman
                          ? deferredHumanPostIds.has(post.id)
                            ? undefined
                            : post.id
                          : settledNoticeTargetByPostId.get(post.id);
                        if (!liveTargetHumanId) return null;
                        const ownsTarget =
                          matchingTurn?.postId === liveTargetHumanId;
                        const targetPlan = ownsTarget
                          ? (matchingTurn.planItems ??
                            chiefPlans.get(liveTargetHumanId))
                          : chiefPlans.get(liveTargetHumanId);
                        const targetStalePlan =
                          ownsTarget && targetPlan === undefined
                            ? priorPlan
                            : undefined;
                        const awaitsTargetChild =
                          liveTargetHumanId === lastUserPost &&
                          sessionThreads.some(
                            thread =>
                              thread.sourcePostId === liveTargetHumanId &&
                              !thread.error &&
                              !thread.isStalled &&
                              ['starting', 'running', 'monitoring'].includes(
                                thread.status,
                              ),
                          );
                        const targetPhase =
                          ownsTarget &&
                          matchingTurn.phase !== 'done' &&
                          liveTargetHumanId === lastUserPost
                            ? chiefPlanPhase(matchingTurn)
                            : awaitsTargetChild
                              ? 'waiting'
                              : 'settled';
                        return (
                          <>
                            {(isHuman
                              ? !replyHasNoticePlan &&
                                (post.id === lastUserPost ||
                                  ownsTarget ||
                                  targetPlan !== undefined)
                              : ownsTarget || targetPlan !== undefined) && (
                              <PlanStreamCard
                                planId={'chief-reply-' + liveTargetHumanId}
                                items={targetPlan ?? targetStalePlan}
                                language={language}
                                phase={targetStalePlan ? 'stale' : targetPhase}
                              />
                            )}
                            {activeTurn?.postId === liveTargetHumanId && (
                              <ChiefTurnActivity
                                turn={activeTurn}
                                events={chiefToolEvents}
                                language={language}
                              />
                            )}
                          </>
                        );
                      })()}
                      {work &&
                        (() => {
                          const summaryPost = work.summary;
                          const summaryVis =
                            resolveBotVisual(summaryPost?.authorId) ??
                            resolveBotVisual('chief-supervisor');
                          const summaryTimeStr = summaryPost
                            ? new Date(
                                summaryPost.createdAt,
                              ).toLocaleTimeString(
                                language === 'en' ? 'en-US' : 'zh-CN',
                                {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  hour12: language === 'en',
                                },
                              )
                            : '';
                          return (
                            <ConversationTurn
                              human={false}
                              testId={
                                summaryPost
                                  ? `collab-post-${summaryPost.id}`
                                  : `bot-work-${post.id}`
                              }
                              heading={
                                session?.id === BOT_INBOX_SESSION_ID ? (
                                  <div className="mp-chat-speaker-quiet">
                                    {summaryVis ? (
                                      <span
                                        className="bot-speaker-mascot"
                                        aria-hidden="true"
                                      >
                                        <BotAvatar
                                          avatar={summaryVis.avatar}
                                          avatarColor={summaryVis.avatarColor}
                                          avatarOutfit={summaryVis.avatarOutfit}
                                          name={
                                            language === 'zh-CN'
                                              ? summaryVis.nameZh
                                              : summaryVis.nameEn
                                          }
                                          size={20}
                                          rounded="circle"
                                        />
                                      </span>
                                    ) : null}
                                    <span className="cds-assistant-name">
                                      {summaryVis
                                        ? language === 'zh-CN'
                                          ? summaryVis.nameZh
                                          : summaryVis.nameEn
                                        : t(
                                            language,
                                            'Harnessless Bot',
                                            'Harnessless Bot',
                                          )}
                                    </span>
                                  </div>
                                ) : undefined
                              }
                              actions={
                                summaryPost ? (
                                  <MessageActions
                                    post={summaryPost}
                                    timeLabel={summaryTimeStr}
                                    language={language}
                                    busy={busy}
                                    lastPostId={channelTopPosts.at(-1)?.id}
                                    onHistory={onPostHistory}
                                    focusComposer={() =>
                                      inputRef.current?.focus()
                                    }
                                  />
                                ) : null
                              }
                            >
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
                            </ConversationTurn>
                          );
                        })()}
                    </Fragment>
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

              {/* Consolidated Quiet Tool Activity Groups */}
              {messages
                .filter(m => m.traceItems && m.traceItems.length > 0)
                .map(msg => {
                  const mappedTools: StreamToolCallItem[] = (
                    msg.traceItems ?? []
                  ).map((tr, i) => ({
                    id: `${msg.id}-tr-${i}`,
                    name:
                      tr.shell || tr.webFetch
                        ? tr.verb
                        : `${tr.verb} · ${tr.object}`,
                    input: tr.webFetch ?? tr.toolInput,
                    fileRead: tr.fileRead,
                    fileEvidence: tr.fileEvidence,
                    fileChange: tr.fileChange,
                    target:
                      tr.fileChange?.path ??
                      tr.fileRead?.path ??
                      (tr.kernelId ? kernelLabel(tr.kernelId) : undefined),
                    output:
                      tr.fileChange?.patch ??
                      (tr.webFetch
                        ? (tr.detail ?? tr.object)
                        : [tr.outcome, tr.detail].filter(Boolean).join('\n')),
                    ...tr.shell,
                    state:
                      tr.status === 'done' || tr.status === 'ok'
                        ? 'done'
                        : tr.status === 'failed'
                          ? 'failed'
                          : 'busy',
                  }));
                  return (
                    <ClaudeToolActivityStack
                      key={msg.id}
                      items={mappedTools}
                      language={language}
                    />
                  );
                })}

              <div ref={streamEndRef} />
            </ConversationTranscript>

            {selectionBar ? (
              <div
                className="mp-selection-bar"
                data-testid="chat-selection-bar"
                style={{
                  left: `${selectionBar.left}px`,
                  top: `${selectionBar.top}px`,
                  transform: 'translateX(-50%)',
                }}
                onMouseDown={ev => ev.preventDefault()}
              >
                <button
                  type="button"
                  className="mp-selection-bar-btn"
                  onClick={() => {
                    quoteIntoComposer(selectionBar.text);
                    setSelectionBar(null);
                    window.getSelection()?.removeAllRanges();
                  }}
                >
                  {t(language, '引用回复', 'Quote')}
                </button>
                <button
                  type="button"
                  className="mp-selection-bar-btn"
                  onClick={() => {
                    void navigator.clipboard.writeText(selectionBar.text);
                    setSelectionBar(null);
                    window.getSelection()?.removeAllRanges();
                  }}
                >
                  {t(language, '复制', 'Copy')}
                </button>
              </div>
            ) : null}
          </div>
        )}

        <ConversationTail
          viewport={streamViewportRef}
          end={streamEndRef}
          streaming={Boolean(activeTurn)}
          language={language}
          scope={
            String(session?.id) + ':' + currentChannel?.id + ':' + hasContent
          }
        />
        {session?.sessionKind === 'workspace' &&
          !workspaceBot &&
          currentChannel?.id === displayChannels[0]?.id && (
            <ProjectAcceptanceCards
              key={session.id}
              sessionId={session.id}
              language={language}
              onOpenThread={id => onOpenTab('thread', {threadId: id})}
            />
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
        <ImageCarouselLightbox
          images={lightbox.images}
          activeIndex={lightbox.index}
          language={language}
          onChangeIndex={nextIdx =>
            setLightbox(prev => (prev ? {...prev, index: nextIdx} : null))
          }
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </section>
  );
}
