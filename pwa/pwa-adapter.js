;(() => {
  'use strict'
  if (window.writerAPI || !window.__VEGA_STANDALONE_PWA__) return
  document.documentElement.classList.add('vega-web', 'vega-standalone-pwa')
  const pwa = window.__VEGA_PWA__
  const { storage, ai, gdrive, io } = pwa
  const db = storage.dbCore
  const writer = () => document.getElementById('app')?.__vue_app__?.config.globalProperties.$pinia?._s.get('writer')
  const emit = (type, detail) => window.dispatchEvent(new CustomEvent('vega:' + type, { detail }))
  const notice = err => emit('notice', err.message || String(err))
  const api = {}, listeners = new Map()
  for (const name of ['onRequestFlush','onWinMaximized','onTermData','onTermExit','onAiChunk','onLocalAiConfigChanged']) {
    const set = new Set()
    listeners.set(name, set)
    api[name] = cb => { set.add(cb); return () => set.delete(cb) }
  }
  pwa.emit = (name, value) => {
    for (const listener of listeners.get(name)) {
      try { Promise.resolve(listener(value)).catch(notice) } catch (err) { notice(err) }
    }
  }
  let initialized = false, composing = false, pendingNote = false, emergency = false, dirtyChapter = false
  async function initPwaEngine() {
    await storage.init()
    await Promise.all([ai.init(), gdrive.init()])
    initialized = true
  }
  const ready = initPwaEngine()
  ready.catch(err => {
    const show = () => {
      const el = document.createElement('p')
      el.setAttribute('role','alert')
      el.style.cssText = 'position:fixed;inset:10% 5% auto;z-index:99999;padding:20px;background:#422;color:white'
      el.textContent = '無法開啟本機書庫，請保留網站資料並檢查瀏覽器儲存權限。' + err.message
      document.body.append(el)
    }
    if (document.body) show()
    else document.addEventListener('DOMContentLoaded', show, { once: true })
  })
  addEventListener('compositionstart', () => { composing = true }, true)
  addEventListener('compositionend', () => { composing = false }, true)
  addEventListener('input', e => {
    if (e.target.closest?.('.note-textarea,.note-meta-inputs')) pendingNote = true
  }, true)
  function canReload() {
    return !!writer() && !composing && !pendingNote && writer().saveStatus === '已儲存' &&
      !document.activeElement?.matches('input,textarea,[contenteditable=true]')
  }
  async function reload() {
    if (!canReload()) return emit('remote-update')
    await writer().reloadAfterRestore()
    emit('reloaded')
  }
  function updateChapter(id, payload) {
    if (emergency && !dirtyChapter && id === writer()?.currentChapter?.id) return db.getChapter(id)
    const row = db.updateChapter(id, payload)
    storage.remember('chapter', row)
    if (emergency) storage.writeJournal()
    return row
  }
  function saveNote(payload) {
    const row = db.saveNote(payload)
    if (row?.id === writer()?.currentNote?.id) pendingNote = false
    storage.remember('note', row)
    if (emergency) storage.writeJournal()
    return row
  }
  function emergencySave() {
    if (emergency || !initialized) return
    emergency = true
    dirtyChapter = writer()?.saveStatus === '未儲存'
    try {
      pwa.emit('onRequestFlush')
      // NotesView chains its flush through a Promise. Capture v-model values before the first microtask.
      const note = writer()?.currentNote
      const field = selector => document.querySelector(selector)?.value
      if (pendingNote && note) saveNote({
        ...note, content: field('.note-textarea') ?? note.content,
        title: field('.note-meta-inputs .title-input') ?? note.title,
        folder: field('.note-meta-inputs .folder-input') ?? note.folder
      })
    } finally {
      storage.flushSave({ immediate: true }).catch(notice)
      setTimeout(() => { emergency = false }, 0)
    }
  }
  addEventListener('pagehide', emergencySave)
  document.addEventListener('visibilitychange', () => { if (document.hidden) emergencySave() })
  window.__vegaWebBridge = {
    writer, canReload, reload, authRequired: false, pendingCount: 0, emergencySave,
    flushOutbox: async () => { await ready; return storage.flushSave() }
  }

  const wallpaper = 'custom_wallpaper'
  let wallpaperUrl
  function wallpaperInfo(saved) {
    if (wallpaperUrl) URL.revokeObjectURL(wallpaperUrl)
    wallpaperUrl = saved ? URL.createObjectURL(saved.blob) : ''
    return { url: wallpaperUrl, mediaType: saved?.mediaType || 'image', fileName: saved?.fileName }
  }
  async function bgPickImage() {
    const blob = await io.pick('.png,.jpeg,.jpg,.webp,.gif,.bmp,.mp4,.webm')
    if (!blob) return { canceled: true }
    const saved = { blob, fileName: blob.name, mediaType: /\.(webm|mp4)$/i.test(blob.name) ? 'video' : 'image', updatedAt: Date.now() }
    await storage.setMedia(wallpaper, saved)
    return { canceled: false, ...wallpaperInfo(saved) }
  }
  function openExternalUrl(url) {
    if (!/^https?:\/\//i.test(url)) throw new Error('網址格式錯誤')
    window.open(url, '_blank', 'noopener,noreferrer')
    return { ok: true }
  }
  const updates = () => ({ state: 'latest', authorized: true, auto: true, version: '1.0.3' })
  const methods = {
    getAppInfo: () => ({ version: '1.0.3', dbPath: 'IndexedDB://vega_standalone_db/writer_studio.db', userData: 'Browser IndexedDB (Local-First PWA)' }),
    updateStatus: updates, setAutoUpdate: updates, authorizeUpdates: updates,
    checkUpdates() {
      navigator.serviceWorker?.getRegistration().then(r => r?.update()).catch(console.warn)
      return updates()
    },
    openExternalUrl,
    openDataFolder() { writer()?.showToast('書庫保存在此瀏覽器，請使用匯出功能下載備份。'); return { ok: true } },
    async setDarkroomLock(locked) {
      try {
        if (locked) await document.documentElement.requestFullscreen?.()
        else await document.exitFullscreen?.()
      } catch {}
      return { ok: true, locked: !!locked }
    },
    winIsMaximized: () => false, winMinimize: () => false, winClose: () => false,
    winToggleMaximize: () => ({ maximized: false }), flushDone() {},
    bgPickImage, bgLoadSaved: async () => wallpaperInfo(await storage.getMedia(wallpaper)),
    async bgClear() { await storage.deleteMedia(wallpaper); wallpaperInfo(null); return { ok: true } },
    termCreate(sessionId) {
      pwa.emit('onTermData', { sessionId, data: '純網頁版無法啟動本機終端機，請使用 Vega 電腦版。\r\n' })
      return { ok: false }
    },
    termWrite() {}, termKill() {},
    ...io.api, ...ai.api,
    updateChapter, saveNote,
    recordWritingTime(bookId, sec) { db.recordDailyDelta(bookId, 0, sec); return { ok: true } },
    importBookBackup: data => db.importBookFullData(data),
    getAllSettings: () => ai.hydrate(db.getAllSettings()),
    async setSetting(key, value) {
      if (key !== 'prefs') return db.setSetting(key, value)
      const changed = await ai.importPrefs(value)
      const result = db.setSetting(key, ai.asPrefs(value))
      if (changed) pwa.emit('onLocalAiConfigChanged')
      return result
    },
    async googleGetStatus() {
      const status = await gdrive.ensureSessionOnStartup()
      if (status.tokenExpired) showRenewal(status)
      return status
    },
    googleSaveConfig: gdrive.saveOAuthConfig,
    async googleLogin() {
      const status = await gdrive.login()
      removeRenewal()
      return status
    },
    googleLogout() { removeRenewal(); return gdrive.logoutGoogle() },
    googleOpenFolder: () => openExternalUrl(gdrive.getPublicStatus().folderUrl),
    async googleSyncUpload() {
      await storage.flushSave()
      const result = await gdrive.syncUpload()
      if (result.mergedWithRemote) await reload()
      return result
    },
    googleSyncRestore: gdrive.syncRestore,
    async googleSmartPull() {
      const result = await gdrive.smartPullIfNewer()
      if (gdrive.takeRedirectLogin() && (result.reason === 'no_cloud_file' || sessionStorage.getItem('vega_pwa_renew'))) {
        sessionStorage.removeItem('vega_pwa_renew')
        setTimeout(() => writer()?.runCloudSyncNow(true), 0)
      }
      return result
    }
  }
  for (const name of [
    'listBooks','createBook','updateBook','deleteBook','getBookTree','createVolume','updateVolume',
    'deleteVolume','reorderVolumes','getChapter','createChaptersBatch','createChapter','deleteChapter',
    'reorderChapters','listSnapshots','createSnapshot','deleteSnapshot','listLore','saveLore','deleteLore',
    'getMindmap','saveMindmap','getStats','listNotes','getNote','getOrCreateDailyNote','deleteNote',
    'getKnowledgeGraphData','findBacklinks'
  ]) methods[name] = db[name]
  for (const [name, method] of Object.entries(methods)) {
    api[name] = async (...args) => {
      if (!emergency || !['saveNote','updateChapter'].includes(name)) await ready
      return method(...args)
    }
  }
  window.writerAPI = api

  function removeRenewal() { document.querySelector('.vega-renew')?.remove() }
  function showRenewal(status) {
    if (document.querySelector('.vega-renew') || !status.connected) return
    const button = document.createElement('button')
    button.className = 'vega-renew'
    button.textContent = '雲端授權已過期（本機草稿已保存） · 點此重新連結同步'
    button.style.cssText = 'position:fixed;z-index:5000;top:max(10px,env(safe-area-inset-top));left:50%;transform:translateX(-50%);width:max-content;max-width:92vw;padding:10px 16px;border:1px solid #f7cf83;border-radius:15px;background:#382914;color:#ffe1aa;font:14px/1.5 system-ui;cursor:pointer'
    button.onclick = async () => {
      button.disabled = true
      sessionStorage.setItem('vega_pwa_renew','1')
      try {
        const next = await gdrive.login({ loginHint: status.user?.email, prompt: '' })
        removeRenewal()
        const w = writer()
        w.googleStatus = next
        await w.runCloudSyncNow(false)
      } catch (err) { notice(err) }
      finally { button.disabled = false; sessionStorage.removeItem('vega_pwa_renew') }
    }
    document.body.append(button)
  }
  addEventListener('vega:gdrive-auth-expired', e => showRenewal(e.detail))
  new MutationObserver(() => {
    const help = document.querySelector('.oauth-help')
    if (!help || help.querySelector('.pwa-help')) return
    const box = document.createElement('div')
    box.className = 'pwa-help'
    box.style.cssText = 'padding:10px;border-radius:10px;background:#739c9624;line-height:1.55;overflow-wrap:anywhere'
    box.textContent = '純網頁版免填 Client Secret。請在與電腦版同一 Google Cloud 專案建立「網頁應用程式 (Web application)」Client ID，並加入以下已授權的重新導向 URI。'
    const uri = document.createElement('code')
    uri.style.display = 'block'
    uri.textContent = gdrive.getRedirectUri()
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'btn btn-sm'
    copy.textContent = '複製重新導向 URI'
    copy.onclick = () => navigator.clipboard.writeText(uri.textContent).then(() => writer().showToast('已複製重新導向 URI')).catch(notice)
    box.append(uri, copy)
    help.querySelector('span')?.setAttribute('hidden','')
    help.style.display = 'block'
    help.prepend(box)
    const label = help.parentElement.querySelector('label')
    if (label) label.textContent = 'Google OAuth Web Client ID'
    const secret = help.parentElement.querySelector('input[type=password]')
    if (secret) secret.parentElement.style.display = 'none'
  }).observe(document.documentElement, { childList: true, subtree: true })
})()
