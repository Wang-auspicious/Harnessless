import process from 'node:process';
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {ForgeRuntime} from '../src/main/daemon/runtime.ts';
import {BENCHMARK_MODEL_LOCK_VALUE} from '../src/main/providers/benchmark-model-lock.ts';
import {prepareDelivery} from './delivery-meetings.mjs';
const names = process.argv.slice(2);
if (
  !names.length ||
  names.some(n => !['graphlens', 'shortmark', 'vaultstream'].includes(n))
)
  throw Error('须指定真实候选工程');
process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK = BENCHMARK_MODEL_LOCK_VALUE;
process.env.HARNESSLESS_BENCHMARK_MODEL_SECONDS = '900';
for (const name of names) {
  const original = resolve('.isolated/有效产品盲建', name + '-A2-02');
  const out = resolve('evidence/整项目交付记录', name);
  const history = JSON.parse(await readFile(join(out, 'history.json'), 'utf8'));
  const p = history.projects[0],
    candidate = p.evidence.候选;
  const localPath = resolve('.isolated/交付候选工程', name);
  if (
    execFileSync('git', ['-C', localPath, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).trim() !== candidate
  )
    throw Error('候选 SHA 不符');
  const work = await mkdtemp(resolve('.isolated', '冻结后复核-' + name + '-'));
  const dataDir = join(work, 'data');
  await mkdir(dataDir);
  execFileSync('python', [
    '-c',
    'import sqlite3,sys;from pathlib import Path;src=sqlite3.connect(Path(sys.argv[1]).resolve().as_uri()+"?mode=ro",uri=True);dst=sqlite3.connect(sys.argv[2]);src.backup(dst);src.close();dst.close()',
    join(original, 'data', 'harnessless.sqlite'),
    join(dataDir, 'harnessless.sqlite'),
  ]);
  const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    await runtime.start();
    const session = runtime.store.v4.getSession(p.id);
    runtime.master.registerChiefBenchmarkSession(session.id);
    const evidence =
      JSON.stringify(p.evidence) +
      '\n' +
      p.log +
      '\n' +
      p.extraProof.map(x => x.title + '\n' + x.text.slice(0, 6000)).join('\n') +
      '\n\n候选文件清单\n' +
      execFileSync(
        'git',
        ['-C', localPath, '-c', 'core.quotepath=false', 'ls-files'],
        {encoding: 'utf8'},
      );
    const originalGoal = history.messages.find(m => m.kind === 'human').text;
    const request = join(work, '复核委托.md');
    await writeFile(
      request,
      '请审阅现有冻结的 ' +
        name +
        ' A2 候选。原始需求：\n' +
        originalGoal +
        '\n\n当前可核查证据\n' +
        evidence +
        '\n请逐项指出已有实现、缺口、阻断发布的具体反例，并为下一次真实修复写出可以推翻结论的验收条件。请准确标明今天只在审查候选。',
    );
    const files = {
      vaultstream: ['format.go', 'x25519.go', 'docs/FORMAT.md'],
      shortmark: ['docs/ai_spec.md', 'docs/recon.md'],
      graphlens: [
        'package.json',
        'src/core/graph.ts',
        'src/ui/NodeDetail.tsx',
        'tsconfig.json',
      ],
    }[name];
    const def = {
      name,
      sha: candidate,
      scope: files,
      referenceFiles: files,
      command: p.evidence.独立验收.命令,
      request,
      frozenReview: true,
    };
    const result = await prepareDelivery(
      runtime,
      [{def, session, localPath}],
      '复核冻结候选',
    );
    const item = result.meetings[0];
    const suite = runtime.store.suite;
    const meeting = runtime.master.suiteEngine.getMeetingDetail(item.开工会);
    const notes = suite.listNotes().filter(n => n.id === item.规格);
    const boards = suite
      .listWhiteboards()
      .filter(b => [item.架构图, item.白板].includes(b.id));
    if (!meeting || notes.length !== 1 || boards.length !== 2)
      throw Error('复工材料缺失');
    const delta = {
      会议: {
        id: meeting.meeting.id,
        title: meeting.meeting.title,
        at: meeting.meeting.createdAt,
        turns: meeting.turns.map(t => ({
          id: t.id,
          kind: t.kind,
          at: t.createdAt,
          model: t.modelLabel,
          speaker: t.speakerName,
          text: t.content,
          live: t.liveCliUsed,
        })),
      },
      文档: notes.map(n => ({
        id: n.id,
        title: n.title,
        kind: n.kind,
        author: n.authorName,
        at: n.createdAt,
        text: n.contentMarkdown,
      })),
      白板: boards.map(b => ({
        id: b.id,
        title: b.title,
        summary: b.summary,
        at: b.createdAt,
        updatedAt: b.updatedAt,
        template: b.template,
        elements: b.elements,
        entities: b.embeddedEntities,
        scene: b.excalidrawJson,
      })),
      规格委托: item.文档请求,
      规格答复: item.文档回复,
      绘图委托: item.绘图委托,
      绘图答复: item.绘图原文,
      模型: item.模型,
      候选: candidate,
    };
    await writeFile(
      join(out, '冻结后复核.json'),
      JSON.stringify(delta, null, 2),
      {flag: 'wx'},
    );
  } finally {
    await runtime.stop();
  }
}
