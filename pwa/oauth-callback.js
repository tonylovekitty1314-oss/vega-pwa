;(() => {
  'use strict'
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''))
  const query = new URLSearchParams(location.search)
  history.replaceState(null, '', location.pathname)
  const raw = localStorage.getItem('vega_pwa_oauth_state')
  localStorage.removeItem('vega_pwa_oauth_state')
  const message = document.querySelector('[role=status]')
  message.textContent = '授權驗證失敗或已逾時，請關閉此視窗返回 Vega 重試'
  let saved
  try { saved = JSON.parse(raw) } catch { return }
  const param = k => hash.get(k) ?? query.get(k)
  const state = param('state')
  const age = Date.now() - saved?.createdAt
  if (!state || state !== saved?.state || !(age >= 0 && age <= 300000)) return
  const result = { type: 'vega:pwa-oauth-result', state }
  for (const name of ['access_token','expires_in','scope','error','error_description']) result[name] = param(name)
  if (saved.mode === 'redirect') {
    sessionStorage.setItem('vega_pwa_oauth_redirect_result', JSON.stringify(result))
    location.replace('./')
  } else if (saved.mode === 'popup') {
    if (!result.error && result.access_token) message.textContent = '✓ Google 授權已完成，您可以關閉此分頁返回 Vega'
    try { window.opener?.postMessage(result, location.origin) } catch {}
    try {
      const channel = new BroadcastChannel('vega_pwa_oauth')
      channel.postMessage(result)
      channel.close()
    } catch {}
    const key = 'vega_pwa_oauth_popup_result'
    localStorage.setItem(key, JSON.stringify(result))
    localStorage.removeItem(key)
    window.close()
  }
})()
