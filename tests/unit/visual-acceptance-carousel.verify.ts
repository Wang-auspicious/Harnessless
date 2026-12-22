import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {
  buildAcceptanceDigest,
  discoverVisualArtifacts,
  resolveWorkspaceVisualArtifactPath,
} from '../../src/main/verification/change-digest-builder.ts';
import {
  filterHighSignalArchivedRuns,
  isLowSignalArchivedRun,
  type ArchivedProjectRun,
} from '../../src/shared/acceptance-digest.ts';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function writeFakeImage(filePath: string): void {
  mkdirSync(join(filePath, '..'), {recursive: true});
  writeFileSync(filePath, TINY_PNG);
}

test('discoverVisualArtifacts pairs directory and naming before/after without duplicates and infers viewport/theme', () => {
  const ws = mkdtempSync(join(tmpdir(), 'harnessless-visual-pair-'));
  try {
    // 1. Directory-based pairing: artifacts/before/<name> + artifacts/after/<name>
    writeFakeImage(join(ws, 'artifacts', 'before', 'workspace-light.png'));
    writeFakeImage(join(ws, 'artifacts', 'after', 'workspace-light.png'));

    // 2. Nested directory pairing under docs/changes/<id>/visual
    writeFakeImage(
      join(
        ws,
        'docs',
        'changes',
        'chg-ui',
        'visual',
        'before',
        'sub',
        'drawer-390-dark.webp',
      ),
    );
    writeFakeImage(
      join(
        ws,
        'docs',
        'changes',
        'chg-ui',
        'visual',
        'after',
        'sub',
        'drawer-390-dark.webp',
      ),
    );

    // 3. Naming-based suffix pairing in evidence/
    writeFakeImage(join(ws, 'evidence', 'settings-before.png'));
    writeFakeImage(join(ws, 'evidence', 'settings-after.png'));

    // 4. Naming-based prefix pairing in artifacts/visual/
    writeFakeImage(
      join(ws, 'artifacts', 'visual', 'before-checkout-mobile.png'),
    );
    writeFakeImage(
      join(ws, 'artifacts', 'visual', 'after-checkout-mobile.png'),
    );

    // 5. Underscore before paired with neutral original stem in prototype/
    writeFakeImage(
      join(ws, 'docs', 'changes', 'chg-ui', 'prototype', 'modal_before.jpg'),
    );
    writeFakeImage(
      join(ws, 'docs', 'changes', 'chg-ui', 'prototype', 'modal.jpg'),
    );

    // 6. Standalone single visual
    writeFakeImage(join(ws, 'artifacts', 'visual', 'overview-dark.png'));

    const list = discoverVisualArtifacts(ws, 'chg-ui');
    assert.equal(list.length, 6, 'before images must merge into after entries');

    const byRel = new Map(list.map(item => [item.relPath, item]));

    // Ensure no before file is listed separately as a top-level relPath
    for (const item of list) {
      assert.ok(
        !/\/before\/|[-_]before\.|^before-/i.test(item.relPath),
        `unexpected standalone before relPath: ${item.relPath}`,
      );
    }

    const homePair = byRel.get('artifacts/after/workspace-light.png');
    assert.ok(homePair);
    assert.equal(
      homePair.beforeRelPath,
      'artifacts/before/workspace-light.png',
    );
    assert.equal(homePair.viewport, 'desktop');
    assert.equal(homePair.theme, 'light');

    const nestedPair = byRel.get(
      'docs/changes/chg-ui/visual/after/sub/drawer-390-dark.webp',
    );
    assert.ok(nestedPair);
    assert.equal(
      nestedPair.beforeRelPath,
      'docs/changes/chg-ui/visual/before/sub/drawer-390-dark.webp',
    );
    assert.equal(nestedPair.viewport, 'mobile');
    assert.equal(nestedPair.theme, 'dark');

    const settingsPair = byRel.get('evidence/settings-after.png');
    assert.ok(settingsPair);
    assert.equal(settingsPair.beforeRelPath, 'evidence/settings-before.png');
    assert.equal(settingsPair.viewport, 'desktop');

    const prefixPair = byRel.get('artifacts/visual/after-checkout-mobile.png');
    assert.ok(prefixPair);
    assert.equal(
      prefixPair.beforeRelPath,
      'artifacts/visual/before-checkout-mobile.png',
    );
    assert.equal(prefixPair.viewport, 'mobile');

    const neutralPair = byRel.get('docs/changes/chg-ui/prototype/modal.jpg');
    assert.ok(neutralPair);
    assert.equal(
      neutralPair.beforeRelPath,
      'docs/changes/chg-ui/prototype/modal_before.jpg',
    );

    const standalone = byRel.get('artifacts/visual/overview-dark.png');
    assert.ok(standalone);
    assert.equal(standalone.beforeRelPath, undefined);
    assert.equal(standalone.theme, 'dark');
    assert.equal(standalone.viewport, 'desktop');

    // Paired visuals should be prioritized ahead of standalone visuals
    assert.ok(list[0]?.beforeRelPath);
    assert.equal(list.at(-1)?.relPath, 'artifacts/visual/overview-dark.png');
  } finally {
    rmSync(ws, {recursive: true, force: true});
  }
});

