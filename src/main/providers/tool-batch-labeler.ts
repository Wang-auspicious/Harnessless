import {
  normalizeToolBatchLabel,
  toolBatchLabelPrompt,
  type ToolActivityEntry,
  type ToolBatchCall,
} from '../../shared/tool-batch-label.ts';
import {BENCHMARK_PI_MODEL} from './benchmark-model-lock.ts';
import {invokeLocalCli, type CliToolTraceItem} from './local-cli-discovery.ts';

export interface ToolBatchLabelJob {
  readonly firstId: string;
  readonly calls: readonly ToolBatchCall[];
}

const LABEL_TIMEOUT_MS = 60_000;

export function toolBatchCall(
  entry: ToolActivityEntry,
  traces: readonly CliToolTraceItem[] = [],
): ToolBatchCall {
  const trace = traces.find(item => item.callId === entry.id);
  const input = trace?.shell?.command
    ? trace.shell.command
    : trace?.toolInput
      ? JSON.stringify(trace.toolInput)
      : entry.target;
  return {
    name: trace?.toolName ?? entry.tool,
    summary: trace?.summary ?? entry.detail ?? entry.target ?? '',
    ok: trace ? trace.ok : entry.status !== 'failed',
    input,
  };
}

export async function labelToolBatches(input: {
  readonly jobs: readonly ToolBatchLabelJob[];
  readonly intent: string;
  readonly isEn: boolean;
  readonly model?: string;
}): Promise<Map<string, string>> {
  const requested = input.model?.trim();
  const candidate =
    requested === 'opencode-go/glm-5.3-flash' ? requested : BENCHMARK_PI_MODEL;
  const settled = await Promise.allSettled(
    input.jobs.map(async job => {
      const {systemPrompt, userPrompt} = toolBatchLabelPrompt({
        calls: job.calls,
        intent: input.intent,
        isEn: input.isEn,
      });
      const result = await invokeLocalCli({
        cliId: 'pi',
        model: candidate,
        ...(candidate === BENCHMARK_PI_MODEL
          ? {requirePinnedPi: true as const}
          : {}),
        enableTools: false,
        systemPrompt,
        userPrompt,
        timeoutMs: LABEL_TIMEOUT_MS,
      });
      const label = result.ok
        ? normalizeToolBatchLabel(result.text)
        : undefined;
      if (label) return [job.firstId, label] as const;
      throw new Error(
        `tool batch label unavailable (model=${candidate} ok=${result.ok} exit=${result.exitCode} timedOut=${result.timedOut})`,
      );
    }),
  );
  const labels = new Map<string, string>();
  for (const [index, outcome] of settled.entries()) {
    if (outcome.status === 'fulfilled') labels.set(...outcome.value);
    else
      console.warn(
        `[tool-batch-label] ${input.jobs[index]!.firstId}: ${String(outcome.reason)}`,
      );
  }
  return labels;
}
