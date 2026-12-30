await Promise.allSettled([import('./calendar.js'), import('./statistics.js'), import('./transfer.js')]);
import { createTaskService, deadlineStatus, FIELD_LIMITS, groupTasks, TaskValidationError } from './tasks.js';
import { openTaskRepository } from './db.js';

const byId = id => document.getElementById(id);
const form = byId('task-form');
const fields = byId('task-fields');
const feedback = byId('feedback');
const storageError = byId('storage-error');
const dialog = byId('delete-dialog');
const names = ['title', 'course', 'dueAt', 'priority', 'description'];
const priorities = { high: '高', medium: '中', low: '低' };
let service;
let records = [];
let editing = null;
let deleting = null;
let busy = false;

function setupTheme() {
  const button = byId('theme-toggle');
  const notice = byId('theme-notice');
  const key = 'smart-study-task-manager.theme';
  const fallback = () => { notice.textContent = '主题存储不可用，切换仅在当前页面生效。'; };
  function apply(dark) {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    button.setAttribute('aria-pressed', String(dark));
    button.textContent = dark ? '亮色模式' : '深色模式';
  }
  let dark = false;
  try { dark = localStorage.getItem(key) === 'dark'; } catch { fallback(); }
  apply(dark);
  button.addEventListener('click', () => {
    dark = !dark;
    apply(dark);
    try {
      localStorage.setItem(key, dark ? 'dark' : 'light');
      notice.textContent = '';
    } catch { fallback(); }
  });
}

function localTime(iso) {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString().slice(0, -1).replace(/\.000$/, '').replace(/(T\d\d:\d\d):00$/, '$1');
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function action(label, handler) {
  const button = element('button', label);
  button.type = 'button';
  button.addEventListener('click', handler);
  return button;
}

function taskCard(task) {
  const card = element('article', null, 'task-card card');
  card.dataset.id = task.id;
  const status = deadlineStatus(task);
  card.dataset.status = status;
  card.append(element('h3', task.title, 'task-title'));
  const details = element('dl');
  function detail(label, key, value) {
    const content = element('dd', value);
    content.dataset.field = key;
    details.append(element('dt', label), content);
    return content;
  }
  detail('所属课程', 'course', task.course);
  const due = detail('截止时间', 'dueAt', localTime(task.dueAt).replace('T', ' '));
  due.dataset.iso = task.dueAt;
  detail('优先级', 'priority', priorities[task.priority]).dataset.value = task.priority;
  detail('详细描述', 'description', task.description);
  if (task.completedAt) {
    detail('完成时间', 'completedAt', localTime(task.completedAt).replace('T', ' ')).dataset.iso = task.completedAt;
  }
  card.append(details);
  if (status === 'soon' || status === 'overdue') {
    card.append(element('span', status === 'soon' ? '即将截止' : '已逾期', `deadline ${status}`));
  }
  const actions = element('div', null, 'actions');
  actions.append(
    action('编辑', () => edit(task)),
    action(task.completedAt ? '撤销完成' : '完成', () => {
      commit(() => service.setCompleted(task.id, task.completedAt == null), '任务状态已更新');
    }),
    action('删除', () => {
      feedback.textContent = '';
      deleting = task.id;
      byId('delete-message').textContent = `确定删除“${task.title}”吗？删除后无法恢复。`;
      dialog.showModal();
    })
  );
  card.append(actions);
  return card;
}

function render() {
  const groups = groupTasks(records);
  for (const [key, tasks] of Object.entries(groups)) {
    byId(`${key}-count`).textContent = String(tasks.length);
    byId(key).replaceChildren(...(tasks.length ? tasks.map(taskCard) : [element('p', '暂无任务', 'empty')]));
  }
  document.dispatchEvent(new CustomEvent('study:tasks-changed', { detail: structuredClone(records) }));
}

function clearErrors() {
  for (const name of names) {
    byId(name).removeAttribute('aria-invalid');
    byId(`${name}-error`).textContent = '';
  }
}

function resetEditor() {
  editing = null;
  form.reset();
  clearErrors();
  byId('form-heading').textContent = '新增任务';
  byId('cancel-edit').hidden = true;
}

function edit(task) {
  clearErrors();
  feedback.textContent = '';
  editing = task.id;
  byId('form-heading').textContent = '编辑任务';
  byId('cancel-edit').hidden = false;
  for (const name of names) byId(name).value = name === 'dueAt' ? localTime(task.dueAt) : task[name];
  byId('title').focus();
}

function setBusy(value) {
  busy = value;
  fields.disabled = value;
  byId('list-view').inert = value;
  form.setAttribute('aria-busy', String(value));
}

async function commit(operation, message, { removeId, reset = false } = {}) {
  if (busy) return;
  feedback.textContent = '';
  if (!service) {
    storageError.textContent = '本地存储不可用，无法保存任务。请检查浏览器权限后刷新。';
    return;
  }
  storageError.textContent = '';
  setBusy(true);
  let invalidField;
  try {
    const result = await operation();
    if (removeId != null) {
      records = records.filter(task => task.id !== removeId);
    } else {
      const index = records.findIndex(task => task.id === result.id);
      if (index === -1) records.push(result);
      else records[index] = result;
    }
    if (reset || (removeId != null && editing === removeId)) resetEditor();
    render();
    feedback.textContent = message;
  } catch (error) {
    if (error instanceof TaskValidationError) {
      for (const [name, message] of Object.entries(error.errors)) {
        byId(name).setAttribute('aria-invalid', 'true');
        byId(`${name}-error`).textContent = message;
        invalidField ??= byId(name);
      }
    } else {
      storageError.textContent = '本地数据库操作失败，未能保存更改。请重试或刷新页面。';
    }
  } finally {
    setBusy(false);
    invalidField?.focus();
  }
}

setupTheme();
for (const [name, limit] of Object.entries(FIELD_LIMITS)) byId(name).maxLength = limit;
form.addEventListener('submit', event => {
  event.preventDefault();
  if (busy) return;
  clearErrors();
  const input = Object.fromEntries(new FormData(form));
  commit(() => editing == null ? service.add(input) : service.edit(editing, input), '保存成功', { reset: true });
});
byId('cancel-edit').addEventListener('click', () => {
  resetEditor();
  feedback.textContent = '';
});
byId('cancel-delete').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', () => { deleting = null; });
byId('confirm-delete').addEventListener('click', () => {
  const id = deleting;
  deleting = null;
  dialog.close();
  if (id != null) commit(() => service.remove(id, true), '删除成功', { removeId: id });
});

async function start() {
  try {
    const repository = await openTaskRepository();
    records = await repository.list();
    service = createTaskService(repository);
    render();
    document.dispatchEvent(new CustomEvent('study:ready', { detail: {
      repository,
      getTasks: () => structuredClone(records),
      async refresh() {
        records = await repository.list();
        resetEditor();
        render();
      }
    } }));
  } catch {
    service = undefined;
    storageError.textContent = '本地存储不可用，无法读取或保存任务。请检查浏览器权限后刷新。';
  } finally {
    fields.disabled = false;
  }
}

start();
