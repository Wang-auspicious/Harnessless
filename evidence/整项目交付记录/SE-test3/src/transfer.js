import { validateTask } from './tasks.js';
import { button, element, taskSummary } from './calendar.js';

export const FORMAT_VERSION = 1;
const fields = ['id', 'title', 'course', 'dueAt', 'priority', 'description', 'completedAt', 'createdAt', 'updatedAt'];

function checkRecords(records) {
  if (!Array.isArray(records)) throw new Error('任务必须是数组');
  const ids = new Set();
  return records.map((record, index) => {
    const fail = message => { throw new Error(`第${index + 1}项：${message}`); };
    if (!record || typeof record !== 'object' || Array.isArray(record) ||
        fields.some(key => !Object.hasOwn(record, key)) || Object.keys(record).length !== fields.length) {
      fail('任务字段不完整或包含未知字段');
    }
    if (typeof record.id !== 'string' || !record.id.trim()) fail('任务 ID 无效');
    if (ids.has(record.id)) fail('任务 ID 重复');
    ids.add(record.id);
    let values;
    try { values = validateTask(record); } catch (error) { fail(error.message); }
    const result = { id: record.id, ...values };
    for (const key of ['completedAt', 'createdAt', 'updatedAt']) {
      if (key === 'completedAt' && record[key] === null) {
        result[key] = null;
        continue;
      }
      try {
        result[key] = validateTask({ ...values, dueAt: record[key] }).dueAt;
      } catch { fail(`${key} 时间无效`); }
    }
    return result;
  });
}

export function serializeTasks(tasks) {
  return JSON.stringify({ version: FORMAT_VERSION, tasks: checkRecords(tasks) }, null, 2);
}

export function parseTasks(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('JSON 格式错误，请检查文件'); }
  if (!data || data.version !== FORMAT_VERSION) throw new Error('不支持的 JSON 格式版本');
  return checkRecords(data.tasks);
}

// 按主键和固定字段顺序比较，避免把读取顺序或对象属性顺序当作变更。
function snapshot(tasks) {
  return JSON.stringify(tasks.map(task => fields.map(key => task[key]))
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

export class PreviewConflict extends Error {
  constructor() {
    super('数据已变化，旧确认已失效。请重新选择文件、预览并确认。');
  }
}

// 现有仓储只支持单条写入。使用同一数据库的独立连接，在同一写事务内比较并替换。
export function replaceAtomically(db, baseline, records) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('tasks', 'readwrite');
    let failure;
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(failure || tx.error || new Error('替换事务已中止'));
    tx.onerror = event => { failure ??= event.target.error; };
    function abort(error) {
      failure = error;
      try { tx.abort(); } catch { reject(error); }
    }
    try {
      const store = tx.objectStore('tasks');
      const read = store.getAll();
      read.onsuccess = () => {
        try {
          if (snapshot(read.result) !== baseline) {
            abort(new PreviewConflict());
            return;
          }
          store.clear();
          for (const record of records) store.add(record);
        } catch (error) { abort(error); }
      };
    } catch (error) { abort(error); }
  });
}

function openConnection() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('smart-study-task-manager', 1);
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => request.transaction.abort();
    request.onsuccess = () => resolve(request.result);
  });
}

async function writeReplacement(baseline, records) {
  const db = await openConnection();
  try { await replaceAtomically(db, baseline, records); }
  finally { db.close(); }
}

export function createTransfer(repository, replace = writeReplacement) {
  let generation = 0;
  let pending = null;
  let writing = false;
  function cancel() {
    generation++;
    pending = null;
  }
  return {
    cancel,
    async exportJSON() { return serializeTasks(await repository.list()); },
    async preview(text) {
      if (writing) throw new Error('正在替换，请稍后重试');
      cancel();
      const token = generation;
      const records = parseTasks(text);
      const current = await repository.list();
      if (token !== generation) throw new Error('预览已失效');
      pending = { token, baseline: snapshot(current), records };
      return { token, previousCount: current.length, tasks: structuredClone(records) };
    },
    async confirm(token) {
      if (!pending || pending.token !== token || writing) throw new Error('请重新预览并确认');
      const { baseline, records } = pending;
      cancel();
      writing = true;
      try { await replace(baseline, records); }
      finally { writing = false; }
    }
  };
}

