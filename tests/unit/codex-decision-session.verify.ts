import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  CodexDecisionSession,
  invokeCodexAppServer,
} from '../../src/main/codex/codex-app-server-session.ts';

test('decision steps reuse one process and native thread; abort and model changes invalidate the lease', async () => {
  const root = mkdtempSync(join(tmpdir(), 'decision-session-'));
  const file = join(root, 'rpc.mjs');
  writeFileSync(
    file,
    `import {createInterface} from 'node:readline';
    const stream=createInterface({input:process.stdin});
    const send=message=>console.log(JSON.stringify(message));
    let turns=0;
    for await(const line of stream) {
      const {id,method,params}=JSON.parse(line);
      if(method==='initialize') send({id,result:{}});
      if(method==='config/read') send({id,result:{config:{}}});
      if(method==='thread/start') {
        if(params.model==='') send({id,error:{message:'Omit the native default model'}});
        else send({id,result:{model:params.model==='unavailable-model' ? 'server-default' : params.model ?? 'server-default',thread:{id:'thread-'+process.pid}}});
      }
      if(method==='turn/start') {
        const threadId=params.threadId, turnId=String(++turns), prompt=params.input[0].text;
        send({id,result:{turn:{id:turnId}}});
        if(prompt==='hold') continue;
        const text=JSON.stringify({pid:process.pid,turns,prompt,threadId});
        send({method:'item/completed',params:{threadId,turnId,item:{type:'agentMessage',text}}});
        send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
      }
    }`,
  );
  const session = new CodexDecisionSession();
  const ask = (
    full: string,
    delta: string,
    model = 'chosen',
    signal?: AbortSignal,
  ) =>
    invokeCodexAppServer(
      process.execPath,
      [file],
      {
        cliId: 'codex',
        userPrompt: full,
        decisionDelta: delta,
        systemPrompt: 'instructions',
        decisionSession: session,
        timeoutMs: 3000,
        signal,
      },
      model,
    );
  try {
    const first = JSON.parse((await ask('full one', 'unused')).text);
    const second = JSON.parse((await ask('full two', 'new receipt')).text);
    assert.equal(first.threadId, second.threadId);
    assert.equal(first.pid, second.pid);
    assert.equal(first.prompt, 'full one');
    assert.equal(second.prompt, 'new receipt');
    assert.equal(second.turns, 2);
    const aborted = await ask(
      'full',
      'hold',
      'chosen',
      AbortSignal.timeout(50),
    );
    assert.equal(aborted.ok, false);
    const fresh = JSON.parse((await ask('full recovery', 'stale delta')).text);
    assert.notEqual(fresh.pid, first.pid);
    assert.equal(fresh.prompt, 'full recovery');
    const changed = JSON.parse(
      (await ask('full change', 'stale delta', 'other')).text,
    );
    assert.notEqual(changed.pid, fresh.pid);
    assert.equal(changed.turns, 1);
    const nativeDefault = await ask('native default', '', '');
    assert.equal(nativeDefault.ok, true);
    assert.equal(nativeDefault.attestedModel, 'server-default');
    await assert.rejects(
      ask('must never start a turn', '', 'unavailable-model'),
      /Codex did not open unavailable-model; it reported server-default/,
    );
  } finally {
    session.close();
    rmSync(root, {recursive: true, force: true});
  }
});
