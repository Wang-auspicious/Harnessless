import type {CollabPostRecord} from '../../api/v4-types.ts';
import type {StreamToolCallItem} from './ClaudeStreamCards.tsx';
import {
  artifactToolAttachment,
  editFromTool,
  receiptForTool,
} from './turn-file-activity.ts';

export function postToolActivity(post: CollabPostRecord) {
  const traces = post.attachments.filter(
    att => att.kind === 'tool_trace' && att.traceMode !== 'plan',
  );
  const steps = traces.flatMap(att => att.traceSteps ?? []);
  const activity = traces.find(att => att.activity?.length)?.activity;
  const summary =
    traces.find(att => att.reasoningSummary)?.reasoningSummary ??
    (steps
      .filter(step => step.kind === 'thinking')
      .map(step => step.detail || step.label)
      .join('\n\n') ||
      undefined);
  const items: StreamToolCallItem[] = [];
  let pendingThoughts: string[] = [];
  for (const step of steps) {
    if (step.kind === 'thinking') {
      const thought = (step.detail || step.label || '').trim();
      if (thought) pendingThoughts.push(thought);
      continue;
    }
    const mergedThinking = [
      ...pendingThoughts,
      ...(step.precedingThinking ?? []),
    ];
    pendingThoughts = [];
    const publication =
      step.status === 'done'
        ? (post.attachments.find(a => a.publication?.toolCallId === step.id) ??
          artifactToolAttachment(step.publication, step.id))
        : undefined;
    const opened =
      step.status === 'done'
        ? artifactToolAttachment(step.artifactOpen, step.id)
        : undefined;
    items.push({
      id: post.id + ':' + step.id,
      callId: step.id,
      name: step.label,
      publication,
      artifact: receiptForTool(publication, opened),
      fileChange: editFromTool(step.label, {...step}),
      input: step.webFetch ?? step.toolInput,
      fileRead: step.fileRead,
      fileEvidence: step.fileEvidence,
      ...(mergedThinking.length > 0 ? {precedingThinking: mergedThinking} : {}),
      target:
        step.fileChange?.path ??
        step.fileRead?.path ??
        step.target ??
        step.sources?.[0]?.path ??
        step.sources?.[0]?.label,
      addedLines: step.fileChange?.added,
      removedLines: step.fileChange?.removed,
      output: step.fileChange?.patch ?? step.detail,
      ...step.shell,
      state:
        step.status === 'pending'
          ? 'pending'
          : step.status === 'running'
            ? 'busy'
            : step.status === 'failed'
              ? 'failed'
              : 'done',
    });
  }
  return {items, activity, summary};
}
