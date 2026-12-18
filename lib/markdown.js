const TOKEN_OPEN = '\uE000'
const TOKEN_CLOSE = '\uE001'
const FENCE_OPEN = '\uE002'
const FENCE_CLOSE = '\uE003'
const LIST_ITEM_RE = /^([ \t]*)([*+-]|\d+[.)])[ \t]+(.*)$/
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/
const HR_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/
const FENCE_LINE_RE = /^\s*\uE002(\d+)\uE003\s*$/
const BLOCKQUOTE_RE = /^ {0,3}>/

/** Escape text for HTML text and attribute positions. */
export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Only allow URL schemes and relative forms that are safe in post content. */
function safeUrl(value) {
  const url = String(value ?? '').trim()
  if (url.length === 0) return '#'
  const compact = url.replace(/[\u0000-\u0020]+/g, '')
  if (/^(?:javascript|vbscript|data|file):/i.test(compact)) return '#'
  if (/^(?:https?:|mailto:|tel:|ftp:|\/\/|\/|#|\.{0,2}\/)/i.test(url)) return url
  if (!url.includes(':')) return url
  return '#'
}

function indentColumns(whitespace) {
  let columns = 0
  for (const char of whitespace) columns += char === '\t' ? 4 : 1
  return columns
}

function leadingIndent(line) {
  return indentColumns(/^[ \t]*/.exec(line)?.[0] ?? '')
}

function stripIndent(line, maxColumns) {
  let index = 0
  let columns = 0
  while (index < line.length && columns < maxColumns) {
    const char = line[index]
    if (char === ' ') {
      index += 1
      columns += 1
    } else if (char === '\t') {
      index += 1
      columns += 4
    } else {
      break
    }
  }
  return line.slice(index)
}

function matchListItem(line) {
  const match = LIST_ITEM_RE.exec(line)
  if (match === null) return null
  const marker = match[2]
  return {
    indent: indentColumns(match[1]),
    marker,
    ordered: /\d/.test(marker),
    content: match[3],
  }
}

function splitTableCells(line) {
  let raw = line.trim()
  if (raw.startsWith('|')) raw = raw.slice(1)
  if (raw.endsWith('|')) raw = raw.slice(0, -1)
  const cells = []
  let current = ''
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]
    if (char === '\\' && raw[index + 1] === '|') {
      current += '|'
      index += 1
      continue
    }
    if (char === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  cells.push(current.trim())
  return cells
}

function isTableSeparator(line) {
  if (!line.includes('|')) return false
  const cells = splitTableCells(line)
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell))
}

function startsTableAt(lines, index) {
  return index + 1 < lines.length
    && lines[index].includes('|')
    && isTableSeparator(lines[index + 1])
}

function startsBlock(lines, index) {
  const line = lines[index]
  return FENCE_LINE_RE.test(line)
    || HEADING_RE.test(line)
    || HR_RE.test(line)
    || BLOCKQUOTE_RE.test(line)
    || /^ {0,3}(?:[*+-]|\d+[.)])[ \t]+/.test(line)
    || /^(?: {4}|\t)/.test(line)
    || startsTableAt(lines, index)
}

