;(() => {
'use strict'
const toBytes = u8 => typeof Buffer === 'function' ? Buffer.from(u8) : new Uint8Array(u8)
const asUint8 = buf => ArrayBuffer.isView(buf)
  ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : new Uint8Array(buf)
const header = [83,81,76,105,116,101,32,102,111,114,109,97,116,32,51,0]

function normalizeSqliteBuffer(buf) {
  const u8 = asUint8(buf)
  if (u8.length < 20 || !header.every((v,i) => u8[i] === v)) throw new Error('Invalid SQLite header')
  if (u8[18] !== 2 && u8[19] !== 2) return buf
  const copy = toBytes(u8)
  copy[18] = copy[19] = 1
  return copy
}

// Synchronous conflict identifiers must match the existing desktop SHA-1 format.
function sha1Hex(text) {
  const data = new TextEncoder().encode(text)
  const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64)
  padded.set(data)
  padded[data.length] = 128
  const view = new DataView(padded.buffer)
  view.setBigUint64(padded.length - 8, BigInt(data.length) * 8n)
  const rotate = (x, n) => (x << n) | (x >>> (32 - n))
  const h = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0])
  const w = new Int32Array(80)
  const k = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6]
  for (let pos = 0; pos < padded.length; pos += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getInt32(pos + i * 4)
    for (let i = 16; i < 80; i++) w[i] = rotate(w[i-3] ^ w[i-8] ^ w[i-14] ^ w[i-16], 1)
    let [a,b,c,d,e] = h
    for (let i = 0; i < 80; i++) {
      const f = i < 20 ? (b & c) | (~b & d) :
        i >= 40 && i < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d
      const next = (rotate(a,5) + f + e + k[Math.floor(i / 20)] + w[i]) | 0
      e = d
      d = c
      c = rotate(b,30)
      b = a
      a = next
    }
    h[0] += a
    h[1] += b
    h[2] += c
    h[3] += d
    h[4] += e
  }
  return Array.from(h, n => n.toString(16).padStart(8, '0')).join('')
}

function createSchema(database) {
  database.run(`
    PRAGMA journal_mode=DELETE;
    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      subtitle TEXT DEFAULT '',
      author TEXT DEFAULT '我',
      cover_color TEXT DEFAULT '#2f6f5e',
      description TEXT DEFAULT '',
      target_words INTEGER DEFAULT 100000,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS volumes (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL,
      title TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chapters (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL,
      volume_id TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT DEFAULT '',
      word_count INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      status TEXT DEFAULT 'draft',
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS snapshots (
      id TEXT PRIMARY KEY,
      chapter_id TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      word_count INTEGER DEFAULT 0,
      reason TEXT DEFAULT '手動快照',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS lore_items (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      aliases TEXT DEFAULT '',
      summary TEXT DEFAULT '',
      details TEXT DEFAULT '',
      tags TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mindmaps (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL,
      title TEXT NOT NULL,
      data_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_stats (
      date TEXT NOT NULL,
      book_id TEXT NOT NULL,
      words_added INTEGER DEFAULT 0,
      duration_seconds INTEGER DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (date, book_id)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      folder TEXT DEFAULT '靈感筆記',
      title TEXT NOT NULL,
      content TEXT DEFAULT '',
      tags TEXT DEFAULT '',
      is_pinned INTEGER DEFAULT 0,
      is_daily INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_tombstones (
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      deleted_at TEXT NOT NULL,
      PRIMARY KEY (entity_type, entity_id)
    );
  `)
}

const types = { books: 'book', volumes: 'volume', lore_items: 'lore', mindmaps: 'mindmap', chapters: 'chapter', notes: 'note' }
const union = (...maps) => new Set(maps.flatMap(m => [...m.keys()]))
const digest = text => sha1Hex(text).slice(0, 16)
const canonicalHash = row => JSON.stringify(row, (k, v) => k === 'updated_at' ? undefined : v)
const newer = (l, r) => Date.parse(r.updated_at) > Date.parse(l.updated_at) ? r : l

