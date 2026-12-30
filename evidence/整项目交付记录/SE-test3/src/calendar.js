import { groupTasks } from './tasks.js';

const pad = n => String(n).padStart(2, '0');

export function localDay(value) {
  const date = new Date(value);
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function shiftMonth(value, offset) {
  const date = new Date(value);
  const day = date.getDate();
  date.setHours(12, 0, 0, 0);
  date.setDate(1);
  date.setMonth(date.getMonth() + offset);
  const last = new Date(date);
  last.setMonth(last.getMonth() + 1, 0);
  date.setDate(Math.min(day, last.getDate()));
  return date;
}

export function monthDays(value, tasks) {
  const cursor = new Date(value);
  cursor.setHours(12, 0, 0, 0);
  cursor.setDate(1);
  const month = cursor.getMonth();
  const counts = new Map();
  for (const task of tasks) {
    const key = localDay(task.dueAt);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const days = [];
  while (cursor.getMonth() === month) {
    const date = localDay(cursor);
    days.push({ date, day: cursor.getDate(), weekday: cursor.getDay(), count: counts.get(date) || 0 });
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

export function tasksForDay(tasks, date) {
  const groups = groupTasks(tasks.filter(task => localDay(task.dueAt) === date));
  return [...groups.pending, ...groups.completed];
}

export function element(doc, tag, text, className) {
  const node = doc.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(doc, label, handler) {
  const node = element(doc, 'button', label);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

export function taskSummary(doc, task) {
  const item = element(doc, 'article', null, 'task-summary card');
  item.dataset.id = task.id;
  item.append(element(doc, 'h4', task.title, 'task-title'),
    element(doc, 'p', task.course, 'task-course'),
    element(doc, 'p', task.description, 'task-description'),
    element(doc, 'p', `${new Date(task.dueAt).toLocaleString()} · ${{ high: '高', medium: '中', low: '低' }[task.priority]}优先级 · ${task.completedAt ? '已完成' : '未完成'}`));
  return item;
}

export function createViews(doc) {
  const controls = doc.getElementById('view-controls');
  const container = doc.getElementById('additional-views');
  const views = new Map();
  let active = 'list';
  function select(name) {
    active = name;
    for (const [key, view] of views) {
      view.panel.hidden = key !== name;
      view.control.setAttribute('aria-pressed', String(key === name));
    }
    views.get(name).show?.();
  }
  function add(name, label, show) {
    const panel = name === 'list' ? doc.getElementById('list-view') : element(doc, 'section');
    panel.id = `${name}-view`;
    panel.setAttribute('aria-label', label);
    panel.hidden = active !== name;
    if (name !== 'list') container.append(panel);
    const control = button(doc, label, () => select(name));
    control.id = `show-${name}`;
    control.setAttribute('aria-controls', panel.id);
    control.setAttribute('aria-pressed', String(active === name));
    controls.append(control);
    views.set(name, { panel, control, show });
    return panel;
  }
  add('list', '任务列表');
  return { add, select };
}

export function mountCalendar(doc, views, initial = new Date()) {
  let selected = new Date(initial);
  let tasks = [];
  const panel = views.add('calendar', '月历');
  const heading = element(doc, 'h2');
  const navigation = element(doc, 'div', null, 'actions');
  const grid = element(doc, 'div', null, 'calendar-grid');
  grid.style.display = 'grid';
  grid.style.gridTemplateColumns = 'repeat(7, minmax(0, 1fr))';
  const agenda = element(doc, 'section', null, 'day-agenda');
  agenda.id = 'day-agenda';
  agenda.setAttribute('aria-live', 'polite');
  agenda.setAttribute('aria-label', '当日安排');
  navigation.append(button(doc, '上个月', () => move(-1)), button(doc, '今天', () => {
    selected = new Date();
    render();
  }), button(doc, '下个月', () => move(1)));
  panel.append(heading, navigation, grid, agenda);

  function move(offset) {
    selected = shiftMonth(selected, offset);
    render();
  }
  function renderAgenda() {
    const date = localDay(selected);
    agenda.dataset.date = date;
    const matching = tasksForDay(tasks, date);
    agenda.replaceChildren(element(doc, 'h3', `${date} 当日安排`));
    if (!matching.length) agenda.append(element(doc, 'p', '当天暂无任务', 'empty'));
    for (const task of matching) agenda.append(taskSummary(doc, task));
  }
  function render() {
    heading.textContent = `${selected.getFullYear()}年${selected.getMonth() + 1}月`;
    const days = monthDays(selected, tasks);
    grid.replaceChildren(...Array.from('日一二三四五六', label => element(doc, 'span', label)));
    for (let i = 0; i < days[0].weekday; i++) grid.append(element(doc, 'span'));
    const cells = [];
    for (const day of days) {
      const cell = button(doc, String(day.day), () => {
        selected.setDate(day.day);
        for (const other of cells) other.setAttribute('aria-pressed', String(other === cell));
        renderAgenda();
      });
      cell.dataset.date = day.date;
      cell.dataset.count = String(day.count);
      cell.className = 'calendar-day';
      cell.setAttribute('aria-label', `${day.date}，${day.count}项任务`);
      cell.setAttribute('aria-pressed', String(day.date === localDay(selected)));
      if (day.count) {
        const badge = element(doc, 'small', `${day.count}项`, 'day-count');
        badge.style.display = 'block';
        cell.append(badge);
      }
      cells.push(cell);
      grid.append(cell);
    }
    renderAgenda();
  }
  function update(records) {
    tasks = records;
    render();
  }
  doc.addEventListener('study:tasks-changed', event => update(event.detail));
  render();
  return { update, panel, grid, agenda };
}

export const appViews = typeof document !== 'undefined' && document.getElementById('view-controls')
  ? createViews(document) : null;
if (appViews) mountCalendar(document, appViews);