test('discoverVisualArtifacts raises cap to 24 and integrates cleanly with buildAcceptanceDigest', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'harnessless-visual-cap-'));
  try {
    mkdirSync(join(ws, 'docs', 'changes', 'chg-cap'), {recursive: true});
    for (let i = 1; i <= 28; i += 1) {
      const idx = String(i).padStart(2, '0');
      writeFakeImage(join(ws, 'artifacts', 'visual', `screen-${idx}.png`));
    }
    const digest = await buildAcceptanceDigest(ws, 'chg-cap');
    assert.equal(digest.visualArtifacts.length, 24);
    assert.equal(digest.visualArtifacts[0]?.id, 'img-1');
    assert.equal(digest.visualArtifacts[23]?.id, 'img-24');
  } finally {
    rmSync(ws, {recursive: true, force: true});
  }
});

test('resolveWorkspaceVisualArtifactPath resolves valid images and blocks traversal or invalid extensions', () => {
  const parent = mkdtempSync(join(tmpdir(), 'harnessless-visual-sec-'));
  const ws = join(parent, 'workspace');
  try {
    writeFakeImage(join(ws, 'artifacts', 'after', 'hero.png'));
    writeFakeImage(join(ws, 'evidence', 'card.webp'));
    writeFakeImage(join(parent, 'outside.png'));
    writeFileSync(join(ws, 'artifacts', 'secret.txt'), 'secret', 'utf8');

    const okPng = resolveWorkspaceVisualArtifactPath(
      ws,
      'artifacts/after/hero.png',
    );
    assert.ok(okPng);
    assert.equal(okPng.mimeType, 'image/png');

    const okWebp = resolveWorkspaceVisualArtifactPath(ws, 'evidence/card.webp');
    assert.ok(okWebp);
    assert.equal(okWebp.mimeType, 'image/webp');

    // Traversal and unsafe paths must be rejected
    assert.equal(
      resolveWorkspaceVisualArtifactPath(ws, '../outside.png'),
      null,
    );
    assert.equal(
      resolveWorkspaceVisualArtifactPath(ws, 'artifacts/../../outside.png'),
      null,
    );
    assert.equal(
      resolveWorkspaceVisualArtifactPath(ws, 'artifacts/secret.txt'),
      null,
    );
    assert.equal(
      resolveWorkspaceVisualArtifactPath(ws, 'C:/outside.png'),
      null,
    );
    assert.equal(
      resolveWorkspaceVisualArtifactPath(ws, 'artifacts/after/hero.png\0.png'),
      null,
    );
    assert.equal(resolveWorkspaceVisualArtifactPath(ws, 'artifacts'), null);
  } finally {
    rmSync(parent, {recursive: true, force: true});
  }
});

test('filterHighSignalArchivedRuns removes internal probe/isolated/empty/retry noise while keeping milestones', () => {
  const runs: ArchivedProjectRun[] = [
    {
      title: '第 1 轮 · 已返回 · 隔离运行记录',
      startedAt: '2026-12-22T09:00:00Z',
      source: '隔离运行记录',
      text: '12月22日 09:00:00\u3000管家\n试跑输出',
    },
    {
      title: '探活检查',
      startedAt: '2026-12-22T09:05:00Z',
      source: 'liveness',
      text: 'ok',
    },
    {
      title: '空文本记录',
      startedAt: '2026-12-22T09:10:00Z',
      source: 'master',
      text: '   \n  ',
    },
    {
      title: '第 2 轮 · 失败 · 重试',
      startedAt: '2026-12-22T09:12:00Z',
      source: 'worker',
      text: '工具和授权记录\n09:12:01\u3000bash\u3000失败\u3000exit 1',
    },
    {
      title: '第 3 轮 · 已返回 · 完成视觉验收轮播重构',
      startedAt: '2026-12-22T09:30:00Z',
      source: 'qa-delivery',
      text: '12月22日 09:30:00\u3000管家\n已完成轮播改造与 Before/After 卷帘对比，全部检查通过。',
    },
    {
      title: 'Release v2.0 验收归档',
      startedAt: '2026-12-22T10:00:00Z',
      source: 'delivery',
      text: '构建、类型检查与端到端截图验证全部通过。',
    },
  ];

  assert.equal(isLowSignalArchivedRun(runs[0]!), true);
  assert.equal(isLowSignalArchivedRun(runs[1]!), true);
  assert.equal(isLowSignalArchivedRun(runs[2]!), true);
  assert.equal(isLowSignalArchivedRun(runs[3]!), true);
  assert.equal(isLowSignalArchivedRun(runs[4]!), false);
  assert.equal(isLowSignalArchivedRun(runs[5]!), false);

  const kept = filterHighSignalArchivedRuns(runs);
  assert.deepEqual(
    kept.map(r => r.title),
    ['第 3 轮 · 已返回 · 完成视觉验收轮播重构', 'Release v2.0 验收归档'],
  );
});
