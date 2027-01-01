;(() => {
  'use strict'
  const pwa = window.__VEGA_PWA__ ||= {}
  const storage = pwa.storage
  const DEFAULT_FOLDER_ID = '1dDcFJ1WbWBX73-mZptmDHV2lOA6MAHgo'
  const DEFAULT_FOLDER_NAME = 'Vega_Studio'
  const AUTH = 'vega_pwa_google_auth', STATE = 'vega_pwa_oauth_state'
  const POPUP = 'vega_pwa_oauth_popup_result', REDIRECT = 'vega_pwa_oauth_redirect_result'
  const ep = () => Object.assign({
    googleAuthUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    googleUserInfoUrl: 'https://www.googleapis.com/oauth2/v2/userinfo',
    googleDriveApiUrl: 'https://www.googleapis.com/drive/v3',
    googleDriveUploadUrl: 'https://www.googleapis.com/upload/drive/v3'
  }, window.__VEGA_PWA_CONFIG__?.endpoints)
  const bytesEqual = (a,b) => a.length === b.length && a.every((v,i) => v === b[i])
  const shifts = [7,12,17,22, 5,9,14,20, 4,11,16,23, 6,10,15,21]
  const constants = Int32Array.from({ length: 64 }, (_,i) => Math.abs(Math.sin(i + 1)) * 2 ** 32)
  // Match the Drive v3 md5Checksum field for arbitrary binary files.
  function md5Hex(bytes) {
    const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64)
    padded.set(bytes)
    padded[bytes.length] = 128
    const view = new DataView(padded.buffer)
    view.setBigUint64(padded.length - 8, BigInt(bytes.length) * 8n, true)
    const h = new Int32Array([0x67452301,0xefcdab89,0x98badcfe,0x10325476])
    for (let pos = 0; pos < padded.length; pos += 64) {
      let [a,b,c,d] = h
      for (let i = 0; i < 64; i++) {
        let f, g
        if (i < 16) { f = (b & c) | (~b & d); g = i }
        else if (i < 32) { f = (d & b) | (~d & c); g = (5*i+1) % 16 }
        else if (i < 48) { f = b ^ c ^ d; g = (3*i+5) % 16 }
        else { f = c ^ (b | ~d); g = 7*i % 16 }
        const n = shifts[(i >> 4) * 4 + i % 4]
        const x = (a + f + constants[i] + view.getInt32(pos + 4*g, true)) | 0
        const next = (b + ((x << n) | (x >>> (32-n)))) | 0
        a = d
        d = c
        c = b
        b = next
      }
      h[0] += a
      h[1] += b
      h[2] += c
      h[3] += d
    }
    const result = new DataView(new ArrayBuffer(16))
    h.forEach((v,i) => result.setInt32(4*i, v, true))
    return Array.from(new Uint8Array(result.buffer), n => n.toString(16).padStart(2,'0')).join('')
  }

  let s = {}, authEpoch = 0, cancelLogin, redirectTask, justCompletedRedirectLogin = false
  async function init() {
    s = JSON.parse(localStorage.getItem(AUTH) || 'null') || await storage.getKv('google_auth') || {}
    s.folderId ||= DEFAULT_FOLDER_ID
    s.folderName ||= DEFAULT_FOLDER_NAME
  }
  function persist() {
    localStorage.setItem(AUTH, JSON.stringify(s))
    storage.setKv('google_auth', s).catch(console.warn)
    return getPublicStatus()
  }
  function getPublicStatus() {
    return {
      connected: !!(s.user && (s.linked || s.tokens?.access_token)),
      tokenExpired: !!(s.user && (!s.tokens?.access_token || Date.now() >= (s.tokens.expires_at || 0) - 30000)),
      clientId: s.clientId || '', hasClientSecret: false,
      folderId: s.folderId || DEFAULT_FOLDER_ID, folderName: s.folderName || DEFAULT_FOLDER_NAME,
      folderUrl: 'https://drive.google.com/drive/folders/' + (s.folderId || DEFAULT_FOLDER_ID),
      user: s.user ? { ...s.user } : null, lastSyncAt: s.lastSyncAt || null
    }
  }
  function resetSync(disconnect) {
    authEpoch++
    cancelLogin?.()
    s.lastSyncedMd5 = s.lastSyncAt = null
    if (disconnect) Object.assign(s, { user: null, tokens: null, linked: false })
    storage.clearSyncBase().catch(console.warn)
  }
  function saveOAuthConfig({ clientId = s.clientId || '', folderId = s.folderId }) {
    clientId = clientId.trim()
    folderId = folderId?.trim() || DEFAULT_FOLDER_ID
    if (clientId !== s.clientId || folderId !== s.folderId) resetSync(clientId !== s.clientId)
    Object.assign(s, { clientId, folderId })
    return persist()
  }
  function logoutGoogle() {
    localStorage.removeItem(STATE)
    resetSync(true)
    return persist()
  }
  function assertSession(epoch) {
    if (authEpoch !== epoch) throw new Error('Google 帳號或設定已變更')
  }
  function expired() {
    if (s.tokens) delete s.tokens.access_token
    window.dispatchEvent(new CustomEvent('vega:gdrive-auth-expired', { detail: persist() }))
    throw Object.assign(new Error('Google 雲端授權已過期，請點擊重新連結以繼續同步'), { status: 401, authExpired: true })
  }
  const getRedirectUri = () => new URL('./oauth-callback.html', location.href).href.split('#')[0].split('?')[0]
  async function consume(result, epoch) {
    if (result.error || !result.access_token) throw new Error(result.error_description || result.error || 'Google 授權失敗')
    const { access_token, expires_in, scope } = result
    const res = await fetch(ep().googleUserInfoUrl, { headers: { Authorization: 'Bearer ' + access_token } })
    if (!res.ok) throw new Error('Google 帳號查詢失敗 HTTP ' + res.status)
    const info = await res.json()
    assertSession(epoch)
    if (s.user && s.user.email !== (info.email || '')) resetSync(false)
    else authEpoch++
    s.user = { name: info.name || info.email || 'Google 使用者', email: info.email || '', picture: info.picture || '' }
    s.tokens = { access_token, scope, expires_at: Date.now() + Number(expires_in || 3600) * 1000 }
    s.linked = true
    return persist()
  }
  async function consumePendingRedirect() {
    const raw = sessionStorage.getItem(REDIRECT)
    if (!raw) return
    sessionStorage.removeItem(REDIRECT)
    await consume(JSON.parse(raw), authEpoch)
    justCompletedRedirectLogin = true
  }
  async function ensureSessionOnStartup() {
    redirectTask ||= consumePendingRedirect().finally(() => { redirectTask = null })
    await redirectTask
    return getPublicStatus()
  }
  function login({ loginHint = '', prompt = 'select_account' } = {}) {
    if (!s.clientId) throw new Error('請先填入 Google OAuth 網頁應用程式 (Web application) Client ID。')
    cancelLogin?.()
    const epoch = authEpoch
    const state = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))))
      .replaceAll('+','-').replaceAll('/','_')
    const url = new URL(ep().googleAuthUrl)
    url.search = new URLSearchParams({
      client_id: s.clientId, redirect_uri: getRedirectUri(), response_type: 'token',
      scope: 'openid email profile https://www.googleapis.com/auth/drive.file',
      state, include_granted_scopes: 'true'
    })
    if (loginHint) url.searchParams.set('login_hint', loginHint)
    if (prompt) url.searchParams.set('prompt', prompt)
    const saveState = mode => localStorage.setItem(STATE, JSON.stringify({ state, mode, createdAt: Date.now() }))
    function redirect() {
      saveState('redirect')
      location.assign(url.href)
      return new Promise(() => {})
    }
    if (navigator.standalone === true ||
        (matchMedia('(display-mode: standalone)').matches && /iPhone|iPad|iPod/i.test(navigator.userAgent))) return redirect()
    saveState('popup')
    let popup
    try { popup = window.open(url.href, 'vega_google_oauth', 'popup=yes,width=520,height=680') }
    catch { return redirect() }
    if (!popup) return redirect()
    return new Promise((resolve, reject) => {
      const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('vega_pwa_oauth') : null
      let done = false
      function cleanup() {
        done = true
        clearTimeout(timer)
        cancelLogin = null
        channel?.close()
        removeEventListener('message', message)
        removeEventListener('storage', stored)
        localStorage.removeItem(POPUP)
      }
      function receive(data) {
        if (done || data?.type !== 'vega:pwa-oauth-result' || data.state !== state) return
        cleanup()
        consume(data, epoch).then(resolve, reject)
      }
      function message(e) { if (e.origin === location.origin && e.source === popup) receive(e.data) }
      function stored(e) { if (e.key === POPUP && e.newValue) receive(JSON.parse(e.newValue)) }
      addEventListener('message', message)
      addEventListener('storage', stored)
      if (channel) channel.onmessage = e => receive(e.data)
      cancelLogin = () => { cleanup(); reject(new Error('Google 授權已取消或逾時')) }
      // A COOP navigation can report popup.closed while authorization is still in progress.
      const timer = setTimeout(cancelLogin, 300000)
    })
  }

  function driveClient(epoch) {
    async function request(path, { upload, method, type, body, probe } = {}) {
      assertSession(epoch)
      if (!s.tokens?.access_token || getPublicStatus().tokenExpired) expired()
      const headers = { Authorization: 'Bearer ' + s.tokens.access_token }
      if (type) headers['Content-Type'] = type
      const base = upload ? ep().googleDriveUploadUrl : ep().googleDriveApiUrl
      const res = await fetch(base + '/files' + path, { headers, method, body, cache: 'no-store' })
      assertSession(epoch)
      if (res.status === 401) expired()
      if (probe && [403,404].includes(res.status)) return null
      if (!res.ok) throw Object.assign(new Error('Google Drive HTTP ' + res.status), { status: res.status })
      return res
    }
    async function find(q) {
      const res = await request('?q=' + encodeURIComponent(q) + '&orderBy=modifiedTime%20desc&fields=files(id,name,modifiedTime,size,md5Checksum)')
      const { files } = await res.json()
      if (!Array.isArray(files)) throw new Error('雲端檔案清單格式錯誤')
      return files[0] || null
    }
    async function ensureDriveFolder(preferredId, folderName) {
      if (preferredId) {
        const res = await request('/' + encodeURIComponent(preferredId) + '?fields=id,name,trashed', { probe: true })
        const info = await res?.json()
        if (info?.id && !info.trashed) return info.id
      }
      const mimeType = 'application/vnd.google-apps.folder'
      const found = await find(`name='${folderName}' and mimeType='${mimeType}' and trashed=false`)
      if (found) return found.id
      const res = await request('', { method: 'POST', type: 'application/json', body: JSON.stringify({ name: folderName, mimeType }) })
      const created = await res.json()
      if (!created.id) throw new Error('無法在 Google Drive 建立專屬資料夾')
      return created.id
    }
    const fileMeta = (folder, name) => find(`name='${name}' and '${folder}' in parents and trashed=false`)
    const getCloudDbMeta = folder => fileMeta(folder, 'writer_studio.db')
    async function download(file) {
      const res = await request('/' + encodeURIComponent(file.id) + '?alt=media')
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (new TextDecoder().decode(bytes.subarray(0,16)) !== 'SQLite format 3\0' ||
          (file.size != null && bytes.length !== Number(file.size)) ||
          (file.md5Checksum && file.md5Checksum !== md5Hex(bytes))) throw new Error('雲端書庫檔案校驗失敗')
      storage.validateDbBuffer(bytes)
      return bytes
    }
    async function uploadOrUpdateFile(folder, name, type, bytes, expected) {
      const old = await fileMeta(folder, name)
      if (expected !== undefined && (old?.id !== expected?.id || old?.md5Checksum !== expected?.md5Checksum)) {
        throw new Error('雲端資料已更新，請重新同步')
      }
      const fields = '&fields=id,modifiedTime,md5Checksum'
      if (old) {
        const res = await request('/' + encodeURIComponent(old.id) + '?uploadType=media' + fields,
          { method: 'PATCH', upload: true, type, body: bytes })
        return res.json()
      }
      const boundary = 'vega_' + crypto.randomUUID()
      const meta = JSON.stringify({ name, parents: [folder] })
      const enc = new TextEncoder()
      const head = enc.encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`)
      const end = enc.encode(`\r\n--${boundary}--`)
      const body = new Uint8Array(head.length + bytes.length + end.length)
      body.set(head)
      body.set(bytes, head.length)
      body.set(end, head.length + bytes.length)
      const res = await request('?uploadType=multipart' + fields, {
        method: 'POST', upload: true, type: 'multipart/related; boundary=' + boundary, body
      })
      return res.json()
    }
    return { ensureDriveFolder, getCloudDbMeta, download, uploadOrUpdateFile }
  }

  let uploadTail = Promise.resolve()
  function enqueue(action, force = false) {
    const epoch = authEpoch
    const pending = uploadTail.then(() => sync(epoch, action, force))
    uploadTail = pending.catch(() => {})
    return pending
  }
  async function commit(epoch, meta, bytes) {
    assertSession(epoch)
    if (!Number.isFinite(Date.parse(meta.modifiedTime))) throw new Error('雲端修改時間無效')
    await storage.setSyncBase(bytes)
    assertSession(epoch)
    s.lastSyncAt = meta.modifiedTime
    s.lastSyncedMd5 = meta.md5Checksum || md5Hex(bytes)
    return persist()
  }
  async function sync(epoch, action, force) {
    const drive = driveClient(epoch)
    const folder = await drive.ensureDriveFolder(s.folderId, s.folderName)
    assertSession(epoch)
    if (folder !== s.folderId) { s.folderId = folder; persist() }
    const cloud = await drive.getCloudDbMeta(folder)
    assertSession(epoch)
    const pull = action === 'pull'
    const skip = reason => ({ pulled: false, reason, status: getPublicStatus() })
    if (cloud && !Number.isFinite(Date.parse(cloud.modifiedTime))) throw new Error('雲端修改時間無效')
    if (pull && !cloud) {
      if (force) throw new Error('雲端沒有可還原的資料庫')
      return skip('no_cloud_file')
    }
    const unchanged = s.lastSyncedMd5 ? cloud?.md5Checksum === s.lastSyncedMd5 :
      pull && s.lastSyncAt && Date.parse(cloud.modifiedTime) <= Date.parse(s.lastSyncAt)
    if (pull && !force && unchanged) return skip('already_latest')
    let merged = false, replaced = false, conflicts = 0, pushPending = false
    let bytes
    if (cloud && (force || !unchanged)) {
      const remote = await drive.download(cloud)
      assertSession(epoch)
      await storage.flushSave()
      const baseBuf = await storage.getSyncBase()
      assertSession(epoch)
      // Take the local snapshot after network I/O. No await between the final read and the swap.
      await storage.createTimestampBackup('pre_sync', { force: true })
      assertSession(epoch)
      const localBuf = storage.exportDbBuffer()
      bytes = remote
      if (!bytesEqual(localBuf, remote)) {
        if (!force && (s.lastSyncedMd5 || !storage.isUntouchedSeedDatabase(localBuf)) &&
            (!pull || md5Hex(localBuf) !== s.lastSyncedMd5)) {
          const result = globalThis.__VEGA_CORE__.mergeDatabases({ SQL: storage.SQL, baseBuf, localBuf, remoteBuf: remote })
          bytes = result.mergedBuffer
          conflicts = result.stats.conflicts
          merged = true
        }
        await storage.replaceActiveDbBuffer(bytes)
        replaced = true
        assertSession(epoch)
        // Preserve the common ancestor even when a subsequent PATCH fails.
        await storage.setSyncBase(remote)
      }
    } else bytes = storage.exportDbBuffer()

    let meta = cloud
    if (!pull || merged) {
      try {
        meta = await drive.uploadOrUpdateFile(folder, 'writer_studio.db', 'application/octet-stream', bytes, cloud)
      } catch (err) {
        if (replaced) window.dispatchEvent(new CustomEvent('vega:remote-update'))
        if (!pull || err.authExpired || epoch !== authEpoch) throw err
        pushPending = true
      }
    }
    const status = pushPending ? getPublicStatus() : await commit(epoch, meta, bytes)
    if (pull) return { ok: true, pulled: true, modifiedTime: meta.modifiedTime, merged, conflicts, pushPending, status }
    const db = storage.dbCore
    const json = { app: 'Vega', exportedAt: new Date().toISOString(),
      books: db.listBooks().map(b => db.exportBookFullData(b.id)), notes: db.listNotes() }
    await drive.uploadOrUpdateFile(folder, 'Vega_Backup.json', 'application/json',
      new TextEncoder().encode(JSON.stringify(json, null, 2)))
    assertSession(epoch)
    return { ...status, mergedWithRemote: replaced, conflicts }
  }
  pwa.gdrive = {
    init, md5Hex, bytesEqual, getRedirectUri, getPublicStatus, saveOAuthConfig, login, logoutGoogle,
    ensureSessionOnStartup, consumePendingRedirect,
    takeRedirectLogin() {
      const pending = justCompletedRedirectLogin
      justCompletedRedirectLogin = false
      return pending
    },
    syncUpload: () => enqueue('upload'), smartPullIfNewer: () => enqueue('pull'), syncRestore: () => enqueue('pull', true)
  }
})()
