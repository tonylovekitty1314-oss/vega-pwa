;(() => {
'use strict'
const commonJS = typeof module !== 'undefined' && module.exports
const { normalizeSqliteBuffer } = commonJS ? require('./dbMerge.cjs') : globalThis.__VEGA_CORE__
const asUint8 = buf => ArrayBuffer.isView(buf)
  ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : new Uint8Array(buf)

function defaultUid(prefix = 'id') {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(4))
  const hex = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('')
  return prefix + '_' + Date.now().toString(36) + '_' + hex
}

function nowISO() {
  return new Date().toISOString()
}

function todayStr() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function countWords(text) {
  if (!text) return 0
  // 統計有效文字（排除空白換行，對中文寫作最準確）
  const cleaned = text.replace(/\s+/g, '')
  return cleaned.length
}

function validateDbBufferWithSql(SQL, buf) {
  const candidate = new SQL.Database(new Uint8Array(asUint8(normalizeSqliteBuffer(buf))).slice())
  try {
    candidate.run('PRAGMA journal_mode=DELETE;')
    const checks = candidate.exec('PRAGMA integrity_check')[0]?.values
    const tables = candidate.exec("SELECT name FROM sqlite_master WHERE type='table'")[0]?.values.flat() || []
    if (checks?.length !== 1 || checks[0][0] !== 'ok' || !['books','chapters','volumes'].every(t => tables.includes(t))) throw new Error('Invalid writer database')
  } finally { candidate.close() }
}

function isUntouchedSeedDatabaseWithSql(SQL, activeDb, buf = null) {
  const source = buf ? new SQL.Database(new Uint8Array(asUint8(normalizeSqliteBuffer(buf))).slice()) : activeDb
  try {
    const count = query => source.exec('SELECT count(*) FROM ' + query)[0].values[0][0]
    return count('books') === 1 && count("books WHERE title='墨境啟航（範例作品）' AND created_at=updated_at") === 1 &&
      count('chapters') === 2 && count('chapters WHERE created_at<>updated_at') === 0 &&
      count('notes') <= 2 && count('notes WHERE created_at<>updated_at') === 0 &&
      count('volumes') === 1 && !count('volumes WHERE created_at<>updated_at') &&
      count('lore_items') === 2 && !count('lore_items WHERE created_at<>updated_at') &&
      count('mindmaps') === 1 && !count('mindmaps WHERE updated_at<>(SELECT created_at FROM books)') &&
      count('snapshots') === 1 &&
      (!count("sqlite_master WHERE name='sync_tombstones'") || !count('sync_tombstones'))
  } finally { if (buf) source.close() }
}

function createDbCore({ getDb, scheduleSave = () => {}, uid = defaultUid }) {
function queryAll(sql, params = []) {
  const stmt = getDb().prepare(sql)
  try {
  stmt.bind(params)
  const rows = []
  while (stmt.step()) {
    rows.push(stmt.getAsObject())
  }
  return rows
  } finally { stmt.free() }
}

function queryOne(sql, params = []) {
  const rows = queryAll(sql, params)
  return rows.length > 0 ? rows[0] : null
}

function runSql(sql, params = []) {
  getDb().run(sql, params)
  scheduleSave()
}

function seedWelcomeBook() {
  const now = nowISO()
  const bookId = uid('book')
  const volId = uid('vol')
  const ch1Id = uid('ch')
  const ch2Id = uid('ch')

  getDb().run(
    `INSERT INTO books (id, title, subtitle, author, cover_color, description, target_words, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      bookId,
      '墨境啟航（範例作品）',
      '私人離線寫作工作站快速指南',
      '作者',
      '#2f6f5e',
      '這是一本自動建立的範例作品，幫助你快速體驗分卷章節、Markdown／純文字雙模式、設定集、心智圖、版本比對、小黑屋鎖定與 AI 創作副駕。你可以隨時刪除或直接開新書！',
      100000,
      now,
      now
    ]
  )

  getDb().run(
    `INSERT INTO volumes (id, book_id, title, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
    [volId, bookId, '第一卷 初入墨境', 0, now, now]
  )

  const sampleContent1 = `　　歡迎來到你的私人離線「作家助手」！

　　這套工具參考桌面版作家助手的底層架構（Electron + Vue 3 + 本地 SQLite），移除了所有廣告、帳號綁定與雲端強制同步，讓你的每一行文字都 100% 掌握在自己本機硬碟裡。

　　你可以立即體驗以下核心功能：
　　一、雙模式極客寫作：頂部工具列可隨時切換「純文字碼字」與「Markdown 即時預覽」，支援一鍵首行縮排、自動排版、打字機居中與四套護眼主題（護眼豆沙綠／深夜暗黑／溫潤羊皮紙／極簡純白）。
　　二、大綱心智圖與設定集：左側可切換「設定集（人物／世界觀／勢力／道具）」與「大綱心智圖」，寫作時也能在右側開出設定抽屜隨時查閱。
　　三、歷史快照與 Diff 比對：自動與手動建立章節快照，紅綠高亮顯示每個字的增刪差異，一鍵還原不怕寫壞。
　　四、小黑屋鎖定模式：設定目標字數或時間，進入全螢幕無干擾寫作。
　　五、AI 創作副駕（Codex／Antigravity／自訂 API）：點開右側 AI 面板，可直接帶入當前章節與人物設定，呼叫本機 Codex CLI、同步至 Antigravity 工作區，或接入 OpenAI／Gemini API 協助續寫、潤色與檢查伏筆。`

  getDb().run(
    `INSERT INTO chapters (id, book_id, volume_id, title, content, word_count, sort_order, status, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [ch1Id, bookId, volId, '第一章 歡迎來到私人寫作空間', sampleContent1, countWords(sampleContent1), 0, 'draft', '本章重點：介紹工作站核心操作。', now, now]
  )

  const sampleContent2 = `　　夜色如墨，書桌上的檯燈投下一圈溫暖的光暈。

　　林硯敲下最後一個句號，看著螢幕右下角跳動的字數統計，嘴角微微揚起。從今天開始，這部只屬於自己的長篇故事，終於有了最安靜、最趁手的筆與紙。`

  getDb().run(
    `INSERT INTO chapters (id, book_id, volume_id, title, content, word_count, sort_order, status, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [ch2Id, bookId, volId, '第二章 故事的起點', sampleContent2, countWords(sampleContent2), 1, 'draft', '埋下主角與「墨境」的伏筆。', now, now]
  )

  getDb().run(
    `INSERT INTO snapshots (id, chapter_id, title, content, word_count, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [uid('snap'), ch1Id, '第一章 歡迎來到私人寫作空間', sampleContent1, countWords(sampleContent1), '初始版本', now]
  )

  getDb().run(
    `INSERT INTO lore_items (id, book_id, category, name, aliases, summary, details, tags, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      uid('lore'),
      bookId,
      'character',
      '林硯',
      '阿硯、墨客',
      '熱愛寫作的獨立創作者，心思細膩、偏好深夜靈感爆發。',
      '【外貌】黑框眼鏡，常穿深灰針織衫。\n【性格】冷靜理智，但對故事細節極度執著。\n【目標】完成一部百萬字級的奇幻長篇。',
      '主角,創作者',
      0,
      now,
      now
    ]
  )

  getDb().run(
    `INSERT INTO lore_items (id, book_id, category, name, aliases, summary, details, tags, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      uid('lore'),
      bookId,
      'world',
      '墨境',
      '文字世界',
      '由作者筆下文字構築而成的精神疆域，每一個設定都會在其中化為真實。',
      '【規則】越清晰的設定與伏筆，墨境的結構就越穩固；若出現邏輯漏洞，世界邊緣會產生「白霧」。',
      '世界觀,核心設定',
      1,
      now,
      now
    ]
  )

  const defaultMindmap = {
    id: 'root',
    text: '墨境啟航（故事總綱）',
    color: '#2f6f5e',
    collapsed: false,
    children: [
      {
        id: 'n_1',
        text: '第一卷：初入墨境',
        color: '#3b82f6',
        collapsed: false,
        children: [
          { id: 'n_1_1', text: '開篇：深夜起筆，意外發現文字具現', color: '#64748b', collapsed: false, children: [] },
          { id: 'n_1_2', text: '轉折：設定衝突引發白霧侵蝕', color: '#64748b', collapsed: false, children: [] }
        ]
      },
      {
        id: 'n_2',
        text: '核心角色關係',
        color: '#d97706',
        collapsed: false,
        children: [
          { id: 'n_2_1', text: '林硯（主角／締造者）', color: '#64748b', collapsed: false, children: [] },
          { id: 'n_2_2', text: '守卷人（神秘引路者）', color: '#64748b', collapsed: false, children: [] }
        ]
      },
      {
        id: 'n_3',
        text: '長線伏筆清單',
        color: '#8b5cf6',
        collapsed: false,
        children: [
          { id: 'n_3_1', text: '被刪除的廢稿去了哪裡？', color: '#64748b', collapsed: false, children: [] }
        ]
      }
    ]
  }

  getDb().run(
    `INSERT INTO mindmaps (id, book_id, title, data_json, updated_at) VALUES (?, ?, ?, ?, ?)`,
    [uid('mm'), bookId, '主線大綱心智圖', JSON.stringify(defaultMindmap), now]
  )

  getDb().run(
    `INSERT INTO daily_stats (date, book_id, words_added, duration_seconds, updated_at) VALUES (?, ?, ?, ?, ?)`,
    [todayStr(), bookId, countWords(sampleContent1) + countWords(sampleContent2), 300, now]
  )
}

// ===== Books =====
function listBooks() {
  const books = queryAll('SELECT * FROM books ORDER BY updated_at DESC')
  return books.map((b) => {
    const stat = queryOne(
      'SELECT COUNT(*) as chapter_count, COALESCE(SUM(word_count), 0) as total_words FROM chapters WHERE book_id = ?',
      [b.id]
    )
    return {
      ...b,
      chapter_count: stat ? stat.chapter_count : 0,
      total_words: stat ? stat.total_words : 0
    }
  })
}

function createBook(payload) {
  const now = nowISO()
  const id = uid('book')
  const title = (payload.title || '未命名新書').trim()
  runSql(
    `INSERT INTO books (id, title, subtitle, author, cover_color, description, target_words, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      title,
      payload.subtitle || '',
      payload.author || '我',
      payload.cover_color || '#2f6f5e',
      payload.description || '',
      Number(payload.target_words) || 100000,
      now,
      now
    ]
  )
  // 自動建立第一卷與第一章
  const volId = uid('vol')
  runSql(
    `INSERT INTO volumes (id, book_id, title, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
    [volId, id, '第一卷 正文', 0, now, now]
  )
  const chId = uid('ch')
  runSql(
    `INSERT INTO chapters (id, book_id, volume_id, title, content, word_count, sort_order, status, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [chId, id, volId, '第一章 序幕', '', 0, 0, 'draft', '', now, now]
  )
  // 自動建立預設心智圖
  const mm = {
    id: 'root',
    text: title,
    color: payload.cover_color || '#2f6f5e',
    collapsed: false,
    children: [
      { id: uid('n'), text: '第一卷大綱', color: '#3b82f6', collapsed: false, children: [] },
      { id: uid('n'), text: '主要人物', color: '#d97706', collapsed: false, children: [] }
    ]
  }
  runSql(
    `INSERT INTO mindmaps (id, book_id, title, data_json, updated_at) VALUES (?, ?, ?, ?, ?)`,
    [uid('mm'), id, '主線大綱心智圖', JSON.stringify(mm), now]
  )
  return queryOne('SELECT * FROM books WHERE id = ?', [id])
}

function updateBook(id, payload) {
  const now = nowISO()
  runSql(
    `UPDATE books SET title = ?, subtitle = ?, author = ?, cover_color = ?, description = ?, target_words = ?, updated_at = ? WHERE id = ?`,
    [
      payload.title,
      payload.subtitle || '',
      payload.author || '我',
      payload.cover_color || '#2f6f5e',
      payload.description || '',
      Number(payload.target_words) || 100000,
      now,
      id
    ]
  )
  return queryOne('SELECT * FROM books WHERE id = ?', [id])
}

function transaction(work) {
  getDb().run('BEGIN')
  try {
    const result = work()
    getDb().run('COMMIT')
    scheduleSave()
    return result
  } catch (err) { getDb().run('ROLLBACK'); throw err }
}

function recordTombstone(type, id, deletedAt = nowISO()) {
  getDb().run('INSERT OR REPLACE INTO sync_tombstones VALUES (?, ?, ?)', [type, id, deletedAt])
}

function removeEntity(table, type, id) {
  recordTombstone(type, id)
  getDb().run('DELETE FROM ' + table + ' WHERE id = ?', [id])
  return { ok: true }
}

function removeChildren(table, type, field, parentId) {
  const where = ' WHERE ' + field + ' = ?'
  getDb().run('INSERT OR REPLACE INTO sync_tombstones SELECT ?, id, ? FROM ' + table + where, [type, nowISO(), parentId])
  getDb().run('DELETE FROM ' + table + where, [parentId])
}

function removeChapters(field, id) {
  for (const ch of queryAll('SELECT id FROM chapters WHERE ' + field + ' = ?', [id])) {
    removeChildren('snapshots', 'snapshot', 'chapter_id', ch.id)
  }
  removeChildren('chapters', 'chapter', field, id)
}

function deleteBook(id) {
  return transaction(() => {
    removeChapters('book_id', id)
    removeChildren('volumes', 'volume', 'book_id', id)
    removeChildren('lore_items', 'lore', 'book_id', id)
    removeChildren('mindmaps', 'mindmap', 'book_id', id)
    getDb().run('DELETE FROM daily_stats WHERE book_id = ?', [id])
    return removeEntity('books', 'book', id)
  })
}

// ===== Volumes & Chapters =====
function getBookTree(bookId) {
  const volumes = queryAll('SELECT * FROM volumes WHERE book_id = ? ORDER BY sort_order ASC, created_at ASC', [bookId])
  const chapters = queryAll(
    'SELECT id, book_id, volume_id, title, word_count, sort_order, status, notes, created_at, updated_at FROM chapters WHERE book_id = ? ORDER BY sort_order ASC, created_at ASC',
    [bookId]
  )
  return { volumes, chapters }
}

function createVolume(bookId, title) {
  const now = nowISO()
  const maxRow = queryOne('SELECT COALESCE(MAX(sort_order), -1) as m FROM volumes WHERE book_id = ?', [bookId])
  const id = uid('vol')
  runSql(
    `INSERT INTO volumes (id, book_id, title, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
    [id, bookId, title || '新分卷', (maxRow ? maxRow.m : -1) + 1, now, now]
  )
  return queryOne('SELECT * FROM volumes WHERE id = ?', [id])
}

function updateVolume(id, payload) {
  runSql('UPDATE volumes SET title = ?, updated_at = ? WHERE id = ?', [payload.title, nowISO(), id])
  return queryOne('SELECT * FROM volumes WHERE id = ?', [id])
}

function deleteVolume(id) {
  return transaction(() => {
    removeChapters('volume_id', id)
    return removeEntity('volumes', 'volume', id)
  })
}

function getChapter(id, { metadataOnly = false } = {}) {
  if (metadataOnly) return queryOne('SELECT book_id, title FROM chapters WHERE id = ?', [id])
  return queryOne('SELECT * FROM chapters WHERE id = ?', [id])
}

function createChaptersBatch(bookId, volumeId, items) {
  return transaction(() => {
    if (!queryOne('SELECT id FROM volumes WHERE id = ? AND book_id = ?', [volumeId, bookId])) throw new Error('分卷不屬於指定作品')
    const now = nowISO()
    let order = queryOne('SELECT COALESCE(MAX(sort_order), -1) AS m FROM chapters WHERE volume_id = ?', [volumeId]).m
    const ids = []
    for (const { title, content } of items) {
      if (typeof title !== 'string' || typeof content !== 'string') throw new Error('章節格式錯誤')
      const id = uid('ch')
      getDb().run(`INSERT INTO chapters (id, book_id, volume_id, title, content, word_count, sort_order, status, notes, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, bookId, volumeId, title || '新章節', content, countWords(content), ++order, 'draft', '', now, now])
      ids.push(id)
    }
    getDb().run('UPDATE books SET updated_at = ? WHERE id = ?', [now, bookId])
    return ids
  })
}

function createChapter(bookId, volumeId, title, content = '') {
  const now = nowISO()
  const maxRow = queryOne('SELECT COALESCE(MAX(sort_order), -1) as m FROM chapters WHERE volume_id = ?', [volumeId])
  const id = uid('ch')
  const wc = countWords(content)
  runSql(
    `INSERT INTO chapters (id, book_id, volume_id, title, content, word_count, sort_order, status, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, bookId, volumeId, title || '新章節', content, wc, (maxRow ? maxRow.m : -1) + 1, 'draft', '', now, now]
  )
  runSql('UPDATE books SET updated_at = ? WHERE id = ?', [now, bookId])
  return queryOne('SELECT * FROM chapters WHERE id = ?', [id])
}

function updateChapter(id, payload) {
  const old = queryOne('SELECT * FROM chapters WHERE id = ?', [id])
  if (!old) return null
  const now = nowISO()
  const title = payload.title !== undefined ? payload.title : old.title
  const content = payload.content !== undefined ? payload.content : old.content
  const notes = payload.notes !== undefined ? payload.notes : old.notes
  const status = payload.status !== undefined ? payload.status : old.status
  const volumeId = payload.volume_id !== undefined ? payload.volume_id : old.volume_id
  const wc = countWords(content)
  const delta = wc - (old.word_count || 0)

  runSql(
    `UPDATE chapters SET title = ?, content = ?, word_count = ?, notes = ?, status = ?, volume_id = ?, updated_at = ? WHERE id = ?`,
    [title, content, wc, notes, status, volumeId, now, id]
  )
  runSql('UPDATE books SET updated_at = ? WHERE id = ?', [now, old.book_id])

  if (delta !== 0) {
    recordDailyDelta(old.book_id, delta, 0)
  }
  return queryOne('SELECT * FROM chapters WHERE id = ?', [id])
}

function deleteChapter(id) {
  return transaction(() => {
    removeChildren('snapshots', 'snapshot', 'chapter_id', id)
    return removeEntity('chapters', 'chapter', id)
  })
}

function reorderChapters(volumeId, orderedIds) {
  return transaction(() => {
    const now = nowISO()
    orderedIds.forEach((id, idx) => {
      const ch = queryOne('SELECT book_id, volume_id, sort_order FROM chapters WHERE id=?', [id])
      if (!ch || (ch.volume_id === volumeId && ch.sort_order === idx)) return
      getDb().run('UPDATE chapters SET volume_id=?, sort_order=?, updated_at=? WHERE id=?', [volumeId, idx, now, id])
      getDb().run('UPDATE books SET updated_at=? WHERE id=?', [now, ch.book_id])
    })
    return { ok: true }
  })
}

function reorderVolumes(orderedIds) {
  return transaction(() => {
    const now = nowISO()
    orderedIds.forEach((id, idx) => {
      getDb().run('UPDATE volumes SET sort_order=?, updated_at=? WHERE id=? AND sort_order IS NOT ?', [idx, now, id, idx])
    })
    return { ok: true }
  })
}

// ===== Snapshots =====
function listSnapshots(chapterId) {
  return queryAll('SELECT * FROM snapshots WHERE chapter_id = ? ORDER BY created_at DESC LIMIT 60', [chapterId])
}

function createSnapshot(chapterId, reason = '手動快照') {
  const ch = queryOne('SELECT * FROM chapters WHERE id = ?', [chapterId])
  if (!ch) return null
  const id = uid('snap')
  const now = nowISO()
  runSql(
    `INSERT INTO snapshots (id, chapter_id, title, content, word_count, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, chapterId, ch.title, ch.content, ch.word_count, reason, now]
  )
  return queryOne('SELECT * FROM snapshots WHERE id = ?', [id])
}

function deleteSnapshot(id) {
  return transaction(() => removeEntity('snapshots', 'snapshot', id))
}

// ===== Lore Items (設定集) =====
function listLore(bookId) {
  return queryAll('SELECT * FROM lore_items WHERE book_id = ? ORDER BY sort_order ASC, updated_at DESC', [bookId])
}

function saveLore(payload) {
  const now = nowISO()
  if (payload.id) {
    runSql(
      `UPDATE lore_items SET category = ?, name = ?, aliases = ?, summary = ?, details = ?, tags = ?, updated_at = ? WHERE id = ?`,
      [
        payload.category || 'character',
        payload.name || '未命名設定',
        payload.aliases || '',
        payload.summary || '',
        payload.details || '',
        payload.tags || '',
        now,
        payload.id
      ]
    )
    return queryOne('SELECT * FROM lore_items WHERE id = ?', [payload.id])
  } else {
    const id = uid('lore')
    runSql(
      `INSERT INTO lore_items (id, book_id, category, name, aliases, summary, details, tags, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        payload.book_id,
        payload.category || 'character',
        payload.name || '未命名設定',
        payload.aliases || '',
        payload.summary || '',
        payload.details || '',
        payload.tags || '',
        0,
        now,
        now
      ]
    )
    return queryOne('SELECT * FROM lore_items WHERE id = ?', [id])
  }
}

function deleteLore(id) {
  return transaction(() => removeEntity('lore_items', 'lore', id))
}

// ===== Mindmaps =====
function getMindmap(bookId, { create = true } = {}) {
  let row = queryOne('SELECT * FROM mindmaps WHERE book_id = ? ORDER BY updated_at DESC LIMIT 1', [bookId])
  if (!row && !create) return null
  if (!row) {
    const book = queryOne('SELECT title, cover_color FROM books WHERE id = ?', [bookId])
    const now = nowISO()
    const id = uid('mm')
    const data = {
      id: 'root',
      text: book ? book.title : '作品總綱',
      color: (book && book.cover_color) || '#2f6f5e',
      collapsed: false,
      children: []
    }
    runSql('INSERT INTO mindmaps (id, book_id, title, data_json, updated_at) VALUES (?, ?, ?, ?, ?)', [
      id,
      bookId,
      '主線大綱心智圖',
      JSON.stringify(data),
      now
    ])
    row = queryOne('SELECT * FROM mindmaps WHERE id = ?', [id])
  }
  return { ...row, data: JSON.parse(row.data_json) }
}

function saveMindmap(id, data) {
  const now = nowISO()
  runSql('UPDATE mindmaps SET data_json = ?, updated_at = ? WHERE id = ?', [JSON.stringify(data), now, id])
  return { ok: true, updated_at: now }
}

// ===== Daily Stats =====
function recordDailyDelta(bookId, wordsDelta, secondsDelta = 0) {
  const date = todayStr()
  const now = nowISO()
  const row = queryOne('SELECT * FROM daily_stats WHERE date = ? AND book_id = ?', [date, bookId])
  if (row) {
    const newWords = Math.max(0, (row.words_added || 0) + wordsDelta)
    const newSec = Math.max(0, (row.duration_seconds || 0) + secondsDelta)
    runSql(
      'UPDATE daily_stats SET words_added = ?, duration_seconds = ?, updated_at = ? WHERE date = ? AND book_id = ?',
      [newWords, newSec, now, date, bookId]
    )
  } else {
    runSql(
      'INSERT INTO daily_stats (date, book_id, words_added, duration_seconds, updated_at) VALUES (?, ?, ?, ?, ?)',
      [date, bookId, Math.max(0, wordsDelta), Math.max(0, secondsDelta), now]
    )
  }
}

function getStats(bookId = null, days = 14) {
  const rows = bookId
    ? queryAll('SELECT date, SUM(words_added) as words, SUM(duration_seconds) as seconds FROM daily_stats WHERE book_id = ? GROUP BY date ORDER BY date DESC LIMIT ?', [bookId, days])
    : queryAll('SELECT date, SUM(words_added) as words, SUM(duration_seconds) as seconds FROM daily_stats GROUP BY date ORDER BY date DESC LIMIT ?', [days])

  const allTime = bookId
    ? queryOne('SELECT COALESCE(SUM(word_count), 0) as total_words, COUNT(*) as total_chapters FROM chapters WHERE book_id = ?', [bookId])
    : queryOne('SELECT COALESCE(SUM(word_count), 0) as total_words, COUNT(*) as total_chapters FROM chapters')

  const today = todayStr()
  const todayRow = rows.find((r) => r.date === today) || { words: 0, seconds: 0 }

  // 計算連續碼字天數
  const allDates = queryAll('SELECT DISTINCT date FROM daily_stats WHERE words_added > 0 AND (? IS NULL OR book_id = ?) ORDER BY date DESC', [bookId, bookId]).map((r) => r.date)
  let streak = 0
  let cursor = new Date()
  for (let i = 0; i < 365; i++) {
    const y = cursor.getFullYear()
    const m = String(cursor.getMonth() + 1).padStart(2, '0')
    const d = String(cursor.getDate()).padStart(2, '0')
    const key = `${y}-${m}-${d}`
    if (allDates.includes(key)) {
      streak++
      cursor.setDate(cursor.getDate() - 1)
    } else if (i === 0) {
      // 今天還沒開始寫，檢查昨天
      cursor.setDate(cursor.getDate() - 1)
    } else {
      break
    }
  }

  return {
    daily: rows.reverse(),
    todayWords: todayRow.words || 0,
    todaySeconds: todayRow.seconds || 0,
    totalWords: allTime ? allTime.total_words : 0,
    totalChapters: allTime ? allTime.total_chapters : 0,
    streak
  }
}

function seedWelcomeNotes() {
  const now = nowISO()
  const today = todayStr()

  const guideNote = `# 雙向連結筆記本指南

歡迎使用內建的 **Obsidian 風格知識庫**！在這裡，寫作與筆記完全打通：

- 在任何筆記或小說章節中輸入 \`[[\`，即可快速連結人物、世界觀設定或其他筆記，例如 [[林硯]]、[[墨境]]。
- 使用 \`#標籤\`（例如 #靈感 #世界觀 #寫作技巧）為碎片想法分類，隨時在左側依標籤篩選。
- 點擊左側導覽列的「**圖譜**」，即可像 Obsidian Graph View 一樣以星系圖視覺化所有章節、設定與筆記之間的關聯！
- 支援一鍵 **匯入／匯出本機 Obsidian Vault**，讓你的 \`.md\` 知識庫與小說無縫雙向同步。

> [!tip] 快捷鍵提示
> 按下 \`Ctrl + P\` 可隨時開啟全域指令面板，極速跳轉任何章節、筆記、設定或喚出內建終端機（Finesse Term）。`

  getDb().run(
    `INSERT INTO notes (id, folder, title, content, tags, is_pinned, is_daily, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [uid('note'), '知識庫指南', '雙向連結筆記本指南', guideNote, '指南,靈感,Obsidian', 1, 0, now, now]
  )

  const dailyNote = `# ${today} 每日筆記

## 今日靈感碎片
- 思考 [[林硯]] 第一次踏入 [[墨境]] 時的感官描寫：墨香、紙頁翻動聲、微光。
- 參考 [[雙向連結筆記本指南]] 整理長線伏筆。

## 待辦清單
- [ ] 完成今日碼字目標
- [ ] 補充反派角色設定卡

#每日筆記 #靈感`

  getDb().run(
    `INSERT INTO notes (id, folder, title, content, tags, is_pinned, is_daily, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [uid('note'), '每日筆記', today, dailyNote, '每日筆記,靈感', 0, 1, now, now]
  )
}

// ===== Notes (Obsidian 風格筆記本) =====
function listNotes({ excerpts = false } = {}) {
  if (excerpts) return queryAll('SELECT title, tags, substr(content, 1, 256) AS content FROM notes ORDER BY is_pinned DESC, updated_at DESC')
  return queryAll('SELECT * FROM notes ORDER BY is_pinned DESC, updated_at DESC')
}

function getNote(id) {
  return queryOne('SELECT * FROM notes WHERE id = ?', [id])
}

function saveNote(payload) {
  const now = nowISO()
  const content = payload.content || ''
  // 自動從內文萃取 #標籤 合併至 tags
  const extracted = (content.match(/(?:^|\s)#([\u4e00-\u9fa5A-Za-z0-9_\-/]+)/g) || []).map((t) => t.trim().slice(1))
  const manual = (payload.tags || '').split(/[,，]/).map((t) => t.trim()).filter(Boolean)
  const previous = payload.id && getNote(payload.id)
  if (previous && previous.tags === payload.tags) {
    const oldInline = new Set((previous.content.match(/(?:^|\s)#[\p{L}\p{N}_/-]+/gu) || []).map(v => v.trim().slice(1)))
    for (let i = manual.length - 1; i >= 0; i--) if (oldInline.has(manual[i])) manual.splice(i,1)
  }
  const mergedTags = Array.from(new Set([...manual, ...extracted])).join(',')

  if (payload.id) {
    runSql(
      `UPDATE notes SET folder = ?, title = ?, content = ?, tags = ?, is_pinned = ?, updated_at = ? WHERE id = ?`,
      [
        payload.folder || '靈感筆記',
        payload.title || '未命名筆記',
        content,
        mergedTags,
        payload.is_pinned ? 1 : 0,
        now,
        payload.id
      ]
    )
    return queryOne('SELECT * FROM notes WHERE id = ?', [payload.id])
  } else {
    const id = uid('note')
    runSql(
      `INSERT INTO notes (id, folder, title, content, tags, is_pinned, is_daily, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        payload.folder || '靈感筆記',
        payload.title || '未命名筆記',
        content,
        mergedTags,
        payload.is_pinned ? 1 : 0,
        payload.is_daily ? 1 : 0,
        now,
        now
      ]
    )
    return queryOne('SELECT * FROM notes WHERE id = ?', [id])
  }
}

function getOrCreateDailyNote() {
  const today = todayStr()
  let row = queryOne('SELECT * FROM notes WHERE title = ? AND is_daily = 1 LIMIT 1', [today])
  if (!row) {
    row = saveNote({
      folder: '每日筆記',
      title: today,
      content: `# ${today} 每日筆記\n\n## 今日靈感\n- \n\n## 寫作進度與思考\n- \n\n#每日筆記`,
      tags: '每日筆記',
      is_daily: 1
    })
  }
  return row
}

function deleteNote(id) {
  return transaction(() => removeEntity('notes', 'note', id))
}

function importNotesBatch(files) {
  return transaction(() => {
  let count = 0
  for (const f of files || []) {
    saveNote({
      folder: f.folder || 'Obsidian匯入',
      title: f.title,
      content: f.content,
      tags: f.tags || ''
    })
    count++
  }

  return { count }
  })
}

function getKnowledgeGraphData() {
  const notes = queryAll('SELECT id, title, folder, content, tags FROM notes')
  const chapters = queryAll('SELECT id, book_id, title, content FROM chapters')
  const lore = queryAll('SELECT id, book_id, name, aliases, summary, details, category FROM lore_items')
  return { notes, chapters, lore }
}

function findBacklinks(targetTitle, excludeNoteId = '') {
  const t = (targetTitle || '').trim()
  if (!t) return []
  const names = new Set([t.toLowerCase()])
  for (const item of queryAll('SELECT name, aliases FROM lore_items')) {
    const group = [item.name, ...(item.aliases || '').split(/[,，、|]/)].map(v => v.trim().toLowerCase()).filter(Boolean)
    if (group.includes(t.toLowerCase())) group.forEach(v => names.add(v))
  }
  const result = []
  for (const [table,type] of [['notes','note'],['chapters','chapter']]) {
    const patterns = [...names].map(n => '%[[' + n.replace(/[\\%_]/g, '\\$&') + '%')
    const where = patterns.map(() => "content LIKE ? ESCAPE '\\'").join(' OR ')
    const rows = queryAll('SELECT id,title,content' + (type === 'chapter' ? ',book_id' : '') + ' FROM ' + table + ' WHERE ' + where, patterns)
    for (const {content,...row} of rows) {
      if (type === 'note' && row.id === excludeNoteId) continue
      if ([...content.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].some(m => names.has(m[1].trim().toLowerCase()))) result.push({...row,type})
    }
  }
  return result.sort((a,b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}

// ===== Settings =====
function getAllSettings() {
  const rows = queryAll('SELECT key, value FROM settings')
  const res = {}
  for (const r of rows) {
    try {
      res[r.key] = JSON.parse(r.value)
    } catch {
      res[r.key] = r.value
    }
  }
  return res
}

function setSetting(key, value) {
  runSql('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, JSON.stringify(value)])
  return { ok: true }
}

// ===== Full Export / Import for Backup =====
function exportBookFullData(bookId) {
  const book = queryOne('SELECT * FROM books WHERE id = ?', [bookId])
  if (!book) return null
  const volumes = queryAll('SELECT * FROM volumes WHERE book_id = ? ORDER BY sort_order ASC', [bookId])
  const chapters = queryAll('SELECT * FROM chapters WHERE book_id = ? ORDER BY sort_order ASC', [bookId])
  const lore = queryAll('SELECT * FROM lore_items WHERE book_id = ? ORDER BY sort_order ASC', [bookId])
  const mindmaps = queryAll('SELECT * FROM mindmaps WHERE book_id = ?', [bookId])
  return { version: 1, exportedAt: nowISO(), book, volumes, chapters, lore, mindmaps }
}

function importBookFullData(backup) {
  return transaction(() => {
  if (!backup || !backup.book) throw new Error('無效的備份檔格式')
  const now = nowISO()
  const newBookId = uid('book')
  const b = backup.book
  runSql(
    `INSERT INTO books (id, title, subtitle, author, cover_color, description, target_words, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [newBookId, `${b.title} (匯入)`, b.subtitle || '', b.author || '我', b.cover_color || '#2f6f5e', b.description || '', b.target_words || 100000, now, now]
  )
  const volMap = {}
  for (const v of backup.volumes || []) {
    const newVolId = uid('vol')
    volMap[v.id] = newVolId
    runSql('INSERT INTO volumes (id, book_id, title, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [
      newVolId,
      newBookId,
      v.title,
      v.sort_order || 0,
      now,
      now
    ])
  }
  for (const c of backup.chapters || []) {
    const mappedVol = volMap[c.volume_id] || Object.values(volMap)[0]
    if (!mappedVol) continue
    runSql(
      `INSERT INTO chapters (id, book_id, volume_id, title, content, word_count, sort_order, status, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [uid('ch'), newBookId, mappedVol, c.title, c.content || '', countWords(c.content || ''), c.sort_order || 0, c.status || 'draft', c.notes || '', now, now]
    )
  }
  for (const l of backup.lore || []) {
    runSql(
      `INSERT INTO lore_items (id, book_id, category, name, aliases, summary, details, tags, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [uid('lore'), newBookId, l.category, l.name, l.aliases || '', l.summary || '', l.details || '', l.tags || '', l.sort_order || 0, now, now]
    )
  }
  for (const m of backup.mindmaps || []) {
    runSql('INSERT INTO mindmaps (id, book_id, title, data_json, updated_at) VALUES (?, ?, ?, ?, ?)', [
      uid('mm'),
      newBookId,
      m.title || '主線大綱心智圖',
      m.data_json,
      now
    ])
  }

  return queryOne('SELECT * FROM books WHERE id = ?', [newBookId])
  })
}

return {
  seedWelcomeBook, seedWelcomeNotes,
  listBooks,
  createBook,
  updateBook,
  deleteBook,
  getBookTree,
  createVolume,
  updateVolume,
  deleteVolume,
  getChapter,
  createChaptersBatch,
  createChapter,
  updateChapter,
  deleteChapter,
  reorderChapters,
  reorderVolumes,
  listSnapshots,
  createSnapshot,
  deleteSnapshot,
  listLore,
  saveLore,
  deleteLore,
  getMindmap,
  saveMindmap,
  recordDailyDelta,
  getStats,
  getAllSettings,
  setSetting,
  exportBookFullData,
  importBookFullData,
  listNotes,
  getNote,
  saveNote,
  getOrCreateDailyNote,
  deleteNote,
  importNotesBatch,
  getKnowledgeGraphData,
  findBacklinks
}
}

const api = { createDbCore, validateDbBufferWithSql, isUntouchedSeedDatabaseWithSql, defaultUid, nowISO, todayStr, countWords }
if (commonJS) module.exports = api
else globalThis.__VEGA_CORE__ = Object.assign(globalThis.__VEGA_CORE__ || {}, api)
})()
