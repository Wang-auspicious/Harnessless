import { appViews, element, localDay } from './calendar.js';

export function aggregateStatistics(tasks, now = new Date()) {
  const cursor = new Date(now);
  cursor.setHours(12, 0, 0, 0);
  cursor.setDate(cursor.getDate() - 6);
  const week = new Map();
  for (let i = 0; i < 7; i++) {
    week.set(localDay(cursor), 0);
    cursor.setDate(cursor.getDate() + 1);
  }
  let completed = 0;
  const courses = new Map();
  for (const task of tasks) {
    courses.set(task.course, (courses.get(task.course) || 0) + 1);
    if (task.completedAt == null) continue;
    completed++;
    const date = localDay(task.completedAt);
    if (week.has(date)) week.set(date, week.get(date) + 1);
  }
  return {
    total: tasks.length,
    completed,
    rate: tasks.length ? completed / tasks.length : null,
    courses: Array.from(courses, ([course, count]) => ({ course, count })),
    week: Array.from(week, ([date, count]) => ({ date, count }))
  };
}

function chart(doc, id, title) {
  const section = element(doc, 'section', null, 'chart card');
  section.id = id;
  section.setAttribute('aria-label', title);
  section.append(element(doc, 'h3', title));
  return section;
}

function bar(doc, label, value, max) {
  const progress = element(doc, 'progress');
  progress.max = max;
  progress.value = value;
  progress.style.width = '100%';
  progress.style.height = '1.5rem';
  progress.setAttribute('aria-label', label);
  return progress;
}

export function renderStatistics(doc, panel, data) {
  const completion = chart(doc, 'completion-chart', '任务完成率');
  const distribution = chart(doc, 'course-chart', '各课程任务分布');
  const recent = chart(doc, 'week-chart', '最近七天完成情况');
  if (data.total) {
    const summary = `${data.completed}/${data.total}`;
    completion.append(element(doc, 'p', summary), bar(doc, `完成率 ${summary}`, data.completed, data.total));
    for (const { course, count } of data.courses) {
      const row = element(doc, 'div', null, 'course-row');
      const label = course || '未分类';
      row.append(element(doc, 'span', label, 'course-label'), element(doc, 'span', ` ${count}`),
        bar(doc, `${label} ${count}项`, count, data.total));
      distribution.append(row);
    }
  } else {
    completion.append(element(doc, 'p', '暂无任务，尚无完成率', 'empty'));
    distribution.append(element(doc, 'p', '暂无任务', 'empty'));
  }
  const plot = element(doc, 'div', null, 'week-plot');
  plot.style.display = 'grid';
  plot.style.gridTemplateColumns = 'repeat(7, minmax(0, 1fr))';
  const maximum = Math.max(1, ...data.week.map(day => day.count));
  for (const { date, count } of data.week) {
    const column = element(doc, 'div', null, 'week-column');
    column.dataset.date = date;
    column.dataset.count = String(count);
    column.style.textAlign = 'center';
    column.setAttribute('aria-label', `${date} 完成${count}项`);
    const track = element(doc, 'div', null, 'week-track');
    track.style.height = '8rem';
    track.style.display = 'flex';
    track.style.alignItems = 'end';
    track.style.justifyContent = 'center';
    const fill = element(doc, 'div', null, 'week-bar');
    fill.style.height = `${100 * count / maximum}%`;
    fill.style.width = '60%';
    fill.style.backgroundColor = 'var(--chart-color, #3976d2)';
    track.append(fill);
    const tick = element(doc, 'small', date.slice(5).replace('-', '/'));
    tick.style.overflowWrap = 'anywhere';
    column.append(element(doc, 'span', String(count)), track, tick);
    plot.append(column);
  }
  recent.append(plot);
  panel.replaceChildren(element(doc, 'h2', '学习统计'), completion, distribution, recent);
}

export function mountStatistics(doc, views, clock = () => new Date()) {
  let tasks = [];
  const render = () => renderStatistics(doc, panel, aggregateStatistics(tasks, clock()));
  const panel = views.add('statistics', '统计', render);
  doc.addEventListener('study:tasks-changed', event => {
    tasks = event.detail;
    render();
  });
  render();
  return panel;
}

if (appViews) mountStatistics(document, appViews);
