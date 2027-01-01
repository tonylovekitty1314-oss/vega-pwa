;(() => {
  'use strict'
  const pwa = window.__VEGA_PWA__ ||= {}
  const core = globalThis.__VEGA_CORE__
  const MAIN = 'writer_studio.db', BASE = 'sync_base.db', JOURNAL = 'vega_pwa_wal_journal'
  let idb, SQL, db, timer, lastSavedBytes, lastBackupMs = 0, revision = 0
  const chapters = new Map(), notes = new Map()
  const dbCore = core.createDbCore({ getDb: () => db, scheduleSave })
  const report = err => window.dispatchEvent(new CustomEvent('vega:notice', {
    detail: '本機存檔失敗，請檢查可用空間並匯出備份。' + err.message
  }))

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('vega_standalone_db', 1)
      req.onupgradeneeded = () => {
        for (const name of ['files', 'kv', 'media']) req.result.createObjectStore(name)
        req.result.createObjectStore('backups', { keyPath: 'name' })
      }
      req.onerror = () => reject(req.error)
      req.onsuccess = () => resolve(req.result)
    })
  }
  function transaction(name, mode, action) {
    return new Promise((resolve, reject) => {
      const tx = idb.transaction([name], mode)
      tx.onabort = () => reject(tx.error || new Error('IndexedDB 交易中斷'))
      try {
        const req = action(tx.objectStore(name))
        tx.oncomplete = () => resolve(req?.result)
      } catch (error) { tx.abort(); reject(error) }
    })
  }
  const get = (name, k) => transaction(name, 'readonly', store => store.get(k))
  const set = (name, k, v) => transaction(name, 'readwrite', store => store.put(v, k))
  const remove = (name, k) => transaction(name, 'readwrite', store => store.delete(k))
  const exportDbBuffer = () => new Uint8Array(db.export())
  const validateDbBuffer = buf => core.validateDbBufferWithSql(SQL, buf)
  function load(buf) {
    const next = new SQL.Database(buf && new Uint8Array(core.normalizeSqliteBuffer(buf)).slice())
    try { core.createSchema(next) } catch (err) { next.close(); throw err }
    return next
  }

  async function createTimestampBackup(reason = 'auto', { force = false, data } = {}) {
    const createdAt = Math.max(Date.now(), lastBackupMs + 1)
    if (!force && createdAt - lastBackupMs < 1800000) return
    const name = 'writer_studio_' + createdAt + '_' + reason + '.db'
    lastBackupMs = createdAt
    await transaction('backups', 'readwrite', store => {
      store.put({ name, createdAt, reason, data: data || exportDbBuffer() })
      // Timestamp-prefixed keys sort chronologically without reading all 20 databases.
      const req = store.getAllKeys()
      req.onsuccess = () => {
        for (const key of req.result.slice(0, -20)) store.delete(key)
      }
    })
    return name
  }
  function scheduleSave() {
    revision++
    clearTimeout(timer)
    timer = setTimeout(() => flushSave().catch(report), 250)
  }
  function remember(kind, row) {
    if (row) (kind === 'chapter' ? chapters : notes).set(row.id, row)
  }
  function writeJournal() {
    if (!chapters.size && !notes.size) return
    try {
      localStorage.setItem(JOURNAL, JSON.stringify({
        ts: Date.now(), chapters: [...chapters.values()], notes: [...notes.values()]
      }))
    } catch (err) { report(err) }
  }

  // No await before put: pagehide may be our last synchronous event.
  async function flushSave({ immediate = false } = {}) {
    clearTimeout(timer)
    if (immediate) writeJournal()
    const journal = localStorage.getItem(JOURNAL)
    const version = revision
    const bytes = exportDbBuffer()
    await transaction('files', 'readwrite', files => {
      if (lastSavedBytes) files.put(lastSavedBytes, MAIN + '.bak')
      files.put(bytes, MAIN)
    })
    lastSavedBytes = bytes
    if (version === revision) { chapters.clear(); notes.clear() }
    if (journal && journal === localStorage.getItem(JOURNAL)) localStorage.removeItem(JOURNAL)
    if (Date.now() - lastBackupMs >= 1800000) createTimestampBackup('auto', { data: bytes }).catch(report)
    return { ok: true }
  }

  async function replaceActiveDbBuffer(buf) {
    validateDbBuffer(buf)
    const next = load(buf)
    db.close()
    db = next
    revision++
    chapters.clear()
    notes.clear()
    await flushSave()
  }

  async function init({ wasmDir = './vendor/' } = {}) {
    ;[idb, SQL] = await Promise.all([open(), window.initSqlJs({ locateFile: file => wasmDir + file })])
    const keys = await transaction('backups', 'readonly', store => store.getAllKeys())
    lastBackupMs = Number(keys.at(-1)?.split('_')[2]) || 0
    let buf = await get('files', MAIN)
    let restore = false
    if (buf) {
      try { validateDbBuffer(buf) } catch (err) {
        await createTimestampBackup('corrupt', { force: true, data: buf })
        buf = await get('files', MAIN + '.bak')
        if (!buf) throw err
        validateDbBuffer(buf)
        restore = true
      }
    }
    lastSavedBytes = buf
    db = load(buf)
    if (!buf) {
      dbCore.seedWelcomeBook()
      dbCore.seedWelcomeNotes()
    }
    let journal
    try { journal = JSON.parse(localStorage.getItem(JOURNAL) || 'null') }
    catch { console.warn('無法辨識上次離場的暫存資料，保留現有書庫。') }
    if (journal) {
      const newer = (row, old) => old && (Date.parse(row.updated_at) || journal.ts) > Date.parse(old.updated_at)
      for (const row of journal.chapters || []) {
        if (newer(row, dbCore.getChapter(row.id))) dbCore.updateChapter(row.id, row)
      }
      for (const row of journal.notes || []) {
        if (newer(row, dbCore.getNote(row.id))) dbCore.saveNote(row)
      }
    }
    if (!buf || restore || journal) await flushSave()
    return dbCore
  }
  pwa.storage = {
    init, dbCore, get SQL() { return SQL }, get revision() { return revision },
    remember, writeJournal, scheduleSave, flushSave, createTimestampBackup, exportDbBuffer,
    validateDbBuffer, replaceActiveDbBuffer,
    isUntouchedSeedDatabase: buf => core.isUntouchedSeedDatabaseWithSql(SQL, db, buf),
    getSyncBase: () => get('files', BASE), setSyncBase: buf => set('files', BASE, buf),
    clearSyncBase: () => remove('files', BASE),
    getKv: k => get('kv', k), setKv: (k,v) => set('kv', k,v),
    getMedia: k => get('media', k), setMedia: (k,v) => set('media', k,v),
    deleteMedia: k => remove('media', k)
  }
})()
