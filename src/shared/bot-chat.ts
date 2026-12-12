export function isWorkspaceProjectsCommand(text: string): boolean {
  return stripCoordinatorAddress(text).toLowerCase() === '/projects';
}

function stripCoordinatorAddress(text: string): string {
  return text
    .trim()
    .replace(/^@coordinator(?:[\s,，:：]+|$)/i, '')
    .trim();
}

export function isWorkspaceProjectQuery(text: string): boolean {
  if (isWorkspaceProjectsCommand(text)) return true;
  const question = stripCoordinatorAddress(text).replace(/[?？。.!！]+$/, '');
  const chinese = question
    .replace(/^(?:你)?(?:能不能|能否|可以|能|请)(?:帮我|给我)?/, '')
    .replace(/^(?:解答一下|看一下|看看|说一下)[，,\s]*/, '')
    .replace(/^我手上/, '我');
  return (
    /^(?:告诉我)?(?:目前|当前|现在)?我?(?:目前|当前|现在)?(?:正在|还在|在)?(?:同步|并行)?(?:推进|进行|开展|做)的项目(?:都有|有|是)(?:哪些|哪几个|什么)(?:吗|呢)?$/.test(
      chinese,
    ) ||
    /^(?:列出|列一下)(?:我)?(?:目前|当前|现在)?(?:正在|还在|在)?(?:同步|并行)?(?:推进|进行|开展|做)的(?:工作区)?项目$/.test(
      chinese,
    ) ||
    /^(?:我)?(?:目前|当前|现在)?(?:都有|有)哪些(?:正在|还在|在)?(?:同步|并行)?(?:推进|进行|开展|做)的(?:工作区)?项目(?:吗|呢)?$/.test(
      chinese,
    ) ||
    /^(?:(?:这个|当前)(?:工作区|工作空间)(?:里|中))?(?:我)?(?:目前|当前|现在)?(?:都)?(?:正在|还在|在)?(?:同步|并行)?(?:推进|进行|开展|做)(?:哪些|什么)(?:工作区)?项目(?:吗|呢)?$/.test(
      chinese,
    ) ||
    /^(?:please\s+)?(?:(?:can|could) you\s+)?(?:list (?:my|the) (?:currently )?(?:active|in-progress) (?:workspace )?projects|(?:tell me )?(?:what|which) projects (?:am i|are we) (?:currently )?working on(?: in parallel)?|(?:what|which) (?:workspace )?projects are (?:currently )?in progress)$/i.test(
      question,
    )
  );
}
export const BOT_INBOX_SESSION_ID = 'engineering-bot-inbox';

export function isBotInboxConversation(id: string): boolean {
  return id === BOT_INBOX_SESSION_ID || id.startsWith('inbox-fork-');
}

export function scopedEditResumePrefix(
  threadId: string,
  paths: readonly string[],
): string {
  return `/delegate-edit --resume-failed ${threadId} ${paths.join(',')} -- `;
}

export function scopedEditRevalidationCommand(threadId: string): string {
  return `/delegate-edit --resume-failed ${threadId} --revalidate-only`;
}

export type BotDelegationRequest =
  | {readonly kind: 'analysis'; readonly goal: string}
  | {
      readonly kind: 'write';
      readonly goal: string;
      readonly paths: readonly string[];
      readonly retryWithOfflineNpm?: true;
      readonly resumeFailedThreadId?: string;
      readonly revalidateOnly?: true;
    };

const naturalEditVerb =
  /^请\s*(?:帮我|替我)?\s*(?:直接)?(?:创建|新建|新增|修改|更新|编辑|实现|交付)\s*(?:文件[：:]?\s*)?/u;
const additionalEditVerb =
  /^(?:(?:并且|并|同时|同步|一并|另外|还要|再|也|随后|接着|顺便|请)\s*)+(?:创建|新建|新增|修改|更新|编辑|实现|交付)\s*(?:文件[：:]?\s*)?/u;

