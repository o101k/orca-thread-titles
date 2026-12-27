import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { activeProfile, dataDir } from './orca.mjs'

const PAGE_SIZE = 50

// Bind entries to a chat without storing workspace paths or exposing session IDs.
function chatKey({ profile, workspace, provider, id }) {
  return createHash('sha256')
    .update(JSON.stringify([profile, workspace, provider, id]))
    .digest('hex')
}

function withHistory(profile, fn) {
  const db = new DatabaseSync(
    join(dataDir(), 'profiles', profile, 'thread-titles-history.db'),
  )
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS renames (
      id INTEGER PRIMARY KEY, changedAt INTEGER, action TEXT,
      previous TEXT, title TEXT, chatKey TEXT
    )`)
    // Older profiles have no way to identify the chat behind a rename.
    const columns = db.prepare('PRAGMA table_info(renames)').all()
    if (!columns.some((column) => column.name === 'chatKey'))
      db.exec('ALTER TABLE renames ADD COLUMN chatKey TEXT')
    db.exec('CREATE INDEX IF NOT EXISTS by_chat ON renames(chatKey, id)')
    return fn(db)
  } finally {
    db.close()
  }
}

export function recordRename(before, action, title) {
  withHistory(before.profile, (db) => {
    db.prepare(
      'INSERT INTO renames (changedAt, action, previous, title, chatKey) VALUES (?, ?, ?, ?, ?)',
    ).run(Date.now(), action, before.title ?? '', title, chatKey(before))
  })
}

export function listHistory(chat, { all, cursor } = {}) {
  const profile = activeProfile()
  const key = chat?.profile === profile ? chatKey(chat) : null
  const before = Number.isSafeInteger(cursor) ? cursor : Number.MAX_SAFE_INTEGER
  return withHistory(profile, (db) => {
    const query =
      db.prepare(`SELECT id, changedAt, action, previous, title, chatKey
      FROM renames WHERE id < ? ${all ? '' : 'AND chatKey = ?'}
      ORDER BY id DESC LIMIT ?`)
    const rows = all
      ? query.all(before, PAGE_SIZE + 1)
      : query.all(before, key, PAGE_SIZE + 1)
    const more = rows.length > PAGE_SIZE
    if (more) rows.pop()
    return {
      key,
      cursor: more ? rows.at(-1).id : null,
      entries: rows.map(({ chatKey, ...row }) => ({
        ...row,
        currentChat: Boolean(key && chatKey === key),
        legacy: chatKey === null,
        restorable:
          key && (chatKey === key || chatKey === null)
            ? ['previous', 'title'].filter((field) => canRestore(row[field]))
            : [],
      })),
    }
  })
}

export function restoreTitle(before, input) {
  const key = chatKey(before)
  if (input?.key !== key)
    throw Error('Chat changed. Refresh history and try again.')
  const { id, field } = input
  if (!Number.isSafeInteger(id) || !['previous', 'title'].includes(field))
    throw Error('Invalid history selection.')
  let row
  try {
    row = withHistory(before.profile, (db) =>
      db
        .prepare('SELECT previous, title, chatKey FROM renames WHERE id = ?')
        .get(id),
    )
  } catch {
    throw Error('Could not read rename history.')
  }
  if (!row || (row.chatKey !== key && row.chatKey !== null))
    throw Error('No matching history entry for this chat.')
  const title = row[field]
  if (!canRestore(title)) throw Error('This title cannot be restored.')
  if (row.chatKey === null) {
    if (input.confirmTitle === undefined)
      return { confirmTitle: before.title ?? '' }
    if (input.confirmTitle !== (before.title ?? ''))
      throw Error('Chat title changed. Try again.')
  }
  return { title }
}

export function canRestore(title) {
  return (
    typeof title === 'string' && !!title.trim() && !/^\s*-|[\r\n\0]/.test(title)
  )
}
