;(() => {
  'use strict'
  const pwa = window.__VEGA_PWA__
  const db = pwa.storage.dbCore
  const encoder = new TextEncoder(), decoder = new TextDecoder()
  function pick(accept) {
    return new Promise(resolve => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = accept
      input.hidden = true
      input.oncancel = input.onchange = () => {
        input.remove()
        resolve(input.files[0])
      }
      document.body.append(input)
      input.click()
    })
  }
  function triggerDownload(blob, fileName) {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = fileName
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 60000)
    return { canceled: false, filePath: fileName }
  }
  function decodeTextBuffer(bytes) {
    try {
      return { encoding: 'utf-8', content: new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n/g, '\n') }
    } catch {}
    const choices = ['big5','gb18030'].map(encoding => {
      const content = new TextDecoder(encoding).decode(bytes).replace(/\r\n/g, '\n')
      const common = content.match(/[的一了是我在不有和人這这他中大來来上個个國国到說说們们為为子地出道也時时年得你就那要下以生會会自著着去之過过家學学對对可她裡里後后小心多天而能好都然沒没有看起發发成只開开手點点前面樣样事作文字章節节測试試繁體体簡简書书小說碼码匯入你好世界，。！？、：「」]/g)
      return { encoding, content, score: (common?.length || 0) - (content.match(/\uFFFD/g)?.length || 0) * 50 }
    })
    const { encoding, content } = choices.sort((a,b) => b.score - a.score)[0]
    return { encoding, content }
  }

  // ZIP32, with the central directory as the source of sizes (including data descriptors).
  async function pack(entries) {
    const local = [], central = []
    let offset = 0, directorySize = 0
    if (entries.length > 65535) throw new Error('ZIP 檔案數量過多')
    for (const [path, text] of entries) {
      const name = encoder.encode(path.replaceAll('\\','/').replace(/^\/+/,''))
      const data = encoder.encode(text)
      let packed = data, method = 0
      if (typeof CompressionStream === 'function') {
        let compressor
        try { compressor = new CompressionStream('deflate-raw') } catch {}
        if (compressor) {
          packed = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(compressor)).arrayBuffer())
          method = 8
        }
      }
      if (name.length > 65535 || offset + packed.length + 30 + name.length > 0xffffffff) throw new Error('ZIP 檔案過大')
      const header = new DataView(new ArrayBuffer(30))
      header.setUint32(0, 0x04034b50, true)
      header.setUint16(4, 20, true)
      header.setUint16(6, 0x0800, true)
      header.setUint16(8, method, true)
      header.setUint16(12, 33, true)
      header.setUint32(14, crc32(data), true)
      header.setUint32(18, packed.length, true)
      header.setUint32(22, data.length, true)
      header.setUint16(26, name.length, true)
      const entry = new DataView(new ArrayBuffer(46))
      entry.setUint32(0, 0x02014b50, true)
      entry.setUint16(4, 20, true)
      new Uint8Array(entry.buffer).set(new Uint8Array(header.buffer, 4), 6)
      entry.setUint32(42, offset, true)
      local.push(header, name, packed)
      central.push(entry, name)
      offset += 30 + name.length + packed.length
      directorySize += 46 + name.length
    }
    const end = new DataView(new ArrayBuffer(22))
    end.setUint32(0, 0x06054b50, true)
    end.setUint16(8, entries.length, true)
    end.setUint16(10, entries.length, true)
    end.setUint32(12, directorySize, true)
    end.setUint32(16, offset, true)
    return new Blob([...local, ...central, end], { type: 'application/zip' })
  }
  async function inflate(raw, size) {
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
    const reader = stream.getReader(), data = new Uint8Array(size)
    let pos = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (pos + value.length > size) { await reader.cancel(); throw new Error('ZIP 容量過大') }
      data.set(value, pos)
      pos += value.length
    }
    return data.subarray(0, pos)
  }
  async function unpack(bytes, accept) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const u16 = pos => view.getUint16(pos, true), u32 = pos => view.getUint32(pos, true)
    let end = bytes.length - 22
    while (end >= 0 && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--
    if (end < 0) throw new Error('無效的 ZIP 檔案')
    let pos = u32(end + 16), remaining = 64 * 1024 * 1024
    const files = []
    for (let i = 0; i < u16(end + 10); i++) {
      if (u32(pos) !== 0x02014b50) throw new Error('ZIP 目錄損毀')
      const method = u16(pos+10), checksum = u32(pos+16), packed = u32(pos+20), size = u32(pos+24)
      const len = u16(pos+28), offset = u32(pos+42)
      const path = decoder.decode(bytes.subarray(pos+46, pos+46+len)).replaceAll('\\','/')
      pos += 46 + len + u16(pos+30) + u16(pos+32)
      if (path.split('/').some(p => !p || p.startsWith('.')) || !accept(path)) continue
      if (![0,8].includes(method) || size > remaining || u32(offset) !== 0x04034b50) throw new Error('不支援的 ZIP 格式或容量過大')
      const start = offset + 30 + u16(offset+26) + u16(offset+28)
      const raw = bytes.subarray(start, start + packed)
      const data = method === 8 ? await inflate(raw, size) : raw
      if (data.length !== size || crc32(data) !== checksum) throw new Error('ZIP 校驗失敗')
      remaining -= size
      files.push([path, decoder.decode(data)])
    }
    return files
  }
  async function extractMarkdownFromZip(bytes) {
    const entries = await unpack(bytes, path => /\.md$/i.test(path))
    return entries.map(([path, content]) => {
      const parts = path.split('/'), title = parts.pop().slice(0,-3)
      const tags = [...new Set([...content.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)].map(m => m[1]))].join(',')
      return { title, content, folder: parts.join('/') || 'Obsidian匯入', tags }
    })
  }

  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const cleanXml = text => String(text).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g,'')
    .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;')
  async function buildBookDocxBlob({ book, volumes, chapters }) {
    const paragraphs = []
    function paragraph(text, size = 24) {
      const style = size > 24 ? '<w:b/>' : ''
      paragraphs.push(`<w:p><w:r><w:rPr>${style}<w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${cleanXml(text)}</w:t></w:r></w:p>`)
    }
    paragraph(book.title, 40)
    if (book.author) paragraph('作者：' + book.author)
    for (const vol of volumes) {
      paragraph(vol.title, 34)
      for (const ch of chapters.filter(c => c.volume_id === vol.id)) {
        paragraph(ch.title, 30)
        for (const line of (ch.content || '').split(/\r?\n/)) paragraph(line)
      }
    }
    const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    const zip = await pack([
      ['[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${mime}.main+xml"/></Types>`],
      ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="word/document.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"/></Relationships>'],
      ['word/document.xml', `<w:document xmlns:w="${word}"><w:body>${paragraphs.join('')}<w:sectPr/></w:body></w:document>`]
    ])
    return new Blob([zip], { type: mime })
  }
  async function readDocx(bytes) {
    const [entry] = await unpack(bytes, path => path === 'word/document.xml')
    if (!entry) throw new Error('找不到 Word 文件正文')
    const xml = new DOMParser().parseFromString(entry[1], 'application/xml')
    if (xml.querySelector('parsererror')) throw new Error('Word 文件 XML 損毀')
    return [...xml.getElementsByTagNameNS('*', 'p')].map(p =>
      [...p.getElementsByTagName('*')].map(el => {
        if (el.localName === 't') return el.textContent
        if (el.localName === 'tab') return '\t'
        if (el.localName === 'br') return '\n'
        return ''
      }).join('')
    ).join('\n')
  }
  async function importDocument() {
    const file = await pick('.txt,.md,.docx,.json')
    if (!file) return { canceled: true }
    const result = { canceled: false, type: 'text', fileName: file.name.replace(/\.[^.]*$/, '') }
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (/\.json$/i.test(file.name)) return { ...result, type: 'backup_json', data: JSON.parse(decoder.decode(bytes)) }
    if (/\.docx$/i.test(file.name)) return { ...result, content: await readDocx(bytes) }
    return { ...result, ...decodeTextBuffer(bytes) }
  }
  async function importObsidianVault(onImportBatch = db.importNotesBatch) {
    const file = await pick('.zip,.json')
    if (!file) return { canceled: true }
    const files = /\.json$/i.test(file.name) ? JSON.parse(await file.text()) :
      await extractMarkdownFromZip(new Uint8Array(await file.arrayBuffer()))
    if (!Array.isArray(files)) throw new Error('無效的筆記陣列')
    const { count } = await onImportBatch(files)
    return { canceled: false, vaultDir: file.name, count }
  }
  function sanitizeFileName(name) {
    const clean = (name || 'untitled').replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').trim().replace(/^\.+/, "_").replace(/[. ]+$/, '') || 'untitled'
    return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(clean) ? '_' + clean : clean
  }

  const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0)
    return n
  })

  function crc32(buf) {
    let crc = -1
    for (const byte of buf) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8)
    return (crc ^ -1) >>> 0
  }

  function buildTxt(title, content) {
    return triggerDownload(new Blob([content], {type: 'text/plain;charset=utf-8'}), sanitizeFileName(title) + '.txt')
  }

  function buildChapterTxt(ch) {
    return buildTxt(ch.title, ch.title + '\n\n' + (ch.content || ''))
  }

  function buildBookTxt(data) {
    const lines = [data.book.title, `作者：${data.book.author || '我'}`, '']
    for (const vol of data.volumes) {
      lines.push(`\n========== ${vol.title} ==========\n`)
      const chs = data.chapters.filter((c) => c.volume_id === vol.id)
      for (const ch of chs) {
        lines.push(`\n${ch.title}\n`)
        lines.push(ch.content || '')
      }
    }
    return buildTxt(data.book.title, lines.join('\n'))
  }

  function buildBookBackupJson(data) {
    return triggerDownload(new Blob([JSON.stringify(data, null, 2)], {type:'application/json'}), sanitizeFileName(data.book.title) + '_backup.json')
  }

  async function exportToObsidianVault() {
    const notes = db.listNotes(), booksData = db.listBooks().map(b => db.exportBookFullData(b.id))
    const names = new Set(), files = []
    function add(folder, title, text) {
      const stem = folder + '/' + sanitizeFileName(title)
      let filename = stem + '.md'
      for (let n = 2; names.has(filename.toLowerCase()); n++) filename = stem + ' (' + n + ').md'
      names.add(filename.toLowerCase())
      files.push([filename, text || ''])
    }
    for (const n of notes) add('Notes/' + sanitizeFileName(n.folder || '未分類'), n.title, n.content)
    for (const {book, chapters, lore} of booksData) {
      const folder = 'Books/' + sanitizeFileName(book.title)
      for (const ch of chapters || []) add(folder, ch.title, '# ' + ch.title + '\n\n' + (ch.content || ''))
      for (const l of lore || []) add(folder + '/設定集', l.name, [
        '# ' + l.name, l.aliases && '> 別名：' + l.aliases,
        l.tags && l.tags.split(/[,，]/).map(t => '#' + t.trim()).join(' '), '', l.summary, '', l.details
      ].join('\n'))
    }
    const vaultPath = 'Vega_Obsidian_Vault.zip'
    triggerDownload(await pack(files), vaultPath)
    return { canceled: false, vaultPath, fileCount: files.length }
  }
  pwa.io = {
    pick, buildBookDocxBlob, extractMarkdownFromZip, decodeTextBuffer,
    api: {
      importDocument, importObsidianVault: () => importObsidianVault(), exportToObsidianVault,
      exportChapterTxt: id => buildChapterTxt(db.getChapter(id)),
      exportBookTxt: id => buildBookTxt(db.exportBookFullData(id)),
      exportBookBackup: id => buildBookBackupJson(db.exportBookFullData(id)),
      async exportBookDocx(id) {
        const data = db.exportBookFullData(id)
        return triggerDownload(await buildBookDocxBlob(data), sanitizeFileName(data.book.title) + '.docx')
      }
    }
  }
})()