export function isQuotedOrDeferredFileEdit(text: string): boolean {
  if (
    !/请\s*(?:帮我|替我)?\s*(?:直接)?(?:创建|新建|新增|修改|更新|编辑|实现|交付)/u.test(
      text,
    )
  )
    return false;
  const isIllustration =
    /原话|原文如下|转述|复述|转发|引用|举例|示例|写道|对方说|用户说|假设|假如|假定|设想|倘若|除非|(?:如果|例如|比如)[^。\n]{0,32}请|[“「『《"'\x60]\s*请(?:帮我|替我)?(?:直接)?(?:创建|新建|新增|修改|更新|编辑|实现|交付)|[：:]\s*\n\s*请/u;
  const isDeferred =
    /(?:等|待)[^\n。！？?]{0,24}(?:确认|同意|批准|答复|允许|点头|通知)|(?:确认|同意|批准|许可)(?:后|之后|以前|之前|再|才)|(?:先|暂时|暂且)?(?:不要|别|禁止|无需|不需要|不能|不必|勿|暂停|暂缓)\s*(?:立即|直接|实际|真的|现在)?(?:执行|动手|写|改|动|创建|提交|实施|开始|做|运行)|(?:稍后|以后|之后|回头|一会儿)再(?:做|动手|执行|改|写)|(?:仅|只)(?:讨论|分析|解释|评估|规划|给建议|给方案)/u;
  const unresolvedProject =
    /(?:项目|工程|仓库)[^\n。！？?]{0,40}(?:(?:没|未|不)(?:有)?(?:选定|决定|明确|确定|定|选)|待定)|(?:还没|尚未|不确定|不知道)[^\n。！？?]{0,20}(?:哪个|哪一|哪座|哪份)(?:项目|工程|仓库)/u;
  return (
    isIllustration.test(text) ||
    isDeferred.test(text) ||
    unresolvedProject.test(text) ||
    /^\s*(?:>|\x60{3}|~{3})/m.test(text)
  );
}
const naturalPath =
  /^(?:`([\p{L}\p{N}_.\\/ -]+)`|((?:[a-z0-9_.-]+[\\/])*[a-z0-9_-][a-z0-9_.-]*\.[a-z0-9][a-z0-9_-]*))/iu;
const quoteEnd = new Map([
  ['“', '”'],
  ['‘', '’'],
  ['「', '」'],
  ['『', '』'],
  ['《', '》'],
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
]);

function naturalEditClauses(text: string): string[] {
  const clauses: string[] = [];
  const quotes: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    const closer = quotes.at(-1);
    if (closer === "'" || closer === '"' || closer === '`') {
      if (char === '\\' && closer !== '`') i++;
      if (char === closer) quotes.pop();
      continue;
    }
    if (char === closer) {
      quotes.pop();
      continue;
    }
    const closingQuote = quoteEnd.get(char);
    if (closingQuote) quotes.push(closingQuote);
    if (quotes.length) continue;
    const trailingPeriod =
      char === '.' && (i === text.length - 1 || /\s/.test(text[i + 1] ?? ''));
    if (/[。！？!?；;\n]/.test(char) || trailingPeriod) {
      clauses.push(text.slice(start, /[？?]/.test(char) ? i + 1 : i).trim());
      start = i + 1;
    }
  }
  if (quotes.length) return [];
  return [...clauses, text.slice(start).trim()];
}