function readTable(db, table) {
  const rows = new Map()
  if (!db || !db.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='" + table + "'").length) return rows
  const stmt = db.prepare('SELECT * FROM ' + table)
  try {
    while (stmt.step()) {
      const row = stmt.getAsObject()
      let key = row.id
      if (table === 'settings') key = row.key
      if (table === 'daily_stats') key = JSON.stringify([row.date, row.book_id])
      if (table === 'sync_tombstones') key = row.entity_type + ':' + row.entity_id
      rows.set(key, row)
    }
  } finally { stmt.free() }
  return rows
}

function mergePrefs(base, local, remote) {
  function parse(value) {
    try {
      const parsed = JSON.parse(value)
      return (typeof parsed === 'string' ? JSON.parse(parsed) : parsed) || {}
    } catch { return {} }
  }
  const b = parse(base), l = parse(local), r = parse(remote)
  const result = Object.create(null)
  for (const k of Object.keys({ ...b, ...l, ...r })) {
    const rc = JSON.stringify(r[k]) !== JSON.stringify(b[k])
    let value = rc && r[k] !== undefined ? r[k] : l[k] ?? r[k]
    if (['geminiApiKey', 'apiKey'].includes(k) && !(l[k] === '' && b[k])) value ||= l[k] || r[k] || ''
    result[k] = value
  }
  return JSON.stringify(result)
}

function mergeDatabases({ SQL, baseBuf = null, localBuf, remoteBuf, now = new Date().toISOString() }) {
  const opened = []
  function open(buf) {
    const db = new SQL.Database(buf && new Uint8Array(asUint8(normalizeSqliteBuffer(buf))).slice())
    opened.push(db)
    db.run('PRAGMA journal_mode=DELETE')
    return db
  }
  try {
    const base = baseBuf ? open(baseBuf) : null
    const local = open(localBuf), remote = open(remoteBuf), out = open()
    createSchema(out)
    const stats = { conflicts: 0 }
    const tables = {}, sources = {}
    const tombs = tables.sync_tombstones = readTable(local, 'sync_tombstones')
    for (const [key, row] of readTable(remote, 'sync_tombstones')) {
      if (!tombs.has(key) || Date.parse(row.deleted_at) > Date.parse(tombs.get(key).deleted_at)) tombs.set(key, row)
    }
    const tombstone = (type, id) => {
      const key = type + ':' + id
      if (!tombs.has(key)) tombs.set(key, { entity_type: type, entity_id: id, deleted_at: now })
    }
    function combine(table, select) {
      const maps = sources[table] = [base, local, remote].map(db => readTable(db, table))
      const rows = tables[table] = new Map()
      for (const id of union(...maps)) {
        const row = select(id, ...maps.map(m => m.get(id)))
        if (row) rows.set(id, row)
      }
    }

    combine('snapshots', (id, b, l, r) => {
      if (b && (!l || !r)) tombstone('snapshot', id)
      if (!tombs.has('snapshot:' + id)) return l || r
    })

    const copies = []
    for (const [table, type] of Object.entries(types)) {
      combine(table, (id, b, l, r) => {
        const key = type + ':' + id
        const bh = canonicalHash(b), lh = canonicalHash(l), rh = canonicalHash(r)
        if (!l || !r) {
          const row = l || r
          if (b && (!row || canonicalHash(row) === bh)) {
            tombstone(type, id)
            return
          }
          if (!b && Date.parse(tombs.get(key)?.deleted_at) > Date.parse(row.updated_at)) return
          tombs.delete(key)
          return row
        }
        tombs.delete(key)
        if (lh === rh) return newer(l, r)
        if (lh === bh) return r
        if (rh === bh) return l
        const winner = newer(l, r)
        if (!['chapters', 'notes'].includes(table) || l.content === r.content) return winner

        // A reorder or rename on one side must not discard text edited on the other.
        let text
        if (b && l.content === b.content) text = r
        if (b && r.content === b.content) text = l
        if (!b && (!l.content || !r.content)) text = l.content ? l : r
        if (text) {
          const combined = { ...winner, content: text.content }
          if (table === 'chapters') combined.word_count = text.word_count
          if (b) for (const field of ['title', 'volume_id', 'sort_order', 'folder', 'notes', 'status', 'tags']) {
            if (field in b && l[field] === b[field]) combined[field] = r[field]
            if (field in b && r[field] === b[field]) combined[field] = l[field]
          }
          return combined
        }
        const loser = winner === l ? r : l
        stats.conflicts++
        if (table === 'chapters') {
          const sid = 'snap_conflict_' + digest(id + ':' + loser.updated_at + ':' + loser.content)
          if (!tombs.has('snapshot:' + sid) && !tables.snapshots.has(sid)) tables.snapshots.set(sid, {
            id: sid, chapter_id: id, title: loser.title, content: loser.content || '',
            word_count: (loser.content || '').replace(/\s+/g, '').length,
            reason: '多端同步衝突自動備份 (' + (loser === r ? '雲端版' : '本機版') + ')',
            created_at: loser.updated_at || now
          })
        } else {
          copies.push({ ...loser, id: 'note_conflict_' + digest(id + ':' + loser.content), title: loser.title + ' (同步衝突複本)' })
        }
        return winner
      })
    }
    for (const copy of copies) {
      if (!tables.notes.has(copy.id) && !tombs.has('note:' + copy.id)) tables.notes.set(copy.id, copy)
    }

    combine('daily_stats', (_, b, l, r) => {
      const result = { ...(l || r || b), updated_at: now }
      for (const field of ['words_added', 'duration_seconds']) {
        const start = b?.[field] || 0
        const left = l?.[field] ?? start, right = r?.[field] ?? start
        result[field] = base ? Math.max(0, left + right - start) : Math.max(left, right)
      }
      return result
    })
    combine('settings', (key, b, l, r) => {
      if (key === 'prefs') return { key, value: mergePrefs(b?.value, l?.value, r?.value) }
      return l?.value === b?.value ? r : l
    })

    function restore(table, id, fallback) {
      if (tables[table].has(id)) return
      const [b, l, r] = sources[table]
      tables[table].set(id, l.get(id) || r.get(id) || b.get(id) || { id, created_at: now, updated_at: now, ...fallback })
      tombs.delete(types[table] + ':' + id)
    }
    for (const ch of tables.chapters.values()) {
      restore('volumes', ch.volume_id, { title: '復原分卷', book_id: ch.book_id, sort_order: 0 })
    }
    for (const table of ['chapters', 'volumes', 'lore_items', 'mindmaps']) {
      for (const row of tables[table].values()) {
        restore('books', row.book_id, { title: '已復原作品', author: '我', cover_color: '#2f6f5e', target_words: 100000 })
      }
    }
    for (const [id, row] of tables.snapshots) if (!tables.chapters.has(row.chapter_id)) tables.snapshots.delete(id)
    for (const [id, row] of tables.daily_stats) if (!tables.books.has(row.book_id)) tables.daily_stats.delete(id)

    out.run('BEGIN')
    for (const [table, rows] of Object.entries(tables)) {
      const columns = out.exec('PRAGMA table_info(' + table + ')')[0].values.map(col => col[1])
      const groups = new Map()
      try {
        for (const row of rows.values()) {
          const fields = columns.filter(c => Object.hasOwn(row, c))
          const list = fields.join(',')
          if (!groups.has(list)) groups.set(list, out.prepare('INSERT INTO ' + table + ' (' + list + ') VALUES (' + fields.map(() => '?') + ')'))
          groups.get(list).run(fields.map(c => row[c]))
        }
      } finally { for (const stmt of groups.values()) stmt.free() }
    }
    out.run('COMMIT')
    return { mergedBuffer: toBytes(out.export()), stats }
  } finally { for (const db of opened) db.close() }
}

const api = { mergeDatabases, createSchema, normalizeSqliteBuffer, sha1Hex }
if (typeof module !== 'undefined' && module.exports) module.exports = api
else globalThis.__VEGA_CORE__ = Object.assign(globalThis.__VEGA_CORE__ || {}, api)
})()
