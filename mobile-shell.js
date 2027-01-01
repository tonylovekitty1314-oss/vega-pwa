;(() => {
  const bridge = window.__vegaWebBridge
  const html = document.documentElement
  const narrow = matchMedia('(max-width: 900px)')
  const writer = () => document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?._s.get('writer')
  const find = selector => document.querySelector(selector)
  function button(text, name, action) {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = name
    el.textContent = text
    el.onclick = action
    return el
  }
  if (!bridge && !narrow.matches) {
    addEventListener('vega:desktop-update', () => {
      const w = writer()
      if (!w) return
      let refresh = find('.vega-refresh')
      if (refresh) return
      refresh = button('其他裝置已更新內容，點擊載入最新', 'vega-refresh', async () => {
        if (w.saveStatus !== '已儲存') return w.showToast('請等候草稿儲存完成')
        await w.reloadAfterRestore()
        refresh.remove()
      })
      document.body.append(refresh)
    })
    addEventListener('vega:desktop-reload', () => {
      const w = writer()
      if (w?.saveStatus === '已儲存' && !document.activeElement.matches('input,textarea')) w.reloadAfterRestore()
      else w?.showToast('同步已更新資料，請儲存後重新載入')
    })
    return
  }

  let login, noticeTimer
  function showLogin() {
    if (login) return
    login = document.createElement('div')
    login.className = 'vega-auth'
    login.innerHTML = `<form class="vega-card" role="dialog" aria-modal="true" aria-labelledby="vega-login-heading">
      <img src="./icon.png" alt="" width="58" height="58">
      <h1 id="vega-login-heading">登入 Vega</h1>
      <p>連線至你的寫作工作站</p>
      <div class="vega-tabs"><button type="button" aria-pressed="true">密碼 / PIN</button>
        <button type="button" aria-pressed="false">配對碼</button></div>
      <label for="vega-password">密碼或 PIN</label>
      <input id="vega-password" name="password" type="password" autocomplete="current-password" required>
      <div class="vega-error" role="alert"></div><button type="submit">登入</button></form>`
    const form = login.querySelector('form'), input = form.querySelector('input')
    const tabs = form.querySelectorAll('.vega-tabs button')
    const error = form.querySelector('.vega-error')
    tabs.forEach((tab, i) => {
      tab.onclick = () => {
        tabs.forEach(t => t.setAttribute('aria-pressed', String(t === tab)))
        form.querySelector('label').textContent = i ? '主機顯示的 6 位數配對碼' : '密碼或 PIN'
        input.name = i ? 'pairCode' : 'password'
        input.type = i ? 'text' : 'password'
        input.inputMode = i ? 'numeric' : 'text'
        input.autocomplete = i ? 'one-time-code' : 'current-password'
        input.maxLength = i ? 6 : 4096
        input.value = error.textContent = ''
        input.focus()
      }
    })
    form.onsubmit = async e => {
      e.preventDefault()
      const submit = form.querySelector('[type=submit]')
      if (submit.disabled) return
      submit.disabled = true
      try {
        await bridge.login({ [input.name]: input.value })
        login.remove()
        login = null
        find('#app').inert = false
      } catch (err) {
        error.textContent = err.message
        submit.disabled = false
        input.select()
      }
    }
    find('#app').inert = true
    document.body.append(login)
  }
  function notice(message, persistent = false) {
    const status = find('.vega-status')
    clearTimeout(noticeTimer)
    status.textContent = message
    status.hidden = !message
    if (!persistent) noticeTimer = setTimeout(() => { status.hidden = true }, 3200)
  }
  function closeDrawers() {
    const w = writer()
    if (w) { w.leftSidebarOpen = false; w.rightDrawer = null }
    document.body.dataset.notesDrawer = ''
    update()
  }
  function toggleNotes(which) {
    document.body.dataset.notesDrawer = document.body.dataset.notesDrawer === which ? '' : which
    update()
  }
  let initialized = false, view
  function update() {
    const w = writer()
    if (!w) return
    const top = find('.agy-titlebar')
    if (!narrow.matches) return
    if (!initialized || view !== w.activeView) {
      initialized = true
      view = w.activeView
      w.leftSidebarOpen = false
      w.rightDrawer = null
      document.body.dataset.notesDrawer = ''
    }
    if (top && !find('.vega-menu')) top.prepend(button('☰ 目錄', 'vega-menu', () => {
      if (w.activeView === 'notes') return toggleNotes('list')
      w.rightDrawer = null
      w.leftSidebarOpen = !w.leftSidebarOpen
    }))
    const menu = find('.vega-menu')
    if (menu) menu.hidden = !['notes','editor'].includes(view)
    const tools = find('.note-toolbar')
    if (tools && !tools.querySelector('.vega-list')) {
      tools.prepend(button('☰ 列表', 'vega-list', () => toggleNotes('list')))
      tools.append(button('🔗 脈絡', 'vega-links', () => toggleNotes('backlinks')))
    }
    const shell = find('.app-shell')
    if (shell && !find('.vega-shade')) {
      const shade = button('', 'vega-shade', closeDrawers)
      shade.setAttribute('aria-label', '收合側欄')
      shell.append(shade)
    }
    const shade = find('.vega-shade')
    if (shade) shade.hidden = !(view === 'editor' && (w.leftSidebarOpen || w.rightDrawer) ||
      view === 'notes' && document.body.dataset.notesDrawer)
  }
  new MutationObserver(update).observe(find('#app'), { childList: true, subtree: true })
  narrow.addEventListener('change', () => { initialized = false; update() })
  document.addEventListener('click', e => {
    if (narrow.matches && e.target.closest('.chapter-item,.note-card,.bl-item,.bl-chip')) closeDrawers()
  })
  let fullHeight = innerHeight
  function viewport() {
    const height = window.visualViewport?.height || innerHeight
    if (!document.activeElement?.matches('input,textarea,[contenteditable]')) fullHeight = innerHeight
    else fullHeight = Math.max(innerHeight, fullHeight)
    html.classList.toggle('vega-kb-open', narrow.matches && fullHeight - height > 150)
    html.style.setProperty('--vega-height', height + 'px')
  }
  window.visualViewport?.addEventListener('resize', viewport)
  window.addEventListener('resize', viewport)
  viewport()
  update()

  let drag
  for (const [event, mouse] of Object.entries({ touchstart: 'mousedown', touchmove: 'mousemove', touchend: 'mouseup', touchcancel: 'mouseup' })) {
    document.addEventListener(event, e => {
      if (event === 'touchstart' && e.touches.length === 1 && e.target.closest('.mm-canvas') &&
          !e.target.closest('input,textarea,button')) drag = e.target
      if (!drag || !e.changedTouches.length) return
      const { clientX, clientY } = e.changedTouches[0]
      if (e.cancelable) e.preventDefault()
      drag.dispatchEvent(new MouseEvent(mouse, { clientX, clientY, buttons: mouse === 'mouseup' ? 0 : 1, bubbles: true }))
      if (mouse === 'mouseup') drag = null
    }, { passive: false, capture: true })
  }

  if (!bridge) return
  const status = document.createElement('div')
  status.className = 'vega-status'
  status.hidden = true
  status.setAttribute('role', 'status')
  const refresh = button('其他裝置已更新內容，點擊載入最新', 'vega-refresh', () => {
    if (bridge.canReload()) bridge.reload().catch(err => notice(err.message))
    else notice('請等候草稿儲存完成')
  })
  refresh.hidden = true
  document.body.append(status, refresh)
  addEventListener('vega:auth-required', showLogin)
  if (bridge.authRequired) showLogin()
  addEventListener('vega:remote-update', () => { refresh.hidden = false })
  addEventListener('vega:reloaded', () => { refresh.hidden = true })
  addEventListener('vega:notice', e => notice(e.detail))
  let pending = 0
  addEventListener('vega:offline-status', ({ detail }) => {
    if (detail.pendingCount === pending) return
    pending = detail.pendingCount
    notice(pending ? '離線草稿 · ' + pending + ' 筆待同步' : '已同步', !!pending)
  })

  let lastPull = 0
  function save() {
    const w = writer()
    if (w?.saveStatus === '未儲存' || w?.activeView === 'notes') bridge.emergencySave()
  }
  addEventListener('pagehide', save)
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) return save()
    await bridge.flushOutbox()
    const w = writer()
    if (w?.googleStatus.connected && w.prefs.autoCloudSync && Date.now() - lastPull > 30000 && bridge.canReload()) {
      lastPull = Date.now()
      try {
        const result = await window.writerAPI.googleSmartPull()
        w.googleStatus = result.status
        if (result.pulled) await bridge.reload()
      } catch { w.cloudSyncState = 'offline' }
    }
  })
  if (window.isSecureContext && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(console.warn)
})()
