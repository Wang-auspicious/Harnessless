import type {DatabaseSync} from 'node:sqlite';
import {isDeepStrictEqual} from 'node:util';

const sampleTables = [
  'v4_meetings',
  'v4_whiteboards',
  'v4_notes',
  'v4_engineering_tasks',
  'v4_automation_workflows',
  'v4_inbox_items',
  'v4_message_threads',
  'v4_workspace_memories',
] as const;

type Row = Record<string, unknown>;

function content(row: Row, child: boolean) {
  return Object.fromEntries(
    Object.entries(row).flatMap(([key, value]) => {
      if (
        key === 'created_at' ||
        key === 'updated_at' ||
        (child && key === 'id')
      )
        return [];
      if (key === 'scheduled_start' || key === 'scheduled_end') {
        const seedDate = String(row['created_at']).slice(0, 10);
        return [
          [
            key,
            typeof value === 'string'
              ? value.replace(seedDate, '<seed date>')
              : value,
          ],
        ];
      }
      return [[key, value]];
    }),
  );
}

function children(db: DatabaseSync, parent: string, id: string) {
  if (parent === 'v4_meetings')
    return db
      .prepare(
        'SELECT * FROM v4_meeting_turns WHERE meeting_id = ? ORDER BY seq',
      )
      .all(id)
      .map(row => content(row, true));
  if (parent === 'v4_message_threads')
    return db
      .prepare(
        'SELECT * FROM v4_message_items WHERE thread_id = ? ORDER BY created_at, rowid',
      )
      .all(id)
      .map(row => content(row, true));
  return [];
}

/** Keep historical bytes and links. Hide only unchanged rows from a known sample installation. */
export function markLegacyDemoRecords(
  db: DatabaseSync,
  reference: DatabaseSync,
) {
  const mark = db.prepare(
    'INSERT OR IGNORE INTO v4_suite_legacy_samples (table_name, record_id) VALUES (?,?)',
  );
  for (const table of sampleTables) {
    const original = db.prepare(`SELECT * FROM ${table} WHERE id=?`);
    for (const expected of reference.prepare(`SELECT * FROM ${table}`).all()) {
      const id = String(expected.id);
      const row = original.get(id);
      if (
        row &&
        isDeepStrictEqual(content(row, false), content(expected, false)) &&
        isDeepStrictEqual(
          children(db, table, id),
          children(reference, table, id),
        )
      ) {
        mark.run(table, id);
      }
    }
    // Direct historical record links remain usable. A subsequent user edit restores list visibility.
    for (const operation of ['UPDATE', 'DELETE']) {
      db.exec(`CREATE TRIGGER IF NOT EXISTS suite_legacy_${table}_${operation}
        AFTER ${operation} ON ${table} BEGIN
        DELETE FROM v4_suite_legacy_samples WHERE table_name='${table}' AND record_id=OLD.id;
        END`);
    }
  }
}
