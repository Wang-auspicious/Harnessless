import type {DatabaseSync} from 'node:sqlite';

export function listOpenFormalDecisions(
  db: DatabaseSync,
  sessionIds: readonly string[],
) {
  return db
    .prepare(
      `
    SELECT id, session_id AS sessionId, question, updated_at AS updatedAt
    FROM v4_decision_items
    WHERE status = 'open' AND reversibility = 'one_way_door'
      AND NOT EXISTS (SELECT 1 FROM v4_rewound_posts r WHERE r.post_id=v4_decision_items.source_post_id)
      AND session_id IN (SELECT value FROM json_each(?))
    ORDER BY updated_at DESC, id
  `,
    )
    .all(JSON.stringify(sessionIds))
    .flatMap(row =>
      typeof row.id === 'string' &&
      typeof row.sessionId === 'string' &&
      typeof row.question === 'string' &&
      typeof row.updatedAt === 'string'
        ? [
            {
              id: row.id,
              sessionId: row.sessionId,
              question: row.question,
              updatedAt: row.updatedAt,
            },
          ]
        : [],
    );
}
