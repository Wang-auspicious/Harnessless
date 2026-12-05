import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {build} from 'esbuild';
import {ProviderCommentary} from '../../src/main/providers/provider-commentary.ts';
import type {
  ChiefTurnLiveState,
  ChiefToolLiveEvent,
} from '../../src/shared/v4-types.ts';

test('only an active turn renders a timer, response and its own tool events', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'forge-chat-render-'));
  try {
    const outfile = join(directory, 'render.cjs');
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
        import {createElement} from 'react';
        import {renderToStaticMarkup} from 'react-dom/server';
        import {ChiefTurnActivity} from './src/renderer/src/components/v4/ClaudeStreamCards.tsx';
        export const render = (turn,events) => renderToStaticMarkup(createElement(ChiefTurnActivity,{turn,events,language:'en'}));
      `,
      },
      outfile,
      platform: 'node',
      format: 'cjs',
      bundle: true,
      jsx: 'automatic',
      loader: {'.css': 'empty'},
    });
    const {
      render,
    }: {
      render: (
        turn: ChiefTurnLiveState | null,
        events: ChiefToolLiveEvent[],
      ) => string;
    } = createRequire(import.meta.url)(outfile);
    const turn: ChiefTurnLiveState = {
      sessionId: 'repo',
      postId: 'request',
      channelId: 'requirements',
      phase: 'thinking',
      step: 1,
      maxSteps: 48,
      activeTool: null,
      toolSummary: null,
      activeWorkers: 0,
      completedTools: 0,
      elapsedMs: 1000,
      heartbeatAt: '',
      message: 'Responding',
      summary: 'Checking the specification',
      responseText: 'Loan record located.',
    };
    const tool: ChiefToolLiveEvent = {
      sessionId: turn.sessionId,
      postId: turn.postId,
      callId: 'repo-probe',
      tool: 'workspace_probe_repo',
      status: 'completed',
      summary: 'Inspected loan.py',
      timestamp: '',
    };
    const events = [
      tool,
      {...tool, callId: 'foreign', postId: 'old-request', tool: 'foreign_task'},
    ];
    const active = render(turn, events);
    assert.match(active, /chief-live-telemetry/);
    assert.match(active, /Loan record located/);
    assert.match(active, /Inspected repository|Inspected loan.py/);
    assert.doesNotMatch(active, /1\/48|foreign_task/);
    const ordered = render(
      {
        ...turn,
        activity: [
          {kind: 'tool', id: tool.callId, tool: tool.tool, status: 'completed'},
          {
            kind: 'summary',
            id: 'thought',
            text: 'Private summary for thinking view',
          },
          {kind: 'commentary', id: 'update', text: 'Now checking the worker.'},
          {
            kind: 'tool',
            id: 'steer',
            tool: 'thread_steer',
            status: 'failed',
            detail: 'Dispatch gate blocked',
          },
        ],
      },
      events,
    );
    assert.doesNotMatch(ordered, /Private summary for thinking view/);
    const groups = ordered.split('Now checking the worker.');
    assert.equal(groups.length, 2);
    assert.match(groups[0]!, /Inspected repository|Inspected loan.py/);
    assert.match(groups[1]!, /[Ff]ailed|[Cc]ould not/);
    assert.equal(
      render({...turn, phase: 'failed', error: 'model unavailable'}, events),
      '',
    );
    assert.equal(render({...turn, phase: 'done'}, events), '');
    assert.equal(render(null, events), '');
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});

test('public commentary stays in its provider turn and excludes the final answer', () => {
  const notes: string[] = [];
  const collector = new ProviderCommentary((_id, text) => notes.push(text));
  const message = (text: string, phase?: string) =>
    collector.observe({
      type: 'item.completed',
      item: {type: 'agent_message', text, phase},
    });
  const tool = () =>
    collector.observe({
      type: 'item.started',
      item: {type: 'command_execution'},
    });
  message('Working now', 'commentary');
  message('Legacy intermediate');
  tool();
  message('Final response', 'final_answer');
  tool();
  message('Unphased last response');
  collector.observe({type: 'turn.completed'});
  tool();
  collector.observe({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        {type: 'thinking', text: 'internal'},
        {type: 'text', text: 'Looking up the file'},
        {type: 'tool_use'},
      ],
    },
  });
  assert.deepEqual(notes, [
    'Working now',
    'Legacy intermediate',
    'Looking up the file',
  ]);
});
