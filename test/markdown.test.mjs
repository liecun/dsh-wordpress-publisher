import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMarkdownToHtml } from '../lib/markdown.js'

test('renders headings, emphasis, lists, and blockquotes', () => {
  const html = renderMarkdownToHtml([
    '# 标题',
    '',
    '> 引用内容',
    '',
    '- **粗体**：第一项',
    '- *斜体*：第二项',
    '',
    '## 小节',
    '',
    '正文段落。',
  ].join('\n'))

  assert.match(html, /<h1>标题<\/h1>/)
  assert.match(html, /<blockquote>\n<p>引用内容<\/p>\n<\/blockquote>/)
  assert.match(html, /<ul>\n<li><strong>粗体<\/strong>：第一项<\/li>/)
  assert.match(html, /<li><em>斜体<\/em>：第二项<\/li>/)
  assert.match(html, /<h2>小节<\/h2>/)
  assert.match(html, /<p>正文段落。<\/p>/)
})

test('renders tables, code, links, images, and rules', () => {
  const html = renderMarkdownToHtml([
    '| 品种 | 亮点 |',
    '| --- | --- |',
    '| 元宝鸡 | 体型娇小 |',
    '',
    '```js',
    'const safe = "<b>"',
    '```',
    '',
    'Inline `a < b`.',
    '',
    '[站点](https://example.com "示例") 和 <https://example.org>',
    '',
    '![图片](https://example.com/pic.png)',
    '',
    '---',
  ].join('\n'))

  assert.match(html, /<table>\n<thead>\n<tr><th>品种<\/th><th>亮点<\/th><\/tr>\n<\/thead>/)
  assert.match(html, /<td>元宝鸡<\/td><td>体型娇小<\/td>/)
  assert.match(html, /<pre><code class="language-js">const safe = &quot;&lt;b&gt;&quot;<\/code><\/pre>/)
  assert.match(html, /<code>a &lt; b<\/code>/)
  assert.match(html, /<a href="https:\/\/example.com" title="示例">站点<\/a>/)
  assert.match(html, /<a href="https:\/\/example.org">https:\/\/example.org<\/a>/)
  assert.match(html, /<img src="https:\/\/example.com\/pic.png" alt="图片" \/>/)
  assert.match(html, /<hr \/>/)
})

test('preserves an ordered list start number and nested lists', () => {
  const ordered = renderMarkdownToHtml('3. Third\n4. Fourth')
  assert.match(ordered, /<ol start="3">/)
  assert.match(ordered, /<li>Third<\/li>/)

  const nested = renderMarkdownToHtml('- Parent\n  - Child one\n  - Child two\n- Next')
  assert.match(nested, /<li><p>Parent<\/p>\n<ul>\n<li>Child one<\/li>\n<li>Child two<\/li>\n<\/ul><\/li>/)
  assert.match(nested, /<li>Next<\/li>/)
})

test('escapes raw HTML and rejects unsafe link targets', () => {
  const html = renderMarkdownToHtml([
    'Hello <script>alert(1)</script>',
    '',
    '[x](javascript:alert(1)) and ![a](data:image/png;base64,xx)',
  ].join('\n'))

  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(html, /<a href="#">x<\/a>/)
  assert.match(html, /<img src="#" alt="a" \/>/)
})

test('supports setext headings and inline line breaks', () => {
  const html = renderMarkdownToHtml('Title\n=====\n\nSub\n---\n\n第一行\n第二行')
  assert.match(html, /<h1>Title<\/h1>/)
  assert.match(html, /<h2>Sub<\/h2>/)
  assert.match(html, /<p>第一行<br \/>第二行<\/p>/)
})

test('converts the first part of a real article without leaving Markdown markers', () => {
  const html = renderMarkdownToHtml([
    '# 观赏鸡养护全指南',
    '',
    '> 适合发布在观赏鸡网站。',
    '',
    '## 一、选购',
    '',
    '- **先看精神状态。** 健康的鸡眼神明亮。',
    '',
    '| 品种 | 特点 |',
    '| --- | --- |',
    '| 元宝鸡 | 温顺亲人 |',
  ].join('\n'))

  assert.match(html, /<h1>观赏鸡养护全指南<\/h1>/)
  assert.match(html, /<strong>先看精神状态。<\/strong>/)
  assert.match(html, /<td>元宝鸡<\/td><td>温顺亲人<\/td>/)
  assert.doesNotMatch(html, /\*\*|^#|^>|^\|/m)
})
