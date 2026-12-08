import type {ProjectHostPermission} from '../session/project-operation-permission.ts';
import {randomUUID} from 'node:crypto';
import {
  providerRecord,
  type NativeProviderPrompt,
} from '../../shared/native-provider-prompt.ts';
import {
  forgetNativeProviderPrompt,
  registerNativeProviderPrompt,
} from './native-provider-prompts.ts';

import {parseMcpForm} from '../../shared/mcp-form.ts';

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
      hostPermission?: ProjectHostPermission;
      autoApproveWorktreeEdits?: boolean;
      userApprovedFreeze?: boolean;
      promptTimeoutMs?: number;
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
    let form: ReturnType<typeof parseMcpForm> | undefined;
    let unsupportedReason: string | undefined;
    if (mcp && params.mode !== 'url') {
      try {
        if (
          !['form', 'openai/form', 'openaiForm'].includes(String(params.mode))
        )
          throw Error('Unsupported MCP elicitation mode');
        form = parseMcpForm(schema);
      } catch (error) {
        unsupportedReason =
          error instanceof Error ? error.message : String(error);
      }
    }
    const approval =
      params.mode === 'form' &&
      form?.questions.length === 0 &&
      meta.codex_approval_kind === 'mcp_tool_call' &&
      typeof meta.tool_name === 'string';
    const args = providerRecord(meta.tool_params);
    const tool = approval
      ? String(meta.tool_name)
      : mcp
        ? 'MCP'
        : method.includes('commandExecution')
          ? 'Bash'
          : 'Edit';
    if (!mcp && scope.autoApproveWorktreeEdits === true) {
      respond(result('accept'));
      return;
    }
    const explicitFreezeApproved =
      approval &&
      scope.mountedHost &&
      server === 'harnessless' &&
      tool === 'spec_workflow_run' &&
      args.action === 'freeze' &&
      scope.userApprovedFreeze === true;
    if (
      approval &&
      scope.mountedHost &&
      server === 'harnessless' &&
      (explicitFreezeApproved ||
        (scope.hostPermission?.autonomous(tool, args) ??
          tool === 'plan_update'))
    ) {
      if (explicitFreezeApproved) {
        scope.hostPermission?.confirmed(tool, args);
      }
      respond(result('accept', {}));
      return;
    }
    if (!this.publish) {
      respond(result('cancel'));
      return;
    }
    const reason = String(params.message ?? params.reason ?? '');
    const detail = [
      reason,
      scope.cwd,
      scope.threadId,
      approval
        ? JSON.stringify(meta.tool_params)
        : unsupportedReason
          ? unsupportedReason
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
    const effectiveTimeoutMs = Math.max(
      1_000,
      scope.promptTimeoutMs ?? timeoutMs,
    );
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
      expiresAt: new Date(Date.now() + effectiveTimeoutMs).toISOString(),
      mcpElicitation: mcp || undefined,
      unsupportedReason,
      questions: form?.questions ?? [],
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
    }, effectiveTimeoutMs);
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
      } else if (unsupportedReason) {
        throw Error(unsupportedReason);
      } else if (form?.questions.length) {
        if (answer.action !== 'answer') throw Error('请填写表单');
        reply('accept', form.content(answer.answers));
        finish('answered', 'answer');
      } else {
        if (answer.action !== 'allow')
          throw new Error('Expected an approval decision.');
        reply('accept', form ? {} : undefined);
        if (approval && scope.mountedHost && server === 'harnessless')
          scope.hostPermission?.confirmed(tool, args);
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
