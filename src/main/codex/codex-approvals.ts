import {randomUUID} from 'node:crypto';
import type {CliPermissionMode} from '../../shared/cli-permission-mode.ts';
import {parseMcpForm} from '../../shared/mcp-form.ts';
import {
  providerRecord,
  type NativeProviderPrompt,
} from '../../shared/native-provider-prompt.ts';
import {
  forgetNativeProviderPrompt,
  registerNativeProviderPrompt,
} from '../providers/native-provider-prompts.ts';
import type {ProjectHostPermission} from '../session/project-operation-permission.ts';

export const MCP_ELICITATION = 'mcpServer/elicitation/request';

export function isCodexApproval(method: string): boolean {
  return (
    method === MCP_ELICITATION ||
    method === 'item/commandExecution/requestApproval' ||
    method === 'item/fileChange/requestApproval'
  );
}

export interface CodexApprovalScope {
  readonly threadId: string;
  readonly turnId: string;
  readonly cwd: string;
  readonly mountedHost: boolean;
  readonly permissionMode?: CliPermissionMode;
  readonly hostPermission?: ProjectHostPermission;
}

/**
 * Handles Codex app-server interactive approval and MCP form elicitation
 * requests with single-reply guarantees, explicit withdrawal, and host-tool
 * pass-through under `full-access` mode.
 */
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
    scope: CodexApprovalScope,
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
        ) {
          throw new Error('Unsupported MCP elicitation mode');
        }
        form = parseMcpForm(schema);
      } catch (error) {
        unsupportedReason =
          error instanceof Error ? error.message : String(error);
      }
    }

    const isMcpToolApproval =
      params.mode === 'form' &&
      form?.questions.length === 0 &&
      meta.codex_approval_kind === 'mcp_tool_call' &&
      typeof meta.tool_name === 'string';
    const args = providerRecord(meta.tool_params);
    const tool = isMcpToolApproval
      ? String(meta.tool_name)
      : mcp
        ? 'MCP'
        : method.includes('commandExecution')
          ? 'Bash'
          : 'Edit';

    const fullAccess = scope.permissionMode === 'full-access';
    if (
      isMcpToolApproval &&
      scope.mountedHost &&
      server === 'harnessless' &&
      (fullAccess ||
        // Delegate draft preflight to the mounted host, which still consumes permission after validation.
        (scope.hostPermission &&
          tool === 'spec_workflow_run' &&
          (args.recordUserInput === true ||
            ((args.action === 'revise' ||
              args.action === 'review' ||
              args.action === 'ground') &&
              'acceptancePlan' in args))) ||
        // Let the host return its non-retryable scope error without a user prompt.
        scope.hostPermission?.blockedReview?.(tool, args) ||
        (scope.hostPermission?.autonomous(tool, args) ??
          tool === 'plan_update'))
    ) {
      respond(result('accept', {}));
      return;
    }

    if (!mcp && fullAccess) {
      respond(result('accept'));
      return;
    }

    if (!this.publish) {
      respond(result('cancel'));
      return;
    }

    const context = scope.hostPermission?.approvalContext?.();
    const reason = String(params.message ?? params.reason ?? '');
    const detail = [
      reason,
      scope.cwd,
      scope.threadId,
      isMcpToolApproval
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

    const prompt: NativeProviderPrompt = {
      id: randomUUID(),
      provider: 'codex',
      sessionId: scope.threadId,
      toolName: tool,
      title: mcp
        ? `${server} · ${tool}`
        : tool === 'Bash'
          ? '允许 Codex 执行命令'
          : '允许 Codex 修改工作区文件',
      detail,
      status: 'pending',

      mcpElicitation: mcp || undefined,
      unsupportedReason,
      questions: form?.questions ?? [],
    };

    const finish = (
      status: NativeProviderPrompt['status'],
      decision?: NativeProviderPrompt['decision'],
    ) => {
      this.pending.delete(id);
      forgetNativeProviderPrompt(prompt.id);
      if (!this.pending.size) this.waiting(false);
      this.publish?.({...prompt, status, decision});
    };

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
        throw new Error(unsupportedReason);
      } else if (form?.questions.length) {
        if (answer.action !== 'answer') throw new Error('请填写表单');
        reply('accept', form.content(answer.answers));
        finish('answered', 'answer');
      } else {
        if (answer.action !== 'allow') {
          throw new Error('Expected an approval decision.');
        }
        if (context !== scope.hostPermission?.approvalContext?.()) {
          reply('cancel');
          finish('cancelled');
          throw Error('Project authorization changed while waiting.');
        }
        reply('accept', form ? {} : undefined);
        if (
          isMcpToolApproval &&
          scope.mountedHost &&
          server === 'harnessless'
        ) {
          scope.hostPermission?.confirmed(tool, args);
        }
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
