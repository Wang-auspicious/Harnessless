import process from 'node:process';
import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {ForgeRuntime} from '../src/main/daemon/runtime.ts';
import {BENCHMARK_MODEL_LOCK_VALUE} from '../src/main/providers/benchmark-model-lock.ts';
import {requestBenchmarkJson} from './benchmark-http.ts';
const [dataDir, archiveDir] = process.argv.slice(2);
if (!dataDir || !archiveDir) throw Error('需要指定原始运行数据目录与证据目录');
const report = JSON.parse(
  await readFile(join(archiveDir, '三仓工单.json'), 'utf8'),
);
if (!report.完成 || !report.项目.every(p => p.交付会))
  throw Error('须待真实交付会议结束');
process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK = BENCHMARK_MODEL_LOCK_VALUE;
const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
try {
  await runtime.start();
  const paragraphs = [];
  for (const p of report.项目) {
    const detail = runtime.master.suiteEngine.getMeetingDetail(p.交付会);
    if (!detail || detail.meeting.status !== 'ended')
      throw Error('缺少结束的会议');
    runtime.master.registerChiefBenchmarkSession(detail.meeting.sessionId);
    const proof =
      p.工程 === 'Slash'
        ? JSON.stringify(
            JSON.parse(
              await readFile(
                join(archiveDir, 'Slash-夹具连接探针.json'),
                'utf8',
              ),
            ).候选探针.map(x => ({
              路径: x.路径,
              退出码: x.退出码,
              实际关闭: x.已关闭,
              提前退出: x.确实提前退出,
            })),
          )
        : (
            await readFile(join(archiveDir, p.工程 + '-定向验收.log'), 'utf8')
          ).slice(-1600);
    paragraphs.push(
      p.工程 +
        ' ' +
        p.候选 +
        '\n全套独立克隆门禁 ' +
        JSON.stringify(p.独立验收) +
        '\n评审原话\n' +
        detail.turns
          .filter(t => t.liveCliUsed)
          .map(t => t.speakerName + '：' + t.content)
          .join('\n') +
        '\n追加实测\n' +
        proof,
    );
  }
  const content =
    '这是三场交付会议结束以后，我按你和评审的追问补做的复验。请只读回复：逐仓解释这些结果能证明什么、还有什么未证明。Slash 的 FailNow 试验故意触发失败，是否已关闭看外层真实查询。保留同厂商审校待签。\n\n' +
    paragraphs.join('\n\n');
  const key = createHash('sha256')
    .update(report.源帖 + content)
    .digest('hex');
  const inbox = runtime.master.openBotInbox('zh-CN');
  const received = await requestBenchmarkJson(
    runtime.httpServer.apiBaseUrl +
      '/api/v4/sessions/' +
      inbox.session.id +
      '/collab/posts',
    {
      token: runtime.httpServer.sessionToken,
      body: {requestId: key, content, language: 'zh-CN'},
      signal: globalThis.AbortSignal.timeout(600000),
    },
  );
  const replies = runtime.store.db
    .prepare(
      "SELECT id,created_at,content FROM v4_collab_posts WHERE session_id=? AND author_kind='agent' AND rowid>(SELECT rowid FROM v4_collab_posts WHERE id=?) ORDER BY rowid",
    )
    .all(inbox.session.id, received.post.id);
  if (!replies.length) throw Error('复核回帖还未产生回复');
  await writeFile(
    join(archiveDir, '监督复核回帖.json'),
    JSON.stringify(
      {源帖: report.源帖, 追问: received.post.id, 内容: content, 答复: replies},
      null,
      2,
    ),
  );
} finally {
  await runtime.stop();
}
