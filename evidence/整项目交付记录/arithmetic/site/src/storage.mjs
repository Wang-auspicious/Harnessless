export const HISTORY_KEY = 'math-practice:history';
const RECORD_PREFIX = 'math-practice:record:';

function validRecord(record) {
  return Boolean(record && typeof record === 'object'
    && typeof record.id === 'string' && record.id.length > 0
    && typeof record.completedAt === 'string'
    && (record.type === 'normal' || record.type === 'retry')
    && Array.isArray(record.questions)
    && record.summary && typeof record.summary === 'object'
    && Number.isFinite(record.summary.correctCount)
    && Number.isFinite(record.summary.totalCount)
    && Number.isFinite(record.summary.percentage)
    && Array.isArray(record.summary.wrongAnswers));
}

function mergeRecords(...lists) {
  const byId = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const record of list) if (validRecord(record) && !byId.has(record.id)) byId.set(record.id, record);
  }
  return [...byId.values()];
}

function storageFrom(options) {
  if (options && Object.hasOwn(options, 'storage')) return options.storage;
  try { return globalThis.localStorage; } catch { return null; }
}

function readList(storage) {
  const records = [];
  const errors = [];
  try {
    const legacy = storage.getItem(HISTORY_KEY);
    if (legacy !== null) {
      try {
        const parsed = JSON.parse(legacy);
        if (Array.isArray(parsed)) {
          records.push(...parsed.filter(validRecord));
          if (parsed.some((record) => !validRecord(record))) errors.push(new TypeError('历史记录格式无效'));
        }
        else errors.push(new TypeError('历史数据格式无效'));
      } catch (error) { errors.push(error); }
    }
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key?.startsWith(RECORD_PREFIX)) continue;
      try {
        const parsed = JSON.parse(storage.getItem(key));
        if (validRecord(parsed)) records.push(parsed);
        else errors.push(new TypeError('历史记录格式无效'));
      } catch (error) { errors.push(error); }
    }
  } catch (error) { errors.push(error); }
  return { records: mergeRecords(records), errors };
}

export function readHistory(options = {}) {
  const storage = storageFrom(options);
  if (!storage) return { records: [], ok: false, error: new Error('浏览器存储不可用') };
  const { records, errors } = readList(storage);
  return { records, ok: errors.length === 0, error: errors[0] ?? null };
}

export async function saveRecord(record, options = {}) {
  if (!validRecord(record)) return { ok: false, records: readHistory(options).records, error: new TypeError('记录必须包含唯一 ID') };
  const storage = storageFrom(options);
  if (!storage) return { ok: false, records: [], error: new Error('浏览器存储不可用') };
  try {
    const key = `${RECORD_PREFIX}${encodeURIComponent(record.id)}`;
    const existing = storage.getItem(key);
    if (existing !== null) {
      const parsed = JSON.parse(existing);
      if (validRecord(parsed) && parsed.id === record.id) return { ok: true, records: readList(storage).records, duplicate: true };
    }
    storage.setItem(key, JSON.stringify(record));
    return { ok: true, records: readList(storage).records, duplicate: false };
  } catch (error) {
    let records = [];
    try { records = readList(storage).records; } catch { /* Preserve the original write failure. */ }
    return { ok: false, records, error };
  }
}

export function createHistoryChannel(onChange, target = globalThis) {
  if (!target?.addEventListener || typeof onChange !== 'function') return () => {};
  const listener = (event) => {
    if (!event.key || event.key === HISTORY_KEY || event.key.startsWith(RECORD_PREFIX)) onChange(readHistory());
  };
  target.addEventListener('storage', listener);
  return () => target.removeEventListener('storage', listener);
}