function naturalEditPaths(text: string): string[] {
  const paths: string[] = [];
  let remaining = text.trim();
  while (remaining) {
    const path = naturalPath.exec(remaining);
    if (!path) return [];
    paths.push(
      (path[1] ?? path[2] ?? '').replace(/\\/g, '/').replace(/^\.\//, ''),
    );
    remaining = remaining.slice(path[0].length).trim();
    const separator = /^(、|[，,]|和|以及|及|与)\s*/.exec(remaining);
    if (!separator) {
      if (additionalEditVerb.test(remaining)) {
        remaining = remaining.replace(additionalEditVerb, '');
        continue;
      }
      return !remaining ||
        (/^[:：]/.test(remaining) &&
          !/(?:创建|新建|修改|更新|编辑|交付)/u.test(remaining))
        ? paths
        : [];
    }
    remaining = remaining.slice(separator[0].length);
    if (additionalEditVerb.test(remaining)) {
      remaining = remaining.replace(additionalEditVerb, '');
      continue;
    }
    if (
      /^(?:导出|实现|包含|内容|要求|功能|增加|修复|将|使|把|以|并)/.test(
        remaining,
      ) &&
      /^[，,]/.test(separator[0]) &&
      !naturalPath.test(remaining) &&
      !/(?:创建|新建|修改|更新|编辑|交付)/u.test(remaining)
    ) {
      return paths;
    }
  }
  return [];
}

export function parseNaturalBotEdit(
  text: string,
): Extract<BotDelegationRequest, {kind: 'write'}> | 'needs-file-scope' | null {
  const command = stripCoordinatorAddress(text);
  if (
    command.startsWith('/') ||
    isQuotedOrDeferredFileEdit(command) ||
    /^\s*(?:>|\x60{3}|~{3})/m.test(command) ||
    /^(?: {4}|\t)\s*请/m.test(text)
  ) {
    return null;
  }
  const clauses = naturalEditClauses(command);
  if (
    clauses.some(clause =>
      /^(?:如果|假如|假设|假定|设想|倘若|例如|比如|示例|举例|请举例|请模拟|引用|转述|复述|请引用|请复述|上一条回复|原话|助手回复|(?:请)?(?:先)?(?:仅|只)(?:分析|讨论|给出)|(?:先)?(?:不要|禁止|无需|不需要)(?:改|写|动|创建|提交))/u.test(
        clause,
      ),
    )
  ) {
    return null;
  }
  const intents = clauses.filter(clause => naturalEditVerb.test(clause));
  if (!intents.length || intents.some(clause => /[？?]/.test(clause)))
    return null;
  const scopes = clauses
    .filter(
      clause => naturalEditVerb.test(clause) || additionalEditVerb.test(clause),
    )
    .map(clause =>
      naturalEditPaths(
        clause.replace(naturalEditVerb, '').replace(additionalEditVerb, ''),
      ),
    );
  if (scopes.some(paths => !paths.length)) return 'needs-file-scope';
  const paths = [...new Set(scopes.flat())];
  // A file mentioned outside the parsed directives can only narrow our confidence.
  // Never expand write authority to an extra file by matching its name in prose.
  for (const clause of clauses) {
    if (
      !/(?:创建|新建|新增|修[改复]|改动|改写|写入|编辑|更新|同步|调整|交付|变更|重写|替换|补充)/u.test(
        clause,
      )
    )
      continue;
    const mentions = clause.matchAll(
      /\x60([^\x60\n]+\.[\p{L}\d]+)\x60|((?:[a-z\d_.-]+[\\/])*[a-z\d_-][a-z\d_.-]*\.[a-z][a-z\d_-]*)(?![a-z\d_.\\/-])/giu,
    );
    for (const mention of mentions) {
      const file = (mention[1] ?? mention[2] ?? '')
        .replace(/\\/g, '/')
        .replace(/^\.\//, '');
      if (!paths.includes(file)) return 'needs-file-scope';
    }
  }
  return {kind: 'write', goal: text, paths};
}

export function parseBotDelegation(text: string): BotDelegationRequest | null {
  const command = stripCoordinatorAddress(text);
  const write = /^\/delegate-edit(?:\s+|$)([\s\S]*)$/i.exec(command);
  if (write) {
    let body = write[1] ?? '';
    const retry =
      /^--resume-failed\s+((?:sw|wk)-[a-f0-9]{8})\s+--revalidate-only\s*$/i.exec(
        body,
      );
    if (retry?.[1]) {
      return {
        kind: 'write',
        goal: '',
        paths: [],
        resumeFailedThreadId: retry[1].toLowerCase(),
        revalidateOnly: true,
      };
    }
    let retryWithOfflineNpm: true | undefined;
    let resumeFailedThreadId: string | undefined;
    while (body.startsWith('--')) {
      const offline = /^--npm-offline\s+/i.exec(body);
      const resume = /^--resume-failed\s+((?:sw|wk)-[a-f0-9]{8})\s+/i.exec(
        body,
      );
      if (offline && !retryWithOfflineNpm) {
        retryWithOfflineNpm = true;
        body = body.slice(offline[0].length);
      } else if (resume?.[1] && !resumeFailedThreadId) {
        resumeFailedThreadId = resume[1].toLowerCase();
        body = body.slice(resume[0].length);
      } else {
        return {kind: 'write', goal: '', paths: []};
      }
    }
    const parts = /^(.+?)\s+--\s+([\s\S]+)$/.exec(body);
    const paths =
      parts?.[1]?.split(',').map(path => path.trim().replace(/\\/g, '/')) ?? [];
    return {
      kind: 'write',
      goal: parts?.[2]?.trim() ?? '',
      paths,
      retryWithOfflineNpm,
      resumeFailedThreadId,
    };
  }
  const goal =
    /^(?:\/delegate(?:\s+|$)|并行派工[：:]\s*|(?:请|帮我)?(?:让|请)(?:工程\s*)?(?:bot|协调员|协调官)\s*(?:分工|并行)(?:分析|评估|梳理)[：:,，\s]*)([\s\S]*)$/i.exec(
      command,
    );
  return goal ? {kind: 'analysis', goal: goal[1]?.trim() ?? ''} : null;
}
