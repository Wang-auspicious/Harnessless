export const FIELD_LIMITS = Object.freeze({ title: 100, course: 60, description: 2000 });
export const PRIORITIES = Object.freeze(['high', 'medium', 'low']);
export const DUE_SOON_MS = 48 * 60 * 60 * 1000;

export class TaskValidationError extends Error {
  constructor(errors) {
    super(Object.values(errors).join('；'));
    this.name = 'TaskValidationError';
    this.errors = errors;
  }
}

// 无时区的表单时间按本地时间解析，持久化统一使用 UTC ISO 值。
function parseDueAt(value) {
  if (typeof value !== 'string') return null;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/.exec(value);
  if (!parts) return null;
  const [year, month, day, hour, minute, second] = parts.slice(1, 7).map(Number);
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  if (year < 1 || calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 ||
      calendar.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  if (!parts[7] && (date.getFullYear() !== year || date.getMonth() !== month - 1 ||
      date.getDate() !== day || date.getHours() !== hour || date.getMinutes() !== minute)) return null;
  return date.toISOString();
}

export function validateTask(input) {
  const { title, course = '', dueAt, priority, description = '' } = input ?? {};
  const errors = {};
  const labels = { title: '任务名称', course: '所属课程', description: '详细描述' };
  for (const [field, value] of Object.entries({ title, course, description })) {
    if (typeof value !== 'string') errors[field] = `${labels[field]}必须为文本`;
    else if (value.length > FIELD_LIMITS[field]) errors[field] = `${labels[field]}不能超过${FIELD_LIMITS[field]}个字符`;
  }
  if (typeof title !== 'string' || !title.trim()) errors.title = '请输入任务名称';
  const normalizedDueAt = parseDueAt(dueAt);
  if (!normalizedDueAt) errors.dueAt = '请输入有效的截止时间';
  if (!PRIORITIES.includes(priority)) errors.priority = '请选择有效的优先级';
  if (Object.keys(errors).length) throw new TaskValidationError(errors);
  return { title, course, dueAt: normalizedDueAt, priority, description };
}

export function deadlineStatus(task, now = Date.now()) {
  if (task.completedAt != null) return 'completed';
  const remaining = Date.parse(task.dueAt) - new Date(now).getTime();
  if (!Number.isFinite(remaining)) throw new RangeError('无效的时间');
  if (remaining < 0) return 'overdue';
  return remaining <= DUE_SOON_MS ? 'soon' : 'normal';
}

export function compareTasks(a, b) {
  return PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) ||
    Date.parse(a.dueAt) - Date.parse(b.dueAt) ||
    Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function groupTasks(tasks) {
  const pending = [];
  const completed = [];
  for (const task of tasks) {
    (task.completedAt == null ? pending : completed).push(task);
  }
  pending.sort(compareTasks);
  return { pending, completed };
}

/**
 * 注入仓储：list()、get(id)、add(record)、put(record)、delete(id)。
 * add 不覆盖同名主键；写方法在事务提交后才兑现，失败时拒绝。
 * clock 返回 Date、毫秒时间戳或 ISO 时间；idFactory 返回稳定字符串主键。
 */
export function createTaskService(storage, {
  clock = Date.now,
  idFactory = () => globalThis.crypto.randomUUID()
} = {}) {
  const timestamp = () => new Date(clock()).toISOString();

  async function read(id) {
    const task = await storage.get(id);
    if (!task) throw new Error('任务不存在');
    return task;
  }

  async function save(task) {
    await storage.put({ ...task });
    return task;
  }

  return {
    async list() {
      const tasks = await storage.list();
      return groupTasks(tasks.map(task => ({ ...task })));
    },

    async add(input) {
      const fields = validateTask(input);
      const id = idFactory();
      if (typeof id !== 'string' || !id.trim()) throw new TypeError('任务 ID 无效');
      const now = timestamp();
      const task = { id, ...fields, completedAt: null, createdAt: now, updatedAt: now };
      await storage.add({ ...task });
      return task;
    },

    async edit(id, input) {
      const fields = validateTask(input);
      const task = await read(id);
      return save({ ...task, ...fields, updatedAt: timestamp() });
    },

    async setCompleted(id, completed) {
      if (typeof completed !== 'boolean') throw new TypeError('完成状态必须为布尔值');
      const task = await read(id);
      if ((task.completedAt != null) === completed) return { ...task };
      const now = timestamp();
      return save({ ...task, completedAt: completed ? now : null, updatedAt: now });
    },

    async remove(id, confirmed = false) {
      if (confirmed !== true) return false;
      await read(id);
      await storage.delete(id);
      return true;
    }
  };
}
