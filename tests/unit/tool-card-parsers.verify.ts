import assert from 'node:assert/strict';
import test from 'node:test';
import {summarizeToolCallsText} from '../../src/renderer/src/components/v4/chat-tool-summary.ts';
import {
  parseGlobOutput,
  parseGrepOutput,
  parseJsonObjectFields,
  parseSkillTool,
  parseToolSearchResult,
  parseWebFetchOutcome,
  parseWebSearchResult,
} from '../../src/renderer/src/components/v4/tool-card-parsers.ts';

test('summarizeToolCallsText consolidates multi-category stopped/failed counts and deduplicates files', () => {
  const calls = [
    ...Array.from({length: 9}, (_, i) => ({
      category: 'read',
      key: `r${i}`,
      filePath: `/repo/src/f${i}.ts`,
      outcome: 'succeeded' as const,
    })),
    // Duplicate read of same file should deduplicate to 9 unique files
    {
      category: 'read',
      key: 'r-dup',
      filePath: '/repo/src/f0.ts',
      outcome: 'succeeded' as const,
    },
    ...Array.from({length: 12}, (_, i) => ({
      category: 'bash',
      key: `b${i}`,
      outcome: 'succeeded' as const,
    })),
    {category: 'bash', key: 'b-stop', outcome: 'stopped' as const},
    {category: 'bash', key: 'b-fail', outcome: 'failed' as const},
    ...Array.from({length: 10}, (_, i) => ({
      category: 'edit',
      key: `e${i}`,
      filePath: `/repo/src/e${i}.ts`,
      outcome: 'succeeded' as const,
    })),
  ];

  const en = summarizeToolCallsText(calls, 'en');
  assert.equal(
    en.text,
    'Read 9 files, ran 14 commands (1 stopped), edited 10 files, 1 failed',
  );
  assert.equal(en.hasError, true);

  const singleFile = summarizeToolCallsText(
    [
      {
        category: 'read',
        key: '1',
        filePath: 'src/app.ts',
        outcome: 'succeeded',
      },
      {
        category: 'edit',
        key: '2',
        filePath: 'src/app.ts',
        outcome: 'succeeded',
      },
    ],
    'en',
  );
  assert.equal(singleFile.text, 'Read, edited app.ts');
});

test('tool-card parsers cover Skill, ToolSearch, WebFetch, WebSearch, Grep, Glob, and JSON KV outputs', () => {
  const skill = parseSkillTool('Skill', {
    skill: 'code-review-audit',
    args: 'Inspect tool cards',
  });
  assert.deepEqual(
    {
      skillName: skill?.skillName,
      slashName: skill?.slashName,
      args: skill?.args,
    },
    {
      skillName: 'code-review-audit',
      slashName: '/code-review-audit',
      args: 'Inspect tool cards',
    },
  );

  const tools = parseToolSearchResult('ToolSearch', {
    query: 'select:mcp__ccd_session__start_session',
  });
  assert.equal(tools?.summaryNames, 'Start session');
  assert.equal(tools?.rows[0]?.name, 'Start session');

  const fetch = parseWebFetchOutcome(
    'WebFetch',
    {url: 'https://example.com/docs', prompt: 'Summarize API'},
    '# API Docs\nHello world',
  );
  assert.equal(fetch?.url, 'https://example.com/docs');
  assert.equal(fetch?.prompt, 'Summarize API');
  assert.equal(fetch?.isEmpty, false);

  const fetchRedirect = parseWebFetchOutcome(
    'WebFetch',
    {url: 'https://example.com/old', prompt: 'Read'},
    'Redirect URL (different host): https://docs.example.com/new\nBlocked redirect',
    undefined,
    true,
  );
  assert.equal(fetchRedirect?.redirectUrl, 'https://docs.example.com/new');

  const search = parseWebSearchResult(
    'WebSearch',
    {query: 'CVPR 2027 CFP', allowed_domains: ['cvpr.thecvf.com']},
    '- [CVPR 2027 Call for Papers](https://cvpr.thecvf.com/cfp)\nDates announced.',
  );
  assert.equal(search?.links.length, 1);
  assert.equal(search?.links[0]?.domain, 'cvpr.thecvf.com');
  assert.equal(search?.answer, 'Dates announced.');

  const grep = parseGrepOutput(
    'Grep',
    {pattern: 'ToolUseCell', path: 'src'},
    'src/a.tsx:12:function ToolUseCell() {\nsrc/a.tsx:48:  return <ToolUseCell />;\n',
  );
  assert.equal(grep?.groups.length, 1);
  assert.equal(grep?.groups[0]?.lines.length, 2);
  assert.equal(grep?.groups[0]?.lines[0]?.lineNo, 12);

  const glob = parseGlobOutput(
    'Glob',
    {pattern: '**/*.tsx'},
    'src/A.tsx\nsrc/B.tsx\n',
  );
  assert.deepEqual(glob?.files, ['src/A.tsx', 'src/B.tsx']);

  const kv = parseJsonObjectFields(
    '{\n  "threadId": "chief-f2dbea603340fc9301cb"\n}',
  );
  assert.equal(kv?.length, 1);
  assert.equal(kv?.[0]?.label, 'thread Id');
  assert.equal(kv?.[0]?.value, 'chief-f2dbea603340fc9301cb');
  assert.equal(kv?.[0]?.isCode, true);
});
