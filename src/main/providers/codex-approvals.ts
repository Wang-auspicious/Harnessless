import {randomUUID} from 'node:crypto';
import {
  providerRecord,
  type NativeProviderPrompt,
} from '../../shared/native-provider-prompt.ts';
import {
  forgetNativeProviderPrompt,
  registerNativeProviderPrompt,
} from './native-provider-prompts.ts';

export const MCP_ELICITATION = 'mcpServer/elicitation/request';
const timeoutMs = 90_000;

export function isCodexApproval(method: string): boolean {
  return (
    method === MCP_ELICITATION ||
    method === 'item/commandExecution/requestApproval' ||
    method === 'item/fileChange/requestApproval'
  );
}

export class CodexApprovals {
  private readonly pending = new Map<
    string | number,
    (status: 'cancelled' | 'worker-ended') => void
  >();
  private readonly publish?: (prompt: NativeProviderPrompt) => void;
  private readonly waiting: (active: boolean) => void;

  constructor(
    publish: ((prompt: NativeProviderPrompt) => void) | undefined,
    waiting: (active: boolean) => void,
  ) {
    this.publish = publish;
    this.waiting = waiting;
  }

  receive(
    id: number | string,
    method: string,
    params: Record<string, unknown>,
    scope: {
      threadId: string;
      turnId: string;
      cwd: string;
      mountedHost: boolean;
      hasGroundedChange?: (changeId: string) => boolean;
    },
    respond: (result: object) => unknown,
  ): void {
    if (this.pending.has(id)) return;
    const mcp = method === MCP_ELICITATION;
    const result = (
      action: 'accept' | 'decline' | 'cancel',
      content?: object,
    ) => (mcp ? {action, ...(content ? {content} : {})} : {decision: action});
    if (
      !scope.threadId ||
      params.threadId !== scope.threadId ||
      (params.turnId && scope.turnId && params.turnId !== scope.turnId)
    ) {
      respond(result('cancel'));
      return;
    }
    const meta = providerRecord(params._meta);
    const server = String(params.serverName ?? '');
    const schema = providerRecord(params.requestedSchema);
    const approval =
      mcp &&
      params.mode === 'form' &&
      meta.codex_approval_kind === 'mcp_tool_call' &&
      typeof meta.tool_name === 'string' &&
      schema.type === 'object' &&
      schema.properties !== null &&
      typeof schema.properties === 'object' &&
      !Array.isArray(schema.properties) &&
      Object.keys(providerRecord(schema.properties)).length === 0;
    const args = providerRecord(meta.tool_params);
    const tool = approval
      ? String(meta.tool_name)
      : mcp
        ? 'MCP'
        : method.includes('commandExecution')
          ? 'Bash'
          : 'Edit';
    if (
      approval &&
      scope.mountedHost &&
      server === 'harnessless' &&
      (tool === 'plan_update' ||
        (tool === 'spec_workflow_run' &&
          (args.action === 'status' ||
            (args.action === 'ground' &&
              typeof args.changeId === 'string' &&
              scope.hasGroundedChange?.(args.changeId)))))
    ) {
      respond(result('accept', {}));
      return;
    }
    if (!this.publish) {
      respond(result('cancel'));
      return;
    }
    const form = mcp && !approval && params.mode !== 'url';
    const reason = String(params.message ?? params.reason ?? '');
    const detail = [
      reason,
      scope.cwd,
      scope.threadId,
      approval
        ? JSON.stringify(meta.tool_params)
        : form
          ? JSON.stringify(schema)
          : String(
              params.url ??
                params.command ??
                providerRecord(params.parsedCmd).command ??
                params.grantRoot ??
                '',
            ),
    ]
      .filter(Boolean)
      .join('\n');
    const prompt: NativeProviderPrompt = {
      id: randomUUID(),
      provider: 'codex',
      sessionId: scope.threadId,
      toolName: tool,
      title: mcp
        ? server + ' · ' + tool
        : tool === 'Bash'
          ? '允许 Codex 执行命令'
          : '允许 Codex 修改工作区文件',
      detail,
      status: 'pending',
      expiresAt: new Date(Date.now() + timeoutMs).toISOString(),
      mcpElicitation: mcp || undefined,
      questions: form
        ? [
            {
              question: reason,
              header: detail + '\nJSON',
              allowsOther: true,
              multiSelect: false,
              options: [],
            },
          ]
        : [],
    };
    const finish = (
      status: NativeProviderPrompt['status'],
      decision?: NativeProviderPrompt['decision'],
    ) => {
      clearTimeout(timer);
      this.pending.delete(id);
      forgetNativeProviderPrompt(prompt.id);
      if (!this.pending.size) this.waiting(false);
      this.publish?.({...prompt, status, decision});
    };
    const timer = setTimeout(() => {
      respond(result('cancel'));
      finish('expired');
    }, timeoutMs);
    timer.unref?.();
    this.pending.set(id, status => {
      if (status === 'worker-ended') respond(result('cancel'));
      finish(status);
    });
    this.waiting(true);
    const reply = (
      action: 'accept' | 'decline' | 'cancel',
      content?: object,
    ) => {
      if (respond(result(action, content)) === false) {
        finish('worker-ended');
        throw new Error('Codex is no longer accepting replies.');
      }
    };
    registerNativeProviderPrompt(prompt.id, answer => {
      if (answer.action === 'cancel') {
        reply('cancel');
        finish('cancelled');
      } else if (answer.action === 'deny') {
        reply('decline');
        finish('answered', 'deny');
      } else if (form) {
        if (answer.action !== 'answer')
          throw new Error('Enter a JSON object for the MCP form.');
        const obj: unknown = JSON.parse(answer.answers[0]?.other ?? '');
        if (!obj || typeof obj !== 'object' || Array.isArray(obj))
          throw new Error('Expected a JSON object.');
        reply('accept', obj);
        finish('answered', 'answer');
      } else {
        if (answer.action !== 'allow')
          throw new Error('Expected an approval decision.');
        reply('accept', approval ? {} : undefined);
        finish('answered', 'allow');
      }
    });
    this.publish(prompt);
  }

  resolved(id: number | string): void {
    this.pending.get(id)?.('cancelled');
  }

  close(): void {
    for (const settle of this.pending.values()) settle('worker-ended');
  }
}
