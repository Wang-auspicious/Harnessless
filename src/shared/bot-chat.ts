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

export function scopedEditResumePrefix(
  threadId: string,
  paths: readonly string[],
): string {
  return `/delegate-edit --resume-failed ${threadId} ${paths.join(',')} -- `;
}

export type BotDelegationRequest =
  | {readonly kind: 'analysis'; readonly goal: string}
  | {
      readonly kind: 'write';
      readonly goal: string;
      readonly paths: readonly string[];
      readonly retryWithOfflineNpm?: true;
      readonly resumeFailedThreadId?: string;
    };

export function parseBotDelegation(text: string): BotDelegationRequest | null {
  const command = stripCoordinatorAddress(text);
  const write = /^\/delegate-edit(?:\s+|$)([\s\S]*)$/i.exec(command);
  if (write) {
    let body = write[1] ?? '';
    let retryWithOfflineNpm: true | undefined;
    let resumeFailedThreadId: string | undefined;
    while (body.startsWith('--')) {
      const offline = /^--npm-offline\s+/i.exec(body);
      const resume = /^--resume-failed\s+(sw-[a-f0-9]{8})\s+/i.exec(body);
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
