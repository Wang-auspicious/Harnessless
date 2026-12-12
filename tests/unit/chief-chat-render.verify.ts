import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {build} from 'esbuild';
import {ProviderCommentary} from '../../src/main/providers/provider-commentary.ts';
import type {
  SessionJournalEntry,
  SessionTurnSnapshot,
} from '../../src/shared/session-journal-types.ts';

test('SessionTimeline renders active turn footer, strict seq order, and excludes foreign/superseded entries', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'forge-chat-render-'));
  try {
    const outfile = join(directory, 'render.cjs');
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
        import {createElement} from 'react';
        import {renderToStaticMarkup} from 'react-dom/server';
        import {ClaudeToolActivityStack} from './src/renderer/src/components/v4/ClaudeStreamCards.tsx';
        export const renderTools = items=>renderToStaticMarkup(createElement(ClaudeToolActivityStack,{items,language:'en',defaultExpanded:true}));
        import {SessionTimeline} from './src/renderer/src/components/session/SessionTimeline.tsx';
        import {projectSessionTimeline} from './src/renderer/src/components/session/session-timeline-projection.ts';
        export const render = (entries, activeTurn, latestTurn, supersededPairs = []) => {
          const scopedEntries = activeTurn
            ? entries.filter(e => e.sessionId === activeTurn.sessionId)
            : entries;
          const blocks = projectSessionTimeline({
            entries: scopedEntries,
            activeTurn,
            latestTurn,
            language: 'en',
            supersededByTurn: new Map(supersededPairs),
          });
          return renderToStaticMarkup(
            createElement(SessionTimeline, {
              blocks,
              activeTurn,
              language: 'en',
              busy: false,
            }),
          );
        };
      `,
      },
      outfile,
      platform: 'node',
      format: 'cjs',
      bundle: true,
      jsx: 'automatic',
      loader: {'.css': 'empty', '.svg': 'dataurl'},
      banner: {
        js: 'const __viteGlob = () => ({}); if (typeof globalThis.sessionStorage === "undefined") { globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }; }',
      },
      define: {'import.meta.glob': '__viteGlob'},
    });
    const {
      render,
      renderTools,
    }: {
      renderTools: (items: object[]) => string;
      render: (
        entries: readonly SessionJournalEntry[],
        activeTurn: SessionTurnSnapshot | null,
        latestTurn?: SessionTurnSnapshot | null,
        supersededPairs?: readonly (readonly [string, number])[],
      ) => string;
    } = createRequire(import.meta.url)(outfile);

    const legacy = {
      id: 'internal',
      name: 'protocol',
      state: 'failed',
      output: 'internal repair',
    };
    const task = {
      id: 'task',
      name: 'task_upsert',
      state: 'done',
      target: 'Release',
    };
    assert.equal(renderTools([legacy]), '');
    assert.ok(renderTools([task]));
    assert.equal(renderTools([legacy, task]), renderTools([task]));

    const makeEntry = (
      overrides: Partial<SessionJournalEntry> &
        Pick<SessionJournalEntry, 'entryId' | 'seq' | 'kind'>,
    ): SessionJournalEntry => ({
      sessionId: 'sess-repo',
      channelId: 'requirements',
      turnId: 'turn-1',
      attemptId: 2,
      itemKey: `item-${overrides.entryId}`,
      status: 'completed',
      supersededByAttemptId: null,
      payload: {},
      createdAt: '2026-12-06T10:00:00.000Z',
      updatedAt: '2026-12-06T10:00:01.000Z',
      ...overrides,
    });

    const activeTurn: SessionTurnSnapshot = {
      sessionId: 'sess-repo',
      channelId: 'requirements',
      turnId: 'turn-1',
      sourcePostId: 'post-1',
      attemptId: 2,
      state: 'running',
      modelLabel: 'codex · gpt-6-luna',
      provider: 'codex',
      startedAt: '2026-12-06T09:50:00.000Z',
      updatedAt: '2026-12-06T10:00:05.000Z',
      completedAt: null,
      elapsedMs: 5000,
      errorReason: null,
      errorKind: null,
      activeToolCount: 0,
      activeToolName: null,
      waitingRunId: null,
      waitingChildrenCount: 0,
      stepCount: 2,
      errorCount: 0,
    };

    const entries: SessionJournalEntry[] = [
      makeEntry({
        entryId: 'e-foreign',
        sessionId: 'sess-other',
        seq: 1,
        kind: 'assistant_text',
        payload: {text: 'Foreign session leakage'},
      }),
      makeEntry({
        entryId: 'e-old-err',
        seq: 2,
        attemptId: 1,
        kind: 'turn_error',
        supersededByAttemptId: 2,
        payload: {reason: 'Old attempt failure should stay hidden'},
      }),
      makeEntry({
        entryId: 'e-tool-1',
        seq: 3,
        kind: 'tool_call',
        payload: {
          callId: 'repo-probe',
          name: 'workspace_probe_repo',
          summary: 'Inspected loan.py',
        },
      }),
      makeEntry({
        entryId: 'e-commentary',
        seq: 4,
        kind: 'assistant_text',
        payload: {text: 'Now checking the worker.', intermediate: true},
      }),
      makeEntry({
        entryId: 'e-tool-2',
        seq: 5,
        kind: 'tool_call',
        status: 'failed',
        payload: {
          callId: 'steer-1',
          name: 'thread_steer',
          error: 'Dispatch gate blocked',
        },
      }),
      makeEntry({
        entryId: 'e-answer',
        seq: 6,
        kind: 'assistant_text',
        payload: {text: 'Loan record located.'},
      }),
    ];

    const html = render(entries, activeTurn, activeTurn, [['turn-1', 1]]);
    assert.match(html, /mp-chat-turn-status/);
    assert.match(html, /Loan record located\./);
    assert.doesNotMatch(html, /Foreign session leakage/);
    assert.doesNotMatch(html, /Old attempt failure should stay hidden/);

    const parts = html.split('Now checking the worker.');
    assert.equal(parts.length, 2);
    assert.match(parts[0]!, /Inspected loan\.py|Inspected repository/);
    assert.match(parts[1]!, /Loan record located\./);

    const doneHtml = render(
      entries.filter(e => e.sessionId === 'sess-repo'),
      {...activeTurn, state: 'completed'},
      {...activeTurn, state: 'completed'},
    );
    assert.doesNotMatch(doneHtml, /mp-chat-turn-status/);

    const idleHtml = render(
      entries.filter(e => e.sessionId === 'sess-repo'),
      null,
      {...activeTurn, state: 'failed'},
    );
    assert.doesNotMatch(idleHtml, /mp-chat-turn-status/);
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
