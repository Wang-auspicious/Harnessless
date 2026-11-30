export interface YjsPeerPresence {
  readonly clientId: string;
  readonly name: string;
  readonly color: string;
  readonly section?: string;
  readonly selection?: {
    readonly id: number;
    readonly clock: number;
    readonly cursor: unknown;
  };
}

export function parsePeerPresence(value: unknown): YjsPeerPresence | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as Record<string, unknown>;
  if (
    typeof data.clientId !== 'string' ||
    !data.clientId ||
    typeof data.name !== 'string'
  )
    return null;
  const peer = {
    clientId: data.clientId.slice(0, 64),
    name: data.name.trim().slice(0, 64) || '协作者',
    color:
      typeof data.color === 'string' && /^#[\da-f]{6}$/i.test(data.color)
        ? data.color
        : '#155bc0',
    ...(typeof data.section === 'string'
      ? {section: data.section.slice(0, 80)}
      : {}),
  };
  const raw = data.selection;
  if (raw === undefined) return peer;
  if (!raw || typeof raw !== 'object') return null;
  const {id, clock, cursor} = raw as Record<string, unknown>;
  const uint = (n: unknown): n is number =>
    typeof n === 'number' &&
    Number.isSafeInteger(n) &&
    n >= 0 &&
    n <= 4294967295;
  if (!uint(id) || !uint(clock)) return null;
  const position = (v: unknown) => {
    if (!v || typeof v !== 'object') return false;
    const pos = v as Record<string, unknown>;
    const ident = (v: unknown) =>
      !!v &&
      typeof v === 'object' &&
      'client' in v &&
      'clock' in v &&
      uint(v.client) &&
      uint(v.clock);
    return (
      ((typeof pos.tname === 'string' && pos.tname.length <= 64) ||
        ident(pos.type)) &&
      (pos.item === undefined || pos.item === null || ident(pos.item)) &&
      (pos.assoc === undefined || Number.isSafeInteger(pos.assoc))
    );
  };
  if (
    cursor !== null &&
    (!cursor ||
      typeof cursor !== 'object' ||
      !('anchor' in cursor) ||
      !('head' in cursor) ||
      !position(cursor.anchor) ||
      !position(cursor.head))
  )
    return null;
  return {...peer, selection: {id, clock, cursor}};
}
