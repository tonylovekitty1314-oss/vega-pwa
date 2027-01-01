// A missing table or malformed outline must not hide the other sources.
function optional(read, fallback) {
  try { return read() ?? fallback } catch { return fallback }
}

const compact = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
const terms = value => (Array.isArray(value) ? value : String(value || '').split(/[,，、|;；\n]/))
  .map(compact).filter(Boolean)
const clip = (text, size) => text.length <= size ? text : text.slice(0, size - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'

function loreLines(items, prefix, mentioned) {
  const matches = [], others = []
  for (const item of items) {
    const name = compact(item?.name)
    if (!name) continue
    const aliases = terms(item.aliases)
    const names = [name, ...aliases].map(s => s.toLowerCase())
    const match = names.some(term => prefix.includes(term))
    if (match) names.forEach(term => mentioned.add(term))
    const list = match ? matches : others
    if (list.length >= 6) continue
    const label = '[' + (compact(item.category) || '設定') + '] ' + name +
      (aliases.length ? ' (' + aliases.join('、') + ')' : '')
    const info = [item.summary, item.details].map(compact).filter(Boolean).join(' / ')
    list.push(clip(label + (info ? ': ' + info : ''), 149))
  }
  return matches.concat(others).slice(0, 6).join('\n')
}

function outline(map) {
  if (!map) return ''
  const root = map.data ?? (typeof map.data_json === 'string' ? JSON.parse(map.data_json) : map.data_json)
  let result = '', visited = 0
  function visit(node, depth) {
    if (!node || depth > 16) return
    const label = compact(node.text)
    if (label) result += (result ? '\n' : '') + '  '.repeat(depth) + clip(label, 100)
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (result.length >= 450 || ++visited > 256) break
        visit(child, depth + 1)
      }
    }
  }
  visit(root, 0)
  return clip(result, 450)
}

function noteLines(notes, prefix, chapter, mentioned) {
  const lines = []
  for (const note of notes) {
    const title = compact(note?.title)
    if (!title) continue
    const labels = [title, ...terms(note.tags)].map(s => s.replace(/^#/, '').toLowerCase())
    if (!labels.some(s => s && (prefix.includes(s) || chapter.includes(s) || mentioned.has(s) ||
      (chapter && s.includes(chapter))))) continue
    lines.push(clip('《' + title + '》' + compact(note.content), 166))
    if (lines.length === 3) break
  }
  return lines.join('\n')
}

function buildInlineMemoryContext(db, { bookId, chapterId, prefix, chapterTitle } = {}) {
  if (!bookId) return ''
  const recent = compact(typeof prefix === 'string' ? prefix.slice(-1500) : '').toLowerCase()
  let chapter = compact(chapterTitle)
  if (!chapter && chapterId) {
    const row = optional(() => db.getChapter(chapterId, { metadataOnly: true }))
    if (row?.book_id === bookId) chapter = compact(row.title)
  }
  const mentioned = new Set()
  const lore = optional(() => loreLines(db.listLore(bookId), recent, mentioned), '')
  const map = optional(() => outline(db.getMindmap(bookId, { create: false })), '')
  const notes = optional(() => noteLines(db.listNotes({ excerpts: true }), recent, chapter.toLowerCase(), mentioned), '')
  return [
    lore && '人物／世界觀設定集\n' + lore,
    map && '作品思維導圖總綱\n' + map,
    notes && '知識星圖相關筆記\n' + notes
  ].filter(Boolean).join('\n')
}

if (typeof module !== 'undefined' && module.exports) module.exports = { buildInlineMemoryContext }
else globalThis.__VEGA_CORE__ = Object.assign(globalThis.__VEGA_CORE__ || {}, { buildInlineMemoryContext })
