import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  CodexAppServerSession,
  CodexDecisionSession,
  invokeCodexAppServer,
} from '../../src/main/codex/codex-app-server-session.ts';

test('a retrying Codex writer remains leased until native interruption is confirmed', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'codex-retry-'));
  const file = join(cwd, 'rpc.mjs');
  writeFileSync(
    file,
    `
    import {createInterface} from 'node:readline';
    const send=frame=>console.log(JSON.stringify(frame));
    const threadId='chief'; let turnId=0;
    for await (const line of createInterface({input:process.stdin})) {
      const {id,method}=JSON.parse(line);
      if(method==='initialize'||method==='config/read') send({id,result:{config:{}}});
      if(method==='thread/start') send({id,result:{model:'chosen',thread:{id:threadId}}});
      if(method==='turn/start'){
        turnId=String(Number(turnId)+1);
        send({id,result:{turn:{id:turnId}}});
        for(const target of ['foreign','chief'])
          send({method:'error',params:{threadId:target,turnId,willRetry:true,error:{codexErrorInfo:'serverOverloaded'}}});
      }
      if(method==='turn/interrupt'){
        send({id,result:{}});
        send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'interrupted'}}});
      }
    }`,
  );
  const session = new CodexAppServerSession({
    key: 'chief',
    cliId: 'codex',
    cwd,
    model: 'chosen',
    commandOverride: {executable: process.execPath, prefix: [file]},
  });
  try {
    const retries: string[] = [];
    const result = await session.runTurn({
      prompt: 'continue',
      model: 'chosen',
      idleTimeoutMs: 500,
      signal: AbortSignal.timeout(8000),
      onProviderRetry: reason => retries.push(reason),
    });
    assert.deepEqual(retries, ['server_overloaded']);
    assert.equal(result.providerInterruption, 'server_overloaded');
    assert.equal(result.providerSessionId, 'chief');
    assert.equal(result.timedOut, true);
    assert.equal(result.timeoutKind, 'idle_timeout');
    const ceiling = await session.runTurn({
      prompt: 'check',
      model: 'chosen',
      hostPermission: {
        autonomous: () => false,
        confirmed: () => {},
        observeWait: observe => observe(false, true),
      },
      idleTimeoutMs: 100,
      hardCeilingMs: 300,
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(ceiling.timedOut, true);
    assert.equal(ceiling.timeoutKind, 'hard_timeout');
    assert.match(ceiling.stderr, /hard ceiling exceeded/);
    assert.equal(ceiling.providerInterruption, undefined);
    assert.equal(result.aborted, undefined);
    assert.equal(session.isAlive, true);
    assert.equal(session.isRunning, false);
  } finally {
    await session.close();
    rmSync(cwd, {recursive: true, force: true, maxRetries: 4});
  }
});

test('Codex recovers a locked long thread without downloading its history or replaying a turn', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'codex-resume-'));
  const file = join(cwd, 'rpc.mjs');
  writeFileSync(
    file,
    `
    import {createInterface} from 'node:readline';
    const send=frame=>console.log(JSON.stringify(frame));
    const requests=[];
    for await (const line of createInterface({input:process.stdin})) {
      const {id,method,params}=JSON.parse(line);
      if (method==='initialize'||method==='config/read') send({id,result:{config:{}}});
      if (method.startsWith('thread/')||method==='turn/start')
        requests.push([method,params.threadId,params.model,params.cwd,params.sandbox]);
      if (method==='thread/resume') send({id,error:{message:'thread old already has an active writer'}});
      if (method==='thread/fork' || method==='thread/start') {
        const turns=params.excludeTurns ? [] : [{items:[{type:'agentMessage',text:'x'.repeat(17*1024*1024)}]}];
        send({id,result:{model:params.model,thread:{id:'fork',turns}}});
      }
      if (method==='turn/start'){
        send({id,result:{turn:{id:'one'}}});
        send({method:'item/completed',params:{threadId:'fork',turnId:'one',item:{type:'agentMessage',text:JSON.stringify(requests)}}});
        send({method:'turn/completed',params:{threadId:'fork',turn:{id:'one',status:'completed'}}});
      }
    }`,
  );
  const session = new CodexAppServerSession({
    key: 'recovery',
    cliId: 'codex',
    cwd,
    model: 'gpt-6-luna',
    readOnly: true,
    resumeSessionId: 'old',
    commandOverride: {executable: process.execPath, prefix: [file]},
  });
  try {
    let bound = '';
    const result = await session.runTurn({
      prompt: 'Continue',
      model: 'gpt-6-luna',
      idleTimeoutMs: 5000,
      signal: AbortSignal.timeout(9000),
      onThreadStarted: id => {
        bound = id;
      },
    });
    assert.equal(result.providerSessionId, 'fork');
    assert.equal(bound, 'fork');
    assert.deepEqual(JSON.parse(result.text), [
      ['thread/resume', 'old', 'gpt-6-luna', cwd, 'read-only'],
      ['thread/fork', 'old', 'gpt-6-luna', cwd, 'read-only'],
      ['turn/start', 'fork', 'gpt-6-luna', null, null],
    ]);
  } finally {
    await session.close();
    rmSync(cwd, {recursive: true, force: true, maxRetries: 4});
  }
});

