import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  normalizeThinkingLevelForModel,
  parseCodexModelList,
  parseCodexModels,
  parseContextTokenCount,
  parsePiModels,
} from '../../src/shared/agent-model-probe-spec.ts';
import {
  probeAgentModelsSync,
  resolveNormalizedModelLaunch,
} from '../../src/main/providers/agent-model-probe.ts';
import {invokeLocalCli} from '../../src/main/providers/local-cli-discovery.ts';
import {readNativeTranscriptIncremental} from '../../src/main/providers/native-transcript-decoder.ts';

test('parsePiModels parses 6-column pi --list-models table with contextWindow, maxOutput, thinking & images', () => {
  const unavailable = [
    'No models available. Use /login to log into a provider via OAuth or API key. See:',
    'Warning: No models available. Use /login to log into a provider via OAuth or API key.',
    '  C:\\Program Files\\Pi\\docs\\providers.md',
    'a b unknown unknown yes yes',
    'a b 1M 1K yes maybe',
    'a b 1M 1K no yes trailing',
  ].join('\r\n');
  assert.deepEqual(parsePiModels(unavailable), []);
  const sample = [
    unavailable,
    'provider     model                    context  max-out  thinking  images',
    'opencode-go  deepseek-v4.1-flash      1M       384K     yes       yes',
    'opencode-go  plain-no-think           262.1K   65.5K    no        no',
  ].join('\n');
  const models = parsePiModels(sample);
  assert.equal(models.length, 2);
  const first = models[0]!;
  const second = models[1]!;
  assert.equal(first.id, 'opencode-go/deepseek-v4.1-flash');
  assert.equal(first.contextWindowTokens, 1_000_000);
  assert.equal(first.maxOutputTokens, 384_000);
  assert.equal(first.thinkingLevels?.length, 5);
  assert.equal(first.supportsImages, true);

  assert.equal(second.id, 'opencode-go/plain-no-think');
  assert.equal(second.contextWindowTokens, 262_100);
  assert.equal(second.thinkingLevels, undefined);
  assert.equal(
    normalizeThinkingLevelForModel(second, 'high'),
    undefined,
    'Must omit thinking flag for non-thinking models',
  );
  assert.equal(normalizeThinkingLevelForModel(first, 'max'), 'xhigh');
});

test('parseCodexModels & parseContextTokenCount normalize Codex reasoning levels and token units', () => {
  assert.equal(parseContextTokenCount('1.1M'), 1_100_000);
  assert.equal(parseContextTokenCount('131.1K'), 131_100);
  const models = parseCodexModels(
    JSON.stringify({
      models: [
        {
          slug: 'gpt-6-luna',
          display_name: 'GPT-6 Luna',
          context_window: 1_000_000,
          default_reasoning_level: 'medium',
          supported_reasoning_levels: [
            {effort: 'low'},
            {effort: 'medium'},
            {effort: 'high'},
          ],
        },
      ],
    }),
  );
  assert.equal(models.length, 1);
  const codexModel = models[0]!;
  assert.equal(codexModel.contextWindowTokens, 1_000_000);
  assert.equal(normalizeThinkingLevelForModel(codexModel, 'xhigh'), 'medium');
  assert.equal(normalizeThinkingLevelForModel(codexModel, 'high'), 'high');
});

test('Codex model/list uses the launch id and declared effort levels, excluding hidden aliases', () => {
  const models = parseCodexModelList([
    {
      id: 'internal',
      model: 'engine',
      displayName: 'Engine',
      inputModalities: ['text', 'image'],
      isDefault: true,
      supportedReasoningEfforts: [
        {reasoningEffort: 'medium'},
        {reasoningEffort: 'max'},
      ],
      defaultReasoningEffort: 'medium',
    },
    {model: 'hidden', hidden: true},
    {model: 'engine'},
    {model: 'text', supportedReasoningEfforts: []},
  ]);
  assert.deepEqual(
    models.map(m => m.id),
    ['engine', 'text'],
  );
  assert.equal(models[0]?.supportsImages, true);
  assert.equal(normalizeThinkingLevelForModel(models[0], 'max'), 'max');
  assert.equal(normalizeThinkingLevelForModel(models[0], 'high'), 'medium');
  assert.equal(normalizeThinkingLevelForModel(models[1], 'high'), undefined);
});

test('live probeAgentModelsSync discovers Pi & Codex models and persists native Pi JSONL session', async () => {
  const piProbe = probeAgentModelsSync('pi', {forceRefresh: true});
  assert.equal(piProbe.ok, true, `Pi live probe failed: ${piProbe.error}`);
  assert.ok(
    piProbe.models.some(m => m.id === 'opencode-go/deepseek-v4.1-flash'),
  );

  const launch = resolveNormalizedModelLaunch(
    'pi',
    'opencode-go/deepseek-v4.1-flash',
    'low',
  );
  assert.equal(launch.contextWindowTokens, 1_000_000);
  assert.equal(launch.thinkingLevel, 'low');

  // Prove real native Pi --session persistence + Orca-style JSONL incremental decoding!
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hl-pi-jsonl-'));
  try {
    const sessionFile = path.join(tmpDir, 'worker-1.jsonl');
    const res = await invokeLocalCli({
      cliId: 'pi',
      model: 'opencode-go/deepseek-v4.1-flash',
      userPrompt: 'Reply with exactly the word PONG',
      enableTools: true,
      persistSession: true,
      sessionFile,
      thinkingLevel: 'low',
      timeoutMs: 45_000,
    });
    assert.equal(res.ok, true, `Pi invocation failed: ${res.stderr}`);
    assert.ok(
      fs.existsSync(sessionFile),
      'Native Pi .jsonl session file must exist on disk',
    );
    assert.ok(
      res.providerSessionId,
      'providerSessionId must be captured from Pi session header',
    );

    const decoded = readNativeTranscriptIncremental(sessionFile, 'pi', 0);
    assert.ok(
      decoded.messages.length >= 2,
      'Decoded JSONL must contain user + assistant messages',
    );
    assert.ok(decoded.nextByteOffset > 0);
    const secondRead = readNativeTranscriptIncremental(
      sessionFile,
      'pi',
      decoded.nextByteOffset,
    );
    assert.equal(
      secondRead.messages.length,
      0,
      'Incremental read at EOF must return 0 duplicates',
    );
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});
