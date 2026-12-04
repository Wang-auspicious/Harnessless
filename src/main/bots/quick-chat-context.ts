import {ForgeError} from '../../shared/errors.ts';
import {
  quickChatHref,
  quickChatPageLabel,
  type QuickChatScope,
} from '../../shared/quick-chat.ts';
import type {PostAttachment} from '../../shared/v4-types.ts';
import type {ForgeStore} from '../persistence/database.ts';

export function quickChatAttachment(
  store: ForgeStore,
  scope: QuickChatScope,
  isEn: boolean,
): PostAttachment {
  const {page, recordId: id} = scope;
  const {suite} = store;
  const text = (value: string, limit = 700): string => value.slice(0, limit);
  let title = quickChatPageLabel(page, isEn ? 'en' : 'zh-CN');
  let evidence: unknown;
  switch (page) {
    case 'dashboard':
      if (!id)
        evidence = {
          meetings: suite.listMeetings().length,
          openTasks: suite.listTasks().filter(task => task.status !== 'done')
            .length,
          unreadInbox: suite
            .listInbox()
            .filter(item => !item.read && !item.resolved).length,
        };
      break;
    case 'attention': {
      const item = id ? suite.getInboxItem(id) : null;
      if (item) {
        title = item.title;
        evidence = {
          category: item.category,
          severity: item.severity,
          text: text(item.body),
          read: item.read,
          resolved: item.resolved,
          source: item.sourceLabel,
        };
      } else if (!id) {
        const items = suite.listInbox();
        evidence = {
          total: items.length,
          unread: items.filter(item => !item.read).length,
          unresolved: items.filter(item => !item.resolved).length,
        };
      }
      break;
    }
    case 'meetings': {
      const detail = id ? suite.getMeetingDetail(id) : null;
      if (detail) {
        const {meeting, turns} = detail;
        title = meeting.title;
        evidence = {
          status: meeting.status,
          agenda: meeting.agenda
            .slice(0, 12)
            .map(item => ({title: text(item.title, 200), done: item.done})),
          recentTurns: turns.slice(-8).map(turn => ({
            speaker: turn.speakerName,
            kind: turn.kind,
            text: text(turn.content, 450),
          })),
        };
      } else if (!id) {
        const meetings = suite.listMeetings();
        evidence = {
          total: meetings.length,
          scheduled: meetings.filter(item => item.status === 'scheduled')
            .length,
          live: meetings.filter(item => item.status === 'live').length,
        };
      }
      break;
    }
    case 'whiteboards': {
      const board = id ? suite.getWhiteboard(id) : null;
      if (board) {
        title = board.title;
        evidence = {
          summary: text(board.summary),
          elements: board.elements
            .filter(item => item.kind !== 'connector')
            .slice(0, 10)
            .map(item => ({
              kind: item.kind,
              title: text(item.title ?? '', 140),
              text: text(item.text, 250),
            })),
        };
      } else if (!id) {
        evidence = {total: suite.listWhiteboards().length};
      }
      break;
    }
    case 'tasks': {
      const task = id ? suite.getTask(id) : null;
      if (task) {
        title = task.title;
        evidence = {
          description: text(task.description),
          status: task.status,
          dispatchStatus: task.dispatchStatus,
          priority: task.priority,
          assignee: task.assigneeName,
          due: task.dueLabel,
        };
      } else if (!id) {
        const tasks = suite.listTasks();
        evidence = {
          total: tasks.length,
          open: tasks.filter(item => item.status === 'open').length,
          blocked: tasks.filter(item => item.status === 'blocked').length,
        };
      }
      break;
    }
    case 'notes': {
      const notes = suite.listNotes();
      const note = id ? notes.find(item => item.id === id) : undefined;
      if (note) {
        title = note.title;
        evidence = {kind: note.kind, text: text(note.contentMarkdown, 1500)};
      } else if (!id) {
        evidence = {total: notes.length};
      }
      break;
    }
    case 'workflows': {
      if (!id) {
        const workflows = suite.listWorkflows();
        evidence = {
          total: workflows.length,
          workflows: workflows.slice(0, 8).map(workflow => ({
            name: text(workflow.name, 150),
            description: text(workflow.description, 300),
            enabled: workflow.enabled,
            lastStatus: workflow.lastStatus,
          })),
        };
      }
      break;
    }
    default:
      if (!id) evidence = {scope: 'workspace'};
  }
  if (!evidence) {
    throw new ForgeError(
      'NOT_FOUND',
      isEn ? 'Source record is unavailable.' : '源记录已不可用。',
      404,
    );
  }
  return {
    id: '',
    kind: 'quick_chat_source',
    title: text(title, 180),
    url: quickChatHref(scope),
    markdownContent: JSON.stringify({
      title: text(title, 180),
      page,
      recordId: id,
      evidence,
    }),
  };
}