test('a read-only Codex review recovers a busy writer on a fresh thread in the same repository', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'spec-review-writer-'));
  const rpc = join(cwd, 'server.mjs');
  const trace = join(cwd, 'opens.jsonl');
  writeFileSync(join(cwd, 'contract.txt'), 'deadline=30');
  writeFileSync(
    rpc,
    `
    import {appendFileSync, existsSync} from 'node:fs';
    import {createInterface} from 'node:readline';
    const send = frame => console.log(JSON.stringify(frame));
    let sandbox;
    const inspect=(id,path)=>send({id,method:'item/tool/call',params:{threadId:'fresh',turnId:'review',callId:id,tool:'review_read_file',arguments:{path}}});
    for await (const line of createInterface({input:process.stdin})) {
      const {id,method,params,result} = JSON.parse(line);
      if (method === 'initialize') send({id,result:{}});
      if (method === 'config/read') send({id,result:{config:{mcp_servers:{external:{}}}}});
      if (method === 'thread/start' || method === 'thread/resume') {
        const busy = !existsSync('opens.jsonl') || existsSync('keep-busy');
        appendFileSync('opens.jsonl', JSON.stringify({pid:process.pid, method, params}) + '\\n');
        if (busy) send({id,error:{message:'thread abc already has an active writer'}});
        else send({id,result:{model:params.model,thread:{id:'fresh'}}});
      }
      if (method === 'turn/start') {
        send({id,result:{turn:{id:'review'}}});
        sandbox=params.sandboxPolicy;
        inspect('within','contract.txt');
      }
      if (id === 'within' && result.success && result.contentItems[0].text.includes('1: deadline=30')) inspect('outside','../contract.txt');
      if (id === 'outside' && result.success === false) {
        send({method:'item/completed',params:{threadId:'fresh',turnId:'review',item:{type:'agentMessage',text:JSON.stringify(sandbox)}}});
        send({method:'turn/completed',params:{threadId:'fresh',turn:{id:'review',status:'completed'}}});
      }
    }`,
  );
  const review = () =>
    invokeCodexAppServer(
      process.execPath,
      [rpc],
      {
        cwd,
        cliId: 'codex',
        userPrompt: 'Inspect the specification',
        enableTools: true,
        readOnly: true,
        scopedWorktree: true,
        persistSession: false,
        permissionMode: 'full-access',
        signal: AbortSignal.timeout(8000),
      },
      'gpt-6.1-sol',
    );
  try {
    const result = await review();
    assert.equal(result.ok, true, result.stderr);
    assert.deepEqual(JSON.parse(result.text), {type: 'readOnly'});
    assert.deepEqual(
      result.toolTraces?.map(t => [t.toolName, t.ok]),
      [
        ['review_read_file', true],
        ['review_read_file', false],
      ],
    );
    const opened = readFileSync(trace, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    assert.equal(opened.length, 2);
    assert.notEqual(opened[0].pid, opened[1].pid);
    for (const {method, params} of opened) {
      assert.equal(method, 'thread/start');
      assert.equal(params.ephemeral, true);
      assert.equal(params.cwd, cwd);
      assert.equal(params.model, 'gpt-6.1-sol');
      assert.equal(params.sandbox, 'read-only');
      assert.equal(params.approvalPolicy, 'never');
      assert.equal(params.config['mcp_servers.external.enabled'], false);
    }
    writeFileSync(join(cwd, 'keep-busy'), '');
    await assert.rejects(review(), /already has an active writer/);
    assert.equal(readFileSync(trace, 'utf8').trim().split('\n').length, 4);
  } finally {
    rmSync(cwd, {recursive: true, force: true, maxRetries: 4});
  }
});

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
    await session.close();
    rmSync(root, {recursive: true, force: true});
  }
});