function downloadJSON(doc, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = element(doc, 'a');
  link.href = url;
  link.download = 'study-tasks.json';
  try {
    doc.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function mountTransfer(doc, { repository, refresh }, { replace, download = downloadJSON } = {}) {
  const transfer = createTransfer(repository, replace);
  const panel = element(doc, 'section', null, 'transfer card');
  panel.id = 'transfer';
  const feedback = doc.getElementById('feedback');
  const status = element(doc, 'p');
  status.id = 'transfer-status';
  status.setAttribute('role', 'status');
  const preview = element(doc, 'section');
  preview.id = 'import-preview';
  preview.setAttribute('aria-label', '导入预览');
  preview.hidden = true;
  const input = element(doc, 'input');
  input.type = 'file';
  input.id = 'import-file';
  input.accept = '.json,application/json';
  const label = element(doc, 'label', '导入 JSON');
  label.htmlFor = input.id;
  let selection = 0;
  function report(message, error = false) {
    feedback.textContent = '';
    status.setAttribute('role', error ? 'alert' : 'status');
    status.textContent = message;
  }
  function clearPreview() {
    selection++;
    transfer.cancel();
    preview.hidden = true;
    preview.replaceChildren();
  }
  const exportButton = button(doc, '导出 JSON', async () => {
    exportButton.disabled = true;
    input.disabled = true;
    preview.inert = true;
    report('正在读取任务…');
    try {
      const text = await transfer.exportJSON();
      await download(doc, text);
      report('导出成功');
    } catch { report('导出失败，请检查本地数据库和下载权限。', true); }
    finally {
      exportButton.disabled = false;
      input.disabled = false;
      preview.inert = false;
    }
  });
  exportButton.id = 'export-json';

  async function confirmImport(token, confirm) {
    if (confirm.disabled || preview.hidden) return;
    const fields = doc.getElementById('task-fields');
    const list = doc.getElementById('list-view');
    if (fields.disabled) {
      report('任务正在保存，请稍后再确认。', true);
      return;
    }
    confirm.disabled = true;
    input.disabled = exportButton.disabled = fields.disabled = true;
    list.inert = true;
    preview.hidden = true;
    preview.replaceChildren();
    report('正在替换任务…');
    let committed = false;
    try {
      await transfer.confirm(token);
      committed = true;
      await refresh();
      report('导入成功，任务已替换。');
    } catch (error) {
      if (error instanceof PreviewConflict) report(error.message, true);
      else if (committed) report('替换已提交，但重新读取失败，请刷新页面。', true);
      else report('导入失败，未替换任务。请重新预览并确认。', true);
    } finally {
      input.disabled = exportButton.disabled = fields.disabled = false;
      list.inert = false;
    }
  }

  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    clearPreview();
    const current = selection;
    if (!file) { report('未选择文件'); return; }
    report('正在校验导入文件…');
    exportButton.disabled = true;
    try {
      const text = await file.text();
      if (current !== selection) return;
      const result = await transfer.preview(text);
      if (current !== selection) return;
      const confirm = button(doc, '确认替换', () => confirmImport(result.token, confirm));
      confirm.id = 'confirm-import';
      const cancel = button(doc, '取消导入', () => {
        clearPreview();
        report('已取消导入，原任务未更改。');
      });
      cancel.id = 'cancel-import';
      preview.append(element(doc, 'h3', '导入预览'),
        element(doc, 'p', `确认后将删除现有 ${result.previousCount} 项任务，替换为以下 ${result.tasks.length} 项任务。`));
      for (const task of result.tasks) preview.append(taskSummary(doc, task));
      preview.append(confirm, cancel);
      preview.hidden = false;
      report('请核对预览后确认替换。');
    } catch (error) {
      if (current !== selection) return;
      clearPreview();
      exportButton.disabled = false;
      report(`导入失败：${error.message || '无法读取文件或数据库'}`, true);
    } finally {
      if (current === selection) exportButton.disabled = false;
    }
  });
  panel.append(element(doc, 'h2', '任务数据交换'), exportButton, label, input, status, preview);
  doc.getElementById('additional-views').append(panel);
  return { input, exportButton, preview, status };
}

if (typeof document !== 'undefined') {
  document.addEventListener('study:ready', event => mountTransfer(document, event.detail), { once: true });
}
