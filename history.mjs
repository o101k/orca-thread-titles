import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { activeProfile, dataDir } from './orca.mjs'

function withHistory(profile, fn) {
  const db = new DatabaseSync(
    join(dataDir(), 'profiles', profile, 'thread-titles-history.db'),
  )
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS renames (
      id INTEGER PRIMARY KEY, changedAt INTEGER, action TEXT,
      previous TEXT, title TEXT
    )`)
    return fn(db)
  } finally {
    db.close()
  }
}

export function recordRename({ profile, title: previous }, action, title) {
  withHistory(profile, (db) => {
    db.exec('BEGIN IMMEDIATE')
    db.prepare(
      'INSERT INTO renames (changedAt, action, previous, title) VALUES (?, ?, ?, ?)',
    ).run(Date.now(), action, previous ?? '', title)
    db.exec(`DELETE FROM renames WHERE id NOT IN (
      SELECT id FROM renames ORDER BY id DESC LIMIT 50
    )`)
    db.exec('COMMIT')
  })
}

export function listHistory() {
  return withHistory(activeProfile(), (db) =>
    db.prepare(
      'SELECT changedAt, action, previous, title FROM renames ORDER BY id DESC',
    ).all(),
  )
}
