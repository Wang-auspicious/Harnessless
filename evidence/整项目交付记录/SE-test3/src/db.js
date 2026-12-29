const DATABASE = 'smart-study-task-manager';
const STORE = 'tasks';

export function openTaskRepository() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error('数据库升级被其他页面阻止'));
    };
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      const db = request.result;
      const store = db.objectStoreNames.contains(STORE)
        ? request.transaction.objectStore(STORE)
        : db.createObjectStore(STORE, { keyPath: 'id' });
      for (const key of ['dueAt', 'course', 'completedAt']) {
        if (!store.indexNames.contains(key)) store.createIndex(key, key);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve(createRepository(db));
    };
  });
}

function createRepository(db) {
  // 请求成功不代表事务已提交，结果仅在 complete 事件中交付。
  function transact(mode, operation) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      let request;
      let failure;
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(failure || tx.error || new Error('事务已中止'));
      tx.onerror = event => { failure = event.target.error; };
      try {
        request = operation(tx.objectStore(STORE));
      } catch (error) {
        failure = error;
        try { tx.abort(); } catch { reject(error); }
      }
    });
  }

  return {
    list: () => transact('readonly', store => store.getAll()),
    get: id => transact('readonly', store => store.get(id)),
    add: record => transact('readwrite', store => store.add(record)),
    put: record => transact('readwrite', store => store.put(record)),
    delete: id => transact('readwrite', store => store.delete(id)),
    close: () => db.close()
  };
}