/** Inline Markdown for one paragraph, heading, table cell, or list item. */
function renderInline(input) {
  const tokens = []
  const token = value => {
    const index = tokens.length
    tokens.push(value)
    return `${TOKEN_OPEN}${index}${TOKEN_CLOSE}`
  }

  let text = String(input ?? '').replace(/[\uE000\uE001]/g, '')

  text = text.replace(/\\([\\`*_{}\[\]()#+\-.!>~|])/g, (_match, char) => token(escapeHtml(char)))

  text = text.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_match, _ticks, code) => {
    return token(`<code>${escapeHtml(code.trim())}</code>`)
  })

  text = text.replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/g, (_match, url) => {
    const href = escapeHtml(safeUrl(url))
    return token(`<a href="${href}">${escapeHtml(url)}</a>`)
  })

  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (_match, alt, url, title) => {
    const titleAttr = title === undefined ? '' : ` title="${escapeHtml(title)}"`
    return token(`<img src="${escapeHtml(safeUrl(url))}" alt="${escapeHtml(alt)}"${titleAttr} />`)
  })

  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (_match, label, url, title) => {
    const titleAttr = title === undefined ? '' : ` title="${escapeHtml(title)}"`
    return token(`<a href="${escapeHtml(safeUrl(url))}"${titleAttr}>${renderInline(label)}</a>`)
  })

  text = escapeHtml(text)

  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>')
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
  text = text.replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1<em>$2</em>')
  text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>')
  text = text.replace(/\n/g, '<br />')

  return text.replace(new RegExp(`${TOKEN_OPEN}(\\d+)${TOKEN_CLOSE}`, 'g'), (_match, index) => {
    return tokens[Number(index)] ?? ''
  })
}

function renderTable(lines, start, state) {
  const header = splitTableCells(lines[start])
  let index = start + 2
  const rows = []
  while (index < lines.length && lines[index].trim() !== '' && lines[index].includes('|')) {
    rows.push(splitTableCells(lines[index]))
    index += 1
  }

  const cells = (row, tag) => header.map((_unused, column) => {
    return `<${tag}>${renderInline(row[column] ?? '', state)}</${tag}>`
  }).join('')

  const head = `<tr>${cells(header, 'th')}</tr>`
  const body = rows.map(row => `<tr>${cells(row, 'td')}</tr>`).join('\n')
  return {
    html: `<table>\n<thead>\n${head}\n</thead>\n<tbody>\n${body}\n</tbody>\n</table>`,
    next: index,
  }
}

function renderList(lines, start, state) {
  const first = matchListItem(lines[start])
  const baseIndent = first.indent
  const ordered = first.ordered
  const items = []
  let index = start

  while (index < lines.length) {
    const item = matchListItem(lines[index])
    if (item === null || item.indent !== baseIndent || item.ordered !== ordered) break

    const content = [item.content]
    index += 1

    while (index < lines.length) {
      const line = lines[index]
      if (line.trim() === '') {
        let lookahead = index + 1
        while (lookahead < lines.length && lines[lookahead].trim() === '') lookahead += 1
        if (lookahead >= lines.length) {
          index = lookahead
          break
        }
        const following = lines[lookahead]
        const nextItem = matchListItem(following)
        const nextIsSameList = nextItem !== null && nextItem.indent === baseIndent && nextItem.ordered === ordered
        if (nextIsSameList || leadingIndent(following) > baseIndent) {
          content.push('')
          index += 1
          continue
        }
        break
      }

      const nextItem = matchListItem(line)
      if (nextItem !== null && nextItem.indent === baseIndent && nextItem.ordered === ordered) break

      const indent = leadingIndent(line)
      if (indent <= baseIndent) break

      content.push(stripIndent(line, Math.min(indent, baseIndent + 2)))
      index += 1
    }

    while (content.length > 0 && content[content.length - 1].trim() === '') content.pop()
    items.push(content)

    if (index >= lines.length) break
    const next = matchListItem(lines[index])
    if (next === null || next.indent !== baseIndent || next.ordered !== ordered) break
  }

  const tag = ordered ? 'ol' : 'ul'
  const startNumber = ordered ? Number.parseInt(first.marker, 10) : Number.NaN
  const startAttr = Number.isFinite(startNumber) && startNumber !== 1 ? ` start="${startNumber}"` : ''
  const renderedItems = items.map(contentLines => {
    if (contentLines.length === 1) return `<li>${renderInline(contentLines[0], state)}</li>`
    return `<li>${renderBlocks(contentLines, state)}</li>`
  }).join('\n')

  return {
    html: `<${tag}${startAttr}>\n${renderedItems}\n</${tag}>`,
    next: index,
  }
}

function renderBlocks(lines, state) {
  const html = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index]

    if (line.trim() === '') {
      index += 1
      continue
    }

    const fence = FENCE_LINE_RE.exec(line)
    if (fence !== null) {
      html.push(state.fences[Number(fence[1])] ?? '')
      index += 1
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading !== null) {
      const level = heading[1].length
      const content = (heading[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '')
      html.push(`<h${level}>${renderInline(content)}</h${level}>`)
      index += 1
      continue
    }

    if (HR_RE.test(line)) {
      html.push('<hr />')
      index += 1
      continue
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const inner = []
      while (index < lines.length) {
        const current = lines[index]
        if (BLOCKQUOTE_RE.test(current)) {
          inner.push(current.replace(/^ {0,3}>[ \t]?/, ''))
          index += 1
          continue
        }
        break
      }
      html.push(`<blockquote>\n${renderBlocks(inner, state)}\n</blockquote>`)
      continue
    }

    if (/^(?: {4}|\t)/.test(line)) {
      const code = []
      while (index < lines.length) {
        const current = lines[index]
        if (current.trim() === '') {
          code.push('')
          index += 1
          continue
        }
        if (!/^(?: {4}|\t)/.test(current)) break
        code.push(current.replace(/^(?: {4}|\t)/, ''))
        index += 1
      }
      while (code.length > 0 && code[code.length - 1] === '') code.pop()
      html.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`)
      continue
    }

    if (startsTableAt(lines, index)) {
      const table = renderTable(lines, index, state)
      html.push(table.html)
      index = table.next
      continue
    }

    if (/^ {0,3}(?:[*+-]|\d+[.)])[ \t]+/.test(line)) {
      const list = renderList(lines, index, state)
      html.push(list.html)
      index = list.next
      continue
    }

    if (index + 1 < lines.length && /^ {0,3}(=+|-+)[ \t]*$/.test(lines[index + 1]) && line.trim() !== '') {
      const level = lines[index + 1].trim().startsWith('=') ? 1 : 2
      html.push(`<h${level}>${renderInline(line.trim())}</h${level}>`)
      index += 2
      continue
    }

    const paragraph = []
    while (index < lines.length) {
      const current = lines[index]
      if (current.trim() === '') break
      if (paragraph.length > 0 && startsBlock(lines, index)) break
      paragraph.push(current.trim())
      index += 1
    }
    html.push(`<p>${renderInline(paragraph.join('\n'))}</p>`)
  }

  return html.join('\n')
}

/**
 * Convert the Markdown used by articles into post-safe HTML.
 *
 * Supports ATX and setext headings, paragraphs, emphasis, strikethrough,
 * fenced and indented code, blockquotes, ordered and unordered lists, GFM
 * tables, links, images, autolinks, and horizontal rules. Raw HTML is escaped
 * rather than passed through.
 */
export function renderMarkdownToHtml(markdown) {
  const fences = []
  let source = String(markdown ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\uE000-\uE003]/g, '')

  source = source.replace(/^ {0,3}(`{3,}|~{3,})[ \t]*([^\n]*)\n([\s\S]*?)^ {0,3}\1[ \t]*$/gm, (_match, _fence, info, code) => {
    const language = info.trim().split(/\s+/)[0].replace(/[^A-Za-z0-9_+-]/g, '')
    const className = language.length > 0 ? ` class="language-${language}"` : ''
    fences.push(`<pre><code${className}>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`)
    return `\n\n${FENCE_OPEN}${fences.length - 1}${FENCE_CLOSE}\n\n`
  })

  return renderBlocks(source.split('\n'), { fences }).trim()
}
