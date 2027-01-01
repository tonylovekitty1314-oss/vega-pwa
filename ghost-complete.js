// Vega inline writing assistant. Keep generated text out of the chapter until Enter.
;(() => {
  'use strict'
  const api = window.writerAPI
  if (!api?.inlineCompleteAi) return

  const selector = 'textarea.chapter-textarea'
  // Vega writes its whole Pinia preferences object on every setting change.
  // Refresh that same object after a modal save so a stale drawer cannot undo it.
  function writer() {
    const vue = document.getElementById('app')?.__vue_app__
    return vue?.config.globalProperties.$pinia?.state.value.writer
  }

  function element(tag, className, markup = '') {
    const node = document.createElement(tag)
    node.className = className
    if (markup) node.innerHTML = markup // Only static UI templates. Story text uses textContent.
    return node
  }

  const layoutProps = [
    'font', 'fontFamily', 'fontSize', 'fontStyle', 'fontWeight', 'fontStretch',
    'fontKerning', 'fontFeatureSettings', 'fontVariant', 'fontVariationSettings',
    'lineHeight', 'letterSpacing', 'wordSpacing', 'textAlign', 'textIndent',
    'textTransform', 'textRendering', 'tabSize', 'direction', 'writingMode',
    'whiteSpace', 'overflowWrap', 'wordBreak', 'lineBreak', 'hyphens',
    'padding', 'border', 'borderRadius'
  ]

  function mount(ta) {
    const stage = ta.closest('.editor-stage') || document.body
    const pane = ta.closest('.editor-pane') || ta
    const listeners = new AbortController()
    function listen(target, name, fn, capture = false) {
      target.addEventListener(name, fn, { capture, signal: listeners.signal })
    }

    const mirror = element('div', 'vega-ghost-mirror')
    const meter = element('div', 'vg-caret-meter')
    meter.setAttribute('aria-hidden', 'true')
    mirror.setAttribute('aria-hidden', 'true')
    const before = document.createTextNode('')
    const ghost = element('span', 'vega-ghost-suggestion')
    const hint = element('span', 'vega-ghost-hint', 'Enter 採納')
    mirror.append(before, ghost, hint)
    mirror.hidden = true

    const pill = element('div', 'vega-ghost-pill', `
      <button type="button" class="vg-accept" hidden>✓ 採納</button>
      <button type="button" class="vg-dismiss" hidden title="略過續寫" aria-label="略過續寫">✕</button>
      <button type="button" class="vg-toggle"><span aria-hidden="true">✦</span> 靈感續寫<small></small></button>
      <button type="button" class="vg-settings" title="續寫設定" aria-label="續寫設定">⚙</button>`)
    const acceptBtn = pill.querySelector('.vg-accept')
    const dismissBtn = pill.querySelector('.vg-dismiss')
    for (const btn of [acceptBtn, dismissBtn]) {
      listen(btn, 'pointerdown', e => e.preventDefault())
      listen(btn, 'mousedown', e => e.preventDefault())
    }
    listen(acceptBtn, 'click', acceptSuggestion)
    listen(dismissBtn, 'click', reset)
    function syncTouchButtons() {
      const showTouch = Boolean(suggestion) && (window.matchMedia('(pointer: coarse)').matches ||
        document.documentElement.classList.contains('vega-web'))
      acceptBtn.hidden = dismissBtn.hidden = !showTouch
    }
    const toggle = pill.querySelector('.vg-toggle')
    const gear = pill.querySelector('.vg-settings')
    const dialog = createDialog()
    stage.append(mirror, meter, pill, dialog)

    let config, timer, pending = false, composing = false, revision = 0
    let snapshot, suggestion = '', lastStart, lastEnd, configRevision = 0
    const visible = () => ta.isConnected && ta.clientWidth > 0 && ta.clientHeight > 0 &&
      getComputedStyle(ta).visibility === 'visible'

    function paintPill(error = '') {
      const enabled = !!config?.ghostCompleteEnabled
      toggle.setAttribute('aria-pressed', String(enabled))
      toggle.disabled = !config
      pill.classList.toggle('is-busy', pending)
      toggle.querySelector('small').textContent = !config ? '' : !enabled ? '已關閉'
        : !config.hasApiKey ? '尚未設定金鑰' : error ? '連線失敗' : ''
      toggle.title = error || (enabled ? '關閉停頓自動續寫' : '啟用停頓自動續寫')
    }

    // The pane can scroll separately from the textarea. Clip to both viewports,
    // reserving space for native scrollbars without drawing a second scrollbar.
    function position(reveal = false) {
      pill.hidden = !visible()
      if (pill.hidden) {
        if (pending || suggestion || timer) reset()
        return
      }
      const bounds = pane.getBoundingClientRect()
      // The app shell is transformed during startup. Work in editor-stage
      // coordinates so the browser scales both layers exactly once.
      const origin = stage.getBoundingClientRect()
      const scale = origin.width / parseFloat(getComputedStyle(stage).width) || 1
      pill.style.right = ((origin.right - bounds.right) / scale + 16) + 'px'
      pill.style.bottom = ((origin.bottom - bounds.bottom) / scale + 12) + 'px'
      if (!suggestion) return

      const box = ta.getBoundingClientRect()
      const css = getComputedStyle(ta)
      const style = mirror.style
      for (const prop of layoutProps) style[prop] = css[prop]
      const px = prop => parseFloat(css[prop]) || 0
      const gutterX = Math.max(0, ta.offsetWidth - ta.clientWidth - px('borderLeftWidth') - px('borderRightWidth'))
      const gutterY = Math.max(0, ta.offsetHeight - ta.clientHeight - px('borderTopWidth') - px('borderBottomWidth'))
      Object.assign(style, {
        left: ((box.left - origin.left) / scale) + 'px', top: ((box.top - origin.top) / scale) + 'px',
        width: (box.width / scale) + 'px', height: (box.height / scale) + 'px',
        paddingRight: (px('paddingRight') + gutterX) + 'px',
        paddingBottom: (px('paddingBottom') + gutterY) + 'px',
        borderColor: 'transparent'
      })
      // Include enough invisible trailing space for a caret near the top of a scrolled chapter.
      style.setProperty('--vg-tail', ta.scrollTop + 'px')
      mirror.scrollTop = ta.scrollTop
      mirror.scrollLeft = ta.scrollLeft

      // At a hard line break, never paint a wrapped continuation over the next paragraph.
      let bottom = Math.min(bounds.bottom, box.bottom - gutterY * scale)
      // Only reveal a newly arrived suggestion. Scroll and resize events must
      // leave a reader's manual scroll position alone.
      if (reveal === true && snapshot.pos === ta.value.length) {
        const first = ghost.getClientRects()[0]
        const last = hint.getBoundingClientRect()
        const safeBottom = Math.min(bottom, pill.getBoundingClientRect().top - 6 * scale)
        const overflow = Math.ceil((last.bottom - safeBottom) / scale)
        if (first && first.top <= bottom + px('lineHeight') * scale && overflow > 0) {
          // A narrow split pane may wrap the suggestion beyond the normal
          // bottom padding. Reserve only the missing space until dismissal.
          const missing = overflow - (ta.scrollHeight - ta.clientHeight - ta.scrollTop)
          if (missing > 0) ta.style.setProperty('--vg-extra-space', Math.ceil(missing) + 'px')
          const previous = ta.scrollTop
          ta.scrollTop += overflow
          const remaining = overflow - (ta.scrollTop - previous)
          if (remaining > 0 && pane !== ta) pane.scrollTop += remaining
          return position()
        }
      }
      if (snapshot.pos < ta.value.length) {
        const range = document.createRange()
        range.setStart(before, before.length)
        range.collapse(true)
        const caret = range.getBoundingClientRect()
        if (caret.height && !before.data.endsWith('\n')) bottom = Math.min(bottom, caret.bottom + 1)
        else bottom = Math.min(bottom, ghost.getClientRects()[0]?.bottom || bottom)
      }
      const top = Math.max(bounds.top, box.top)
      const right = Math.min(bounds.right, box.right - gutterX * scale)
      const left = Math.max(bounds.left, box.left)
      style.clipPath = 'inset(' + [top - box.top, box.right - right, box.bottom - bottom, left - box.left]
        .map(n => n / scale + 'px').join(' ') + ')'
      // Do not intercept Enter for a suggestion outside the visible viewport.
      if (![...ghost.getClientRects()].some(r => r.width && r.bottom > top && r.top < bottom &&
          r.right > left && r.left < right)) reset()
    }

    function reset() {
      ++revision
      clearTimeout(timer)
      timer = null
      // Also cancel during a debounce, in case an earlier IPC request is still settling.
      api.cancelInlineAi().catch(() => {})
      pending = false
      suggestion = ''
      syncTouchButtons()
      snapshot = null
      mirror.hidden = true
      ta.style.removeProperty('--vg-extra-space')
      before.data = ghost.textContent = ''
      paintPill()
    }

    function eligible() {
      const pos = ta.selectionStart
      return config?.ghostCompleteEnabled && config.hasApiKey && !composing &&
        document.activeElement === ta && !ta.readOnly && !ta.disabled && visible() &&
        pos === ta.selectionEnd && (pos === ta.value.length || ta.value[pos] === '\n') &&
        ta.value.slice(0, pos).trim().length >= 8
    }

    function current() {
      return snapshot && eligible() && snapshot.pos === ta.selectionStart &&
        snapshot.value === ta.value && snapshot.chapter === writer()?.currentChapterId
    }

    function schedule() {
      reset()
      lastStart = ta.selectionStart
      lastEnd = ta.selectionEnd
      if (!eligible()) return
      snapshot = { pos: lastStart, value: ta.value, chapter: writer()?.currentChapterId }
      timer = setTimeout(request, config.ghostCompleteDelayMs)
    }

    async function request() {
      timer = null
      if (!current()) return
      const id = revision
      const { value, pos } = snapshot
      pending = true
      paintPill()
      let result
      try {
        result = await api.inlineCompleteAi({
          bookId: writer()?.currentBookId,
          chapterId: writer()?.currentChapterId,
          prefix: value.slice(Math.max(0, pos - 1500), pos),
          suffix: value.slice(pos, pos + 120),
          bookTitle: document.querySelector('.book-name')?.textContent?.trim(),
          chapterTitle: pane.querySelector('.chapter-title-input')?.value ?? writer()?.currentChapter?.title
        })
      } catch {
        result = { error: '無法連線至 Gemini。' }
      }
      if (id !== revision) return
      pending = false
      paintPill(result.reason === 'aborted' ? '' : result.error)
      if (!current() || !result.ok || !result.text?.trim()) return
      suggestion = result.text
      syncTouchButtons()
      before.data = value.slice(0, pos)
      ghost.textContent = suggestion
      mirror.hidden = false
      position(true)
    }

    function onKeydown(e) {
      if (e.isComposing || composing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        if (suggestion) {
          e.preventDefault()
          e.stopImmediatePropagation()
        }
        reset()
        return
      }
      if (e.key !== 'Enter' || !suggestion || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
      if (!current()) return reset()
      e.preventDefault()
      e.stopImmediatePropagation()
      acceptSuggestion()
    }

    function acceptSuggestion() {
      if (!suggestion || !current()) return reset()
      const pos = ta.selectionStart
      ta.setRangeText(suggestion, pos, pos, 'end')
      // The same input listener clears the overlay and starts a fresh debounce.
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    }

    function onMovement() {
      if (lastStart !== ta.selectionStart || lastEnd !== ta.selectionEnd) schedule()
    }

    // Native caret reveal only guarantees one visible line. Keep the old view
    // when it already has room, including during IME replacement and soft wraps.
    // The old typewriter code counted hard newlines and skipped wrapped rows.
    let frame = 0, beforeEdit
    function cancelReveal() {
      cancelAnimationFrame(frame)
      beforeEdit = undefined
    }
    function keepCaretInView() {
      const previous = beforeEdit ?? ta.scrollTop
      cancelReveal()
      if (!visible() || document.activeElement !== ta) return
      const pos = ta.selectionEnd
      const typewriter = writer()?.prefs.typewriterMode
      const atEnd = pos === ta.value.length
      // Include edits just before closing punctuation or trailing blank lines.
      if (!atEnd && !typewriter && ta.value.length - pos > 1500) return
      const css = getComputedStyle(ta)
      const line = parseFloat(css.lineHeight)
      const height = ta.clientHeight
      let bottom
      if (atEnd) {
        // The native layout already includes wrapping and the tail padding.
        bottom = ta.scrollHeight - parseFloat(css.paddingBottom)
      } else {
        for (const prop of layoutProps) meter.style[prop] = css[prop]
        meter.style.width = ta.clientWidth + 'px'
        meter.style.paddingBottom = '0px'
        meter.textContent = ta.value.slice(0, pos) + '\u200b'
        bottom = meter.offsetHeight
        meter.textContent = ''
      }
      const room = Math.min(height - line * 2, Math.max(205, Math.min(260, height * 0.40)))
      const nearEnd = ta.scrollHeight - parseFloat(css.paddingBottom) - bottom < height / 2
      if (!typewriter && !nearEnd) return
      const target = typewriter && !nearEnd
        ? bottom - (height + line) / 2
        : Math.min(bottom - line, Math.max(previous, bottom - height + room))
      const top = Math.max(0, Math.min(target, ta.scrollHeight - height))
      function align() {
        if (Math.abs(ta.scrollTop - top) > 1) ta.scrollTop = top
      }
      align()
      // Chromium can run a second native reveal after input. Recheck once
      // before paint, without fighting subsequent scrolling or navigation.
      frame = requestAnimationFrame(() => {
        if (document.activeElement === ta && ta.selectionEnd === pos && visible()) align()
      })
    }
    listen(ta, 'beforeinput', () => { beforeEdit = ta.scrollTop })
    listen(ta, 'keydown', cancelReveal, true)
    listen(ta, 'wheel', cancelReveal)
    listen(ta, 'pointerdown', cancelReveal)
    listen(ta, 'keydown', onKeydown, true)
    listen(ta, 'compositionstart', () => { composing = true; reset() }, true)
    listen(ta, 'compositionend', () => { composing = false; schedule() })
    listen(ta, 'input', e => {
      if (e.isComposing) reset()
      else schedule()
      keepCaretInView()
      position()
    })
    listen(ta, 'focus', schedule)
    listen(ta, 'blur', () => { composing = false; cancelReveal(); reset() })
    for (const event of ['keyup', 'mouseup', 'select', 'selectionchange']) listen(ta, event, onMovement)
    listen(document, 'selectionchange', () => { if (document.activeElement === ta) onMovement() })
    listen(window, 'resize', position)
    listen(window, 'scroll', e => { if (e.target !== mirror) position() }, true)
    const resize = new ResizeObserver(position)
    resize.observe(ta)
    resize.observe(pane)
    resize.observe(stage)
    const attributes = new MutationObserver(position)
    for (const node of [ta, pane, stage]) attributes.observe(node, { attributes: true, attributeFilter: ['style', 'class'] })

    async function refresh() {
      const id = ++configRevision
      try {
        const saved = await api.getLocalAiConfig()
        if (id !== configRevision) return
        config = saved
        const prefs = writer()?.prefs
        if (prefs) prefs.lineHeight = saved.editorLineHeight ?? 2.1
        schedule()
      } catch { paintPill('無法讀取本機設定。') }
    }
    async function save(patch) {
      const id = ++configRevision
      const saved = await api.saveLocalAiConfig(patch)
      if (id !== configRevision) return
      config = saved
      const prefs = writer()?.prefs
      if (prefs) {
        prefs.geminiApiKey = saved.geminiApiKey
        prefs.geminiModel = saved.geminiModel
        prefs.lineHeight = saved.editorLineHeight ?? 2.1
      }
      schedule()
    }
    toggle.onclick = async () => {
      toggle.disabled = true
      try { await save({ ghostCompleteEnabled: !config.ghostCompleteEnabled }) }
      catch { paintPill('無法儲存本機設定。') }
    }
    gear.onclick = () => { if (config) openDialog(dialog, config, save) }
    const unsubscribe = api.onLocalAiConfigChanged?.(refresh)
    position()
    paintPill()
    refresh()

    return () => {
      ++configRevision
      cancelReveal()
      reset()
      unsubscribe?.()
      listeners.abort()
      resize.disconnect()
      attributes.disconnect()
      dialog.close()
      for (const node of [pill, mirror, meter, dialog]) node.remove()
    }
  }

  function createDialog() {
    const dialog = element('dialog', 'vega-ghost-dialog', `
      <form autocomplete="off">
        <header>
          <h2 id="vg-title"><span aria-hidden="true">✦</span> 靈感續寫</h2>
          <button class="vg-close" type="button" aria-label="關閉設定">×</button>
        </header>
        <div class="vg-label">
          <label for="vg-key">Gemini API Key</label>
          <small class="vg-saved">已永久儲存於本機裝置</small>
        </div>
        <div class="vg-key-row">
          <input id="vg-key" type="password" autocomplete="off" spellcheck="false">
          <button type="button" class="vg-show">顯示</button>
          <button type="button" class="vg-clear">清空</button>
        </div>
        <p>金鑰也會存入 Vega 偏好設定，可能隨資料庫同步至 Google 雲端硬碟。</p>
        <label for="vg-model">Gemini 模型</label>
        <input id="vg-model" list="vg-models" spellcheck="false" required>
        <div class="vg-model-presets" role="group" aria-label="快速選擇 Gemini 模型"></div>
        <datalist id="vg-models">
          <option value="gemini-2.5-flash" label="2.5 Flash（免費推薦）"></option>
          <option value="gemini-2.5-flash-lite" label="2.5 Flash-Lite"></option>
          <option value="gemini-3-flash-preview" label="3 Flash"></option>
          <option value="gemini-2.5-pro" label="2.5 Pro"></option>
          <option value="gemini-3.1-pro-preview" label="3.1 Pro"></option>
        </datalist>
        <div class="vg-label">
          <label for="vg-delay">停頓觸發時間</label>
          <output for="vg-delay"></output>
        </div>
        <input type="range" id="vg-delay" min="0.8" max="5" step="0.1">
        <div class="vg-label">
          <label for="vg-line-height">編輯器行距</label>
          <output for="vg-line-height"></output>
        </div>
        <input type="range" id="vg-line-height" min="1.5" max="2.8" step="0.05">
        <label class="vg-enabled"><input type="checkbox" id="vg-enabled">啟用停頓自動續寫</label>
        <p>停筆後，Vega 會將游標附近的文字、書名、章名、作品設定集、思維導圖摘要及相符的知識星圖筆記摘錄傳送至 Gemini。按 Enter 採納，按 Esc 略過。</p>
        <div class="vg-status" role="status"></div>
        <footer>
          <button type="button" class="vg-test">測試連線</button>
          <button type="submit" class="vg-save">儲存設定</button>
        </footer>
      </form>`)
    dialog.setAttribute('aria-labelledby', 'vg-title')
    const presets = dialog.querySelector('.vg-model-presets')
    const model = dialog.querySelector('#vg-model')
    for (const option of dialog.querySelector('#vg-models').options) {
      const button = element('button', 'vg-model-preset')
      button.type = 'button'
      button.value = option.value
      button.textContent = option.label
      button.onclick = () => {
        model.value = button.value
        model.dispatchEvent(new Event('input', { bubbles: true }))
      }
      presets.append(button)
    }
    dialog.querySelector('.vg-close').onclick = () => dialog.close()
    dialog.onkeydown = e => e.stopPropagation()
    dialog.onclick = e => { if (e.target === dialog) dialog.close() }
    return dialog
  }

  function openDialog(dialog, config, save) {
    const find = selector => dialog.querySelector(selector)
    const key = find('#vg-key')
    const model = find('#vg-model')
    const delay = find('#vg-delay')
    const lineHeight = find('#vg-line-height')
    const stage = dialog.parentElement
    const enabled = find('#vg-enabled')
    const status = find('.vg-status')
    const test = find('.vg-test')
    const submit = find('.vg-save')
    const show = find('.vg-show')
    const badge = find('.vg-saved')
    const form = find('form')
    let closed = false, keyDirty = false, testRevision = 0
    key.value = config.geminiApiKey
    key.type = 'password'
    key.placeholder = '貼上 AIza... 開頭的 Gemini API Key'
    badge.hidden = !config.hasApiKey
    function invalidateTest() {
      ++testRevision
      test.disabled = false
      status.textContent = ''
    }
    key.oninput = () => {
      keyDirty = true
      invalidateTest()
      if (/\s/.test(key.value)) key.value = key.value.replace(/\s+/g, '')
      badge.hidden = !config.hasApiKey || key.value !== config.geminiApiKey
      if (key.value && (!key.value.startsWith('AIza') || key.value.length > 55 || key.value.includes('AIza', 4))) {
        status.textContent = '金鑰格式可能有誤或重複貼上，請按「清空」後只貼上一組 AIza 開頭的金鑰。'
      }
    }
    find('.vg-clear').onclick = () => {
      key.value = ''
      key.oninput()
      key.focus()
    }
    show.textContent = '顯示'
    show.onclick = () => {
      key.type = key.type === 'password' ? 'text' : 'password'
      show.textContent = key.type === 'text' ? '隱藏' : '顯示'
    }
    model.value = config.geminiModel || 'gemini-2.5-flash'
    model.oninput = () => {
      invalidateTest()
      const value = model.value.trim()
      for (const button of dialog.querySelectorAll('.vg-model-preset')) {
        button.setAttribute('aria-pressed', String(button.value === value))
      }
      model.setCustomValidity(/^[\w.-]+$/.test(value) ? '' : '請輸入模型名稱或從清單選擇。')
    }
    model.oninput()
    delay.value = config.ghostCompleteDelayMs / 1000
    delay.oninput = () => { find('output[for=vg-delay]').value = Number(delay.value).toFixed(1) + ' 秒' }
    delay.oninput()
    lineHeight.value = writer()?.prefs.lineHeight ?? config.editorLineHeight ?? 2.1
    lineHeight.oninput = () => {
      const value = Number(lineHeight.value)
      find('output[for=vg-line-height]').value = value.toFixed(2) + ' 倍'
      stage.style.setProperty('--vg-preview-height', value)
    }
    lineHeight.oninput()
    enabled.checked = config.ghostCompleteEnabled !== false
    status.textContent = ''
    test.disabled = submit.disabled = false
    const fields = () => ({
      ...(keyDirty ? { geminiApiKey: key.value.trim() } : {}),
      geminiModel: model.value.trim()
    })
    test.onclick = async () => {
      if (!model.reportValidity()) return
      const id = ++testRevision
      test.disabled = true
      status.textContent = '正在測試連線…'
      try {
        const result = await api.testGeminiInline(fields())
        if (!closed && id === testRevision) status.textContent = result.ok ? '連線成功' : result.error
      } catch { if (!closed && id === testRevision) status.textContent = '連線測試失敗。' }
      finally { if (!closed && id === testRevision) test.disabled = false }
    }
    form.onsubmit = async e => {
      e.preventDefault()
      submit.disabled = true
      try {
        await save({
          ...fields(), ghostCompleteEnabled: enabled.checked,
          editorLineHeight: Number(lineHeight.value),
          ghostCompleteDelayMs: Math.round(Number(delay.value) * 1000)
        })
        if (!closed) dialog.close()
      } catch {
        if (!closed) {
          status.textContent = '無法儲存設定，請檢查本機資料夾權限。'
          submit.disabled = false
        }
      }
    }
    dialog.onclose = () => {
      if (dialog.open) return
      closed = true
      key.value = ''
      key.type = 'password'
    }
    dialog.showModal()
  }

  // Vue replaces the workspace on navigation and hides the pane for preview.
  let active, dispose
  function discover() {
    const state = writer()
    if (state?.rightDrawer === 'ai') state.rightDrawer = null
    const next = document.querySelector(selector)
    if (active === next) return
    dispose?.()
    active = next
    dispose = next ? mount(next) : null
  }
  new MutationObserver(discover).observe(document.body, { childList: true, subtree: true })
  discover()
})()
