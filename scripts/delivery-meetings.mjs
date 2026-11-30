import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

const speakers = [
  {
    id: 'architect-lead',
    displayName: '架构师',
    role: '架构与实现边界',
    vendorBrand: 'pi',
    cliId: 'pi',
    modelLabel: 'DeepSeek 4.1 Flash',
  },
  {
    id: 'independent-critic',
    displayName: '验证工程师',
    role: '测试与交付复核',
    vendorBrand: 'pi',
    cliId: 'pi',
    modelLabel: 'DeepSeek 4.1 Flash',
  },
];
function supervisor(store, meetingId, content) {
  store.suite.appendMeetingTurn({
    meetingId,
    speakerId: 'supervising-codex',
    speakerName: 'Codex · 监督者',
    speakerRole: '受托派工与监督',
    vendorBrand: 'human',
    modelLabel: '本轮执行记录',
    kind: 'human',
    content,
  });
}
export async function prepareDelivery(runtime, regs, goal) {
  const meetings = [];
  for (const {def, session, localPath} of regs) {
    const request = (await readFile(def.request, 'utf8')).trim();
    const sources = [];
    for (const file of def.referenceFiles ?? def.scope) {
      try {
        sources.push(
          '文件 ' +
            file +
            '\n' +
            (await readFile(join(localPath, file), 'utf8')).slice(0, 5200),
        );
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    const topic =
      def.name +
      (def.frozenReview ? ' · 冻结后复核与复工' : ' · 开工前的实现与验证');
    const meeting = runtime.store.suite.createMeeting({
      sessionId: session.id,
      title: topic,
      kind: 'architecture_review',
      status: 'live',
      participants: speakers,
      agenda: [
        {
          id: 'scope',
          title: '确定实现边界、验收方式，以及可能误判通过的情形',
          done: false,
        },
      ],
    });
    const context = [
      request,
      '固定基线 ' + def.sha,
      '验收命令 ' + def.command,
      '允许修改 ' + def.scope.join('、'),
      ...sources,
    ].join('\n\n');
    const instruction =
      (def.frozenReview
        ? '这是今天对已冻结的失败候选进行的真实复核。区分原始运行、今天的观测和下一步计划。\n'
        : '') +
      '请用中文就这份真实工单开会。架构师指出代码中涉及的组件、当前行为和修改边界；验证工程师回应架构师，并说明什么情况下测试会假通过以及怎样用可观察结果排除。当前还没有交付，不要宣称已经测试通过。\n\n' +
      context;
    supervisor(runtime.store, meeting.id, instruction);
    const {newTurns} = await runtime.master.suiteEngine.runMeetingRound(
      meeting.id,
      {useLiveCli: true},
    );
    if (newTurns.length !== 2 || newTurns.some(x => !x.liveCliUsed))
      throw Error('开工会未获得两位真实发言人的回执');
    const dialogue = newTurns
      .map(t => t.speakerName + '：' + t.content)
      .join('\n\n');
    const prompt =
      '请根据仓库材料和这次会议写一份给接手工程师的中文工程文档。准确解释项目中这项改动所在的调用链、接口契约、应修改和应保留的文件、逐项验收与失败条件、仍未知的范围。给出具体函数、输入输出示例和复验命令，只使用材料中有依据的细节。明确区分计划与已经观察到的事实。只返回 Markdown 正文。\n\n' +
      context +
      '\n\n会议发言\n' +
      dialogue;
    const answer = await runtime.master.gateway.invokeAgentModel({
      agentId: 'agent-architect',
      userPrompt: prompt,
      enableTools: false,
    });
    if (!answer.text?.trim()) throw Error('项目规格未取得真实答复');
    const note = runtime.store.suite.createNote({
      sessionId: session.id,
      kind: 'ai_spec',
      docFormat: 'markdown',
      title:
        def.name +
        (def.frozenReview
          ? ' · 冻结后的复工规格与反例'
          : ' · 工程实现与验收规格'),
      contentMarkdown: answer.text.trim(),
      authorName: '架构师',
      vendorBrand: 'pi',
      tags: ['本次交付', '开工规格'],
    });
    const doc = runtime.master.collab.getCollabDoc(session.id);
    const overview =
      doc.blocks.find(b => b.sectionKey === 'overview') ?? doc.blocks[0];
    runtime.master.collab.updateDocBlock(session.id, overview.id, {
      markdown: answer.text.trim(),
      authorId: 'agent-architect',
      authorName: '架构师',
      authorKind: 'agent',
      authorColor: '#155bc0',
      modelLabel: answer.modelLabel,
    });
    const notes = [
      {id: 'request', title: '原始任务', text: request},
      {id: 'design', title: '架构师 · 实现边界', text: newTurns[0].content},
      {id: 'test', title: '验证工程师 · 复核条件', text: newTurns[1].content},
      {id: 'command', title: '独立验收', text: def.command},
    ];
    const elements = notes.map((n, i) => ({
      ...n,
      kind: 'sticky',
      x: (i % 2) * 410,
      y: Math.floor(i / 2) * 270,
      width: 365,
      height: 230,
      tone: ['neutral', 'blue', 'green', 'amber'][i],
    }));
    for (const [fromId, toId] of [
      ['request', 'design'],
      ['design', 'test'],
      ['test', 'command'],
    ])
      elements.push({
        id: fromId + '-' + toId,
        kind: 'connector',
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        text: '',
        fromId,
        toId,
      });
    const board = runtime.store.suite.createWhiteboard({
      sessionId: session.id,
      title:
        def.name +
        (def.frozenReview ? ' · 冻结证据与复工条件' : ' · 从请求到验收'),
      summary: '开工会现场发言及其工程来源',
      elements,
      embeddedEntities: [
        {
          id: 'source-note',
          entityId: note.id,
          entityType: 'adr',
          x: 840,
          y: 0,
          width: 250,
          title: note.title,
          subtitle: '本次会议产生的项目规格',
          status: '已成文',
        },
      ],
    });
    const drawingPrompt =
      '请为当前仓库这项工单画一张工程师能使用的架构图。只返回 JSON，格式 {"nodes":[{"title":"具体函数或组件","detail":"其职责或可观察行为，限45字"}],"edges":[{"from":0,"to":1,"label":"两者之间传递的内容"}]}。用4至6个节点，索引从0开始，涵盖本次真实实现、边界条件和验收断言。只依据下方仓库和会议资料。\n' +
      context +
      '\n' +
      dialogue;
    const drawing = await runtime.master.gateway.invokeAgentModel({
      agentId: 'agent-architect',
      userPrompt: drawingPrompt,
      enableTools: false,
    });
    let architectureId = null;
    try {
      const graph = JSON.parse(
        drawing.text
          .trim()
          .replace(/^\x60\x60\x60(?:json)?\s*/i, '')
          .replace(/\s*\x60\x60\x60$/, ''),
      );
      if (
        !Array.isArray(graph.nodes) ||
        graph.nodes.length < 4 ||
        graph.nodes.length > 6 ||
        !Array.isArray(graph.edges) ||
        !graph.edges.length
      )
        throw Error('节点和关系数量无效');
      const nodes = graph.nodes.map((n, i) => {
        if (typeof n.title !== 'string' || typeof n.detail !== 'string')
          throw Error('缺少节点说明');
        return {
          id: 'component-' + i,
          kind: 'sticky',
          title: n.title,
          text: n.detail,
          x: (i % 3) * 340,
          y: Math.floor(i / 3) * 225,
          width: 280,
          height: 145,
          tone: i === 0 ? 'blue' : 'neutral',
        };
      });
      const edges = graph.edges.map((edge, i) => {
        if (
          !Number.isInteger(edge.from) ||
          !Number.isInteger(edge.to) ||
          !nodes[edge.from] ||
          !nodes[edge.to] ||
          typeof edge.label !== 'string'
        )
          throw Error('连线无效');
        return {
          id: 'flow-' + i,
          kind: 'connector',
          title: edge.label,
          text: edge.label,
          fromId: nodes[edge.from].id,
          toId: nodes[edge.to].id,
          x: 0,
          y: 0,
          width: 0,
          height: 0,
        };
      });
      architectureId = runtime.store.suite.createWhiteboard({
        sessionId: session.id,
        title: def.name + ' · 组件、调用与验收边界',
        summary: '架构师根据本仓源码和开工会绘制',
        elements: [...nodes, ...edges],
      }).id;
    } catch (error) {
      if (!(
        error instanceof SyntaxError ||
        error.message === '节点和关系数量无效' ||
        error.message === '缺少节点说明' ||
        error.message === '连线无效'
      ))
        throw error;
    }
    runtime.store.suite.updateMeeting(meeting.id, {
      status: 'ended',
      summaryMarkdown: dialogue,
    });
    meetings.push({
      工程: def.name,
      会话: session.id,
      开工会: meeting.id,
      规格: note.id,
      白板: board.id,
      架构图: architectureId,
      绘图委托: drawingPrompt,
      绘图原文: drawing.text,
      会议原文: dialogue,
      文档请求: prompt,
      文档回复: answer.text.trim(),
      模型: answer.modelLabel,
    });
  }
  return {
    meetings,
    instruction:
      goal +
      '\n\n监督者补充：以下是开工会中真实收到的实施及复核意见，派给各仓工人时请纳入相应工单。\n\n' +
      meetings.map(m => m.工程 + '\n' + m.会议原文).join('\n\n'),
  };
}
export async function reviewDelivery(runtime, project, sessionId, rawEvidence) {
  const meeting = runtime.store.suite.createMeeting({
    sessionId,
    title: project.工程 + ' · 交付对证',
    kind: 'release_go_nogo',
    status: 'live',
    participants: speakers,
    agenda: [
      {id: 'review', title: '对照实际差异和独立检出后的原始输出', done: false},
    ],
  });
  const prompt =
    '请用中文核对以下实际交付。架构师解释具体改动与原理，验证工程师仔细区分已经证明和尚未证明的行为，并质疑任何证据不足的主张。你们讨论的是监督者送交的 Git 差异和独立克隆命令回执。\n\n' +
    rawEvidence;
  supervisor(runtime.store, meeting.id, prompt);
  const {newTurns} = await runtime.master.suiteEngine.runMeetingRound(
    meeting.id,
    {useLiveCli: true},
  );
  const text = newTurns.map(t => t.speakerName + '：' + t.content).join('\n\n');
  runtime.store.suite.updateMeeting(meeting.id, {
    status: 'ended',
    summaryMarkdown: text,
  });
  runtime.store.suite.createNote({
    sessionId,
    kind: 'meeting_minutes',
    docFormat: 'markdown',
    meetingId: meeting.id,
    title: project.工程 + ' · 交付复核纪要',
    contentMarkdown: text,
    authorName: '复核会议',
    vendorBrand: 'pi',
    tags: ['本次交付', '复核'],
  });
  return meeting.id;
}
