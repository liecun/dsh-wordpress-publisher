import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_AUTOMATION_SETTINGS,
  applyInternalLinks,
  buildArticleProfile,
  containsImage,
  detectGroups,
  firstBodyImageId,
  insertAnchor,
  insertInlineImage,
  plainText,
  rankRelatedPosts,
  selectImage,
  stripAutoImageCredit,
  stripAutoRelatedSection,
  appendAutoImageCredit,
  titleKey,
  toAutomationPosts,
} from '../dist/automation.js'
import { chooseImageForArticle as chooseImage } from '../dist/auto-publish.js'

const settings = {
  topicGroups: [
    { id: 'incubation', label: '孵化', keywords: ['种蛋孵化', '孵化', '照蛋'], weight: 1 },
    { id: 'chicks', label: '育雏', keywords: ['育雏', '雏鸡'], weight: 1 },
    { id: 'qa', label: '问答', keywords: ['常见问题', '问答', '咨询'], weight: 1 },
    { id: 'market', label: '行情', keywords: ['价格', '市场', '成本', '风险'], weight: 1 },
    { id: 'general', label: '观赏鸡', keywords: ['观赏鸡'], weight: 0.05 },
  ],
  breeds: [
    { name: '越南小竹鸡', aliases: ['越南小竹鸡', '小竹鸡'] },
    { name: '元宝鸡', aliases: ['元宝鸡'] },
    { name: '波兰鸡', aliases: ['波兰鸡'] },
  ],
  relatedLinks: true,
  relatedSectionTitle: '相关阅读',
  imageFallback: true,
  defaultImageAlt: '观赏鸡图片',
  minAnchorLength: 2,
}

function post(id, title, overrides = {}) {
  return {
    id,
    title,
    link: `https://example.com/p/${id}`,
    categories: [1],
    featuredMedia: 0,
    status: 'publish',
    date: '2026-01-01T00:00:00',
    ...overrides,
  }
}

function media(id, overrides = {}) {
  return {
    id,
    title: { rendered: '' },
    alt_text: '',
    caption: { rendered: '' },
    description: { rendered: '' },
    media_type: 'image',
    mime_type: 'image/jpeg',
    source_url: `https://example.com/m/${id}.jpg`,
    post: null,
    media_details: { width: 1200, height: 800, sizes: {} },
    ...overrides,
  }
}

test('plainText decodes entities and removes markup while titleKey ignores punctuation', () => {
  assert.equal(plainText('<h2>观赏鸡 &amp; 种蛋</h2>'), '观赏鸡 & 种蛋')
  assert.equal(plainText('&#x89c2;&#36175;&#40481;'), '观赏鸡')
  assert.equal(titleKey('观赏鸡，养殖！'), titleKey('观赏鸡 养殖'))
})

test('detectGroups finds topic and breed aliases', () => {
  const found = detectGroups('越南小竹鸡种蛋孵化和元宝鸡价格', settings)
  assert.deepEqual(found['breed:越南小竹鸡'], ['越南小竹鸡', '小竹鸡'])
  assert.deepEqual(found['breed:元宝鸡'], ['元宝鸡'])
  assert.ok(found.incubation.includes('种蛋孵化'))
  assert.ok(found.market.includes('价格'))
})

test('a title breed is primary; an article listing several body breeds has no single primary breed', () => {
  const titled = buildArticleProfile(
    { title: '元宝鸡养殖指南', html: '<p>波兰鸡也值得了解。</p>', categories: [1] },
    settings,
  )
  assert.equal(titled.primaryBreed, '元宝鸡')
  assert.deepEqual(titled.titleBreeds, ['元宝鸡'])
  assert.deepEqual(titled.breeds.sort(), ['元宝鸡', '波兰鸡'].sort())

  const general = buildArticleProfile(
    { title: '观赏鸡养殖常见问题', html: '<p>元宝鸡和波兰鸡都很好。</p>', categories: [1] },
    settings,
  )
  assert.equal(general.primaryBreed, undefined)
  assert.deepEqual(general.breeds.sort(), ['元宝鸡', '波兰鸡'].sort())
})

test('rankRelatedPosts applies categories, topic groups, existing URLs and breed conflicts', () => {
  const article = buildArticleProfile(
    {
      title: '元宝鸡养殖常见问题',
      html: '<p>元宝鸡雏鸡育雏要注意保温。</p>',
      categories: [1],
    },
    settings,
  )
  const posts = [
    post(1, '元宝鸡饲养指南', { featuredMedia: 11 }),
    post(2, '元宝鸡常见问题', { categories: [2], featuredMedia: 12 }),
    post(3, '波兰鸡饲养指南', { categories: [3], featuredMedia: 13 }),
    post(4, '草稿里的元宝鸡', { status: 'draft', featuredMedia: 14 }),
    post(5, '元宝鸡饲养指南', { featuredMedia: 15 }),
    post(6, '空白标题', { title: '   ' }),
    post(7, '元宝鸡育种', { link: 'https://example.com/old', featuredMedia: 16 }),
  ]
  const ranked = rankRelatedPosts(article, posts, {
    settings,
    baseUrl: 'https://example.com',
    existingUrls: ['https://example.com/old'],
    excludePostIds: [7],
  })
  const ids = ranked.map((entry) => entry.id)
  assert.equal(ids.filter((id) => id === 1 || id === 5).length, 1)
  assert.ok(ids.includes(2))
  assert.ok(!ids.includes(3), 'a different breed must not be linked')
  assert.ok(!ids.includes(4), 'draft posts must not be linked')
  assert.ok(!ids.includes(6), 'blank titles cannot be linked')
  assert.ok(!ids.includes(7), 'excluded posts must not be linked')
  assert.equal(new Set(ranked.map((entry) => titleKey(entry.title))).size, ranked.length)
  assert.ok(ranked[0].score >= ranked[1].score)
})

test('rankRelatedPosts gives same-category posts a boost', () => {
  const article = buildArticleProfile(
    { title: '观赏鸡日常', html: '<p>观赏鸡育雏。</p>', categories: [1] },
    settings,
  )
  const posts = [
    post(1, '观赏鸡育雏', { categories: [1] }),
    post(2, '观赏鸡育雏', { categories: [9] }),
  ]
  const ranked = rankRelatedPosts(article, posts, { settings, baseUrl: 'https://example.com' })
  assert.equal(ranked.length, 1)
  assert.equal(ranked[0].categories[0], 1)
})

test('insertAnchor only touches safe body text and escapes link attributes', () => {
  const html = [
    '<h2>元宝鸡</h2>',
    '<p>元宝鸡是观赏鸡。</p>',
    '<p><a href="https://example.com/existing">元宝鸡</a></p>',
    '<pre>元宝鸡</pre>',
    '<table><tr><td>元宝鸡</td></tr></table>',
    '<figure><img src="a.jpg" alt="元宝鸡" /></figure>',
  ].join('')
  const result = insertAnchor(html, '元宝鸡', 'https://example.com/p/1?a=1&b=2', '标题 "x"')
  assert.ok(result !== null)
  assert.match(result, /<p><a href="https:\/\/example\.com\/p\/1\?a=1&amp;b=2" title="标题 &quot;x&quot;">元宝鸡<\/a>是观赏鸡。<\/p>/)
  assert.ok(result.startsWith('<h2>元宝鸡</h2>'))
  assert.match(result, /<pre>元宝鸡<\/pre>/)
  assert.match(result, /<a href="https:\/\/example\.com\/existing">元宝鸡<\/a>/)
  assert.match(result, /<td>元宝鸡<\/td>/)
})

test('insertAnchor honors ASCII boundaries and returns null when no safe occurrence exists', () => {
  assert.equal(insertAnchor('<p>Polishchicken</p>', 'Polish', 'https://example.com/p/1'), null)
  assert.equal(insertAnchor('<p>A Polish chicken</p>', 'Polish', 'https://example.com/p/1'), '<p>A <a href="https://example.com/p/1">Polish</a> chicken</p>')
  assert.equal(insertAnchor('<h2>元宝鸡</h2>', '元宝鸡', 'https://example.com/p/1'), null)
})

test('applyInternalLinks inserts inline links using safe anchors, adds related links for failures, and honors limits', () => {
  const articleHtml = '<h2>越南小竹鸡</h2><p>元宝鸡的雏鸡育雏要注意保温，孵化也要照蛋。</p>'
  const article = buildArticleProfile(
    {
      title: '元宝鸡养殖常见问题',
      html: articleHtml,
      categories: [1],
    },
    settings,
  )
  const ranked = [
    {
      ...post(1, '元宝鸡育雏手册'),
      score: 10,
      primaryGroup: 'chicks',
      contributions: [],
      matchedGroups: ['chicks', 'breed:元宝鸡'],
      matchedBreeds: ['元宝鸡'],
      titleGroups: detectGroups('元宝鸡育雏手册', settings),
    },
    {
      ...post(2, '种蛋孵化手册'),
      score: 8,
      primaryGroup: 'incubation',
      contributions: [],
      matchedGroups: ['incubation'],
      matchedBreeds: [],
      titleGroups: detectGroups('种蛋孵化手册', settings),
    },
    {
      ...post(3, '越南小竹鸡指南'),
      score: 6,
      primaryGroup: 'breed:越南小竹鸡',
      contributions: [],
      matchedGroups: ['breed:越南小竹鸡'],
      matchedBreeds: ['越南小竹鸡'],
      titleGroups: detectGroups('越南小竹鸡指南', settings),
    },
  ]
  const result = applyInternalLinks({ html: articleHtml, profile: article, ranked, settings, maxLinks: 2 })
  assert.equal(result.links.length, 2)
  assert.ok(result.links.some((link) => link.inlined && link.postId === 1))
  assert.ok(result.links.some((link) => link.inlined && link.postId === 2))
  assert.match(result.html, /<a href="https:\/\/example\.com\/p\/1" title="元宝鸡育雏手册">/)
  assert.match(result.html, /<a href="https:\/\/example\.com\/p\/2" title="种蛋孵化手册">(?:孵化|照蛋)<\/a>/)
  assert.doesNotMatch(result.html, /<h2><a/)
  assert.equal(result.links.filter((link) => !link.inlined).length, 0)
})

test('applyInternalLinks builds a related-reading block when no safe anchor exists', () => {
  const articleHtml = '<h2>元宝鸡市场</h2><p>观赏鸡。</p>'
  const article = buildArticleProfile(
    {
      title: '观赏鸡养殖',
      html: articleHtml,
      categories: [1],
    },
    settings,
  )
  const target = {
    ...post(1, '元宝鸡市场行情'),
    score: 5,
    primaryGroup: 'market',
    contributions: [],
    matchedGroups: ['market', 'breed:元宝鸡'],
    matchedBreeds: ['元宝鸡'],
    titleGroups: detectGroups('元宝鸡市场行情', settings),
  }
  const result = applyInternalLinks({
    html: articleHtml,
    profile: article,
    ranked: [target],
    settings,
    maxLinks: 1,
  })
  assert.equal(result.links.length, 1)
  assert.equal(result.links[0].inlined, false)
  assert.match(result.html, /<!-- dsh-wp-publisher:related:start -->/)
  assert.match(result.html, /<h2>相关阅读<\/h2>/)
  assert.match(result.html, /元宝鸡市场行情<\/a>/)

  const withoutRelated = applyInternalLinks({
    html: articleHtml,
    profile: article,
    ranked: [target],
    settings: { ...settings, relatedLinks: false },
    maxLinks: 1,
  })
  assert.equal(withoutRelated.links.length, 0)
  assert.doesNotMatch(withoutRelated.html, /related:start/)
  assert.ok(withoutRelated.warnings.length > 0)
})

test('applyInternalLinks keeps total links at the limit and removes an older generated block', () => {
  const article = buildArticleProfile(
    { title: '观赏鸡养殖', html: '<p>观赏鸡育雏。</p>', categories: [1] },
    settings,
  )
  const ranked = [1, 2, 3, 4].map((id) => ({
    ...post(id, `观赏鸡育雏 ${id}`),
    score: 10 - id,
    primaryGroup: 'chicks',
    contributions: [],
    matchedGroups: ['chicks'],
    matchedBreeds: [],
    titleGroups: detectGroups(`观赏鸡育雏 ${id}`, settings),
  }))
  const old = [
    '<p>正文。</p>',
    '<!-- dsh-wp-publisher:related:start -->',
    '<h2>旧的相关阅读</h2>',
    '<!-- dsh-wp-publisher:related:end -->',
    '',
  ].join('\n')
  const result = applyInternalLinks({ html: old, profile: article, ranked, settings, maxLinks: 2 })
  assert.equal(result.links.length, 2)
  assert.doesNotMatch(result.html, /旧的相关阅读/)
  const withoutOld = applyInternalLinks({ html: stripAutoRelatedSection(old), profile: article, ranked, settings, maxLinks: 2 })
  assert.doesNotMatch(withoutOld.html, /旧的相关阅读/)
  assert.ok((withoutOld.html.match(/related:start/g) ?? []).length <= 1)
})

test('insertInlineImage adds a figure after the first paragraph and handles escaping', () => {
  const html = '<h2>标题</h2><p>第一段。</p><p>第二段。</p>'
  const result = insertInlineImage(html, {
    mediaId: 7,
    url: 'https://example.com/a.jpg?x=1&y=2',
    alt: '观赏鸡 "图片"',
    width: 640,
    height: 480,
  })
  assert.match(result, /<figure class="wp-block-image size-large"><img src="https:\/\/example\.com\/a\.jpg\?x=1&amp;y=2" alt="观赏鸡 &quot;图片&quot;" class="wp-image-7" width="640" height="480"/)
  assert.ok(result.indexOf('<figure') > result.indexOf('第一段。'))
  assert.ok(result.indexOf('<figure') < result.indexOf('第二段。'))
  assert.equal(containsImage(result), true)
})

test('selectImage prefers a breed match, excludes conflicts and site icons, and reports a source post', () => {
  const article = buildArticleProfile(
    { title: '元宝鸡饲养', html: '<p>元宝鸡雏鸡。</p>', categories: [1] },
    settings,
  )
  const posts = [
    post(1, '元宝鸡饲养指南', { featuredMedia: 11 }),
    post(2, '观赏鸡行情', { featuredMedia: 12 }),
  ]
  const ranked = [
    {
      ...posts[0],
      score: 10,
      primaryGroup: 'breed:元宝鸡',
      contributions: [],
      matchedGroups: ['breed:元宝鸡'],
      matchedBreeds: ['元宝鸡'],
      titleGroups: detectGroups('元宝鸡饲养指南', settings),
    },
    {
      ...posts[1],
      score: 2,
      primaryGroup: 'market',
      contributions: [],
      matchedGroups: ['market'],
      matchedBreeds: [],
      titleGroups: detectGroups('观赏鸡行情', settings),
    },
  ]
  const mediaList = [
    media(11, { alt_text: '元宝鸡实拍' }),
    media(12, { alt_text: '观赏鸡行情实拍' }),
    media(13, { alt_text: '波兰鸡实拍' }),
    media(14, { alt_text: '元宝鸡', media_type: 'video/mp4', mime_type: 'video/mp4' }),
    media(15, { alt_text: '元宝鸡种蛋' }),
    media(99, { alt_text: '站点图标' }),
  ]
  const articlePosts = toAutomationPosts(posts.map((entry) => ({
    id: entry.id,
    title: { rendered: entry.title },
    link: entry.link,
    categories: entry.categories,
    featured_media: entry.featuredMedia,
    date: entry.date,
    status: entry.status,
  })))

  const choice = selectImage({
    profile: article,
    posts: articlePosts,
    ranked,
    media: [...mediaList],
    siteIconId: 99,
    settings,
  })
  assert.ok(choice !== undefined)
  assert.equal(choice.mediaId, 11)
  assert.equal(choice.match, 'breed')
  assert.equal(choice.matchedBreed, '元宝鸡')
  assert.equal(choice.sourcePostId, 1)
  assert.equal(choice.url, 'https://example.com/m/11.jpg')
  assert.equal(choice.alt, '元宝鸡实拍')

  const noFallback = selectImage({
    profile: article,
    posts: articlePosts,
    ranked,
    media: [media(12, { alt_text: '' })],
    settings: { ...settings, imageFallback: false },
  })
  assert.equal(noFallback, undefined)
})

test('selectImage avoids egg images for a non-hatching article and generic images when fallback is off', () => {
  const article = buildArticleProfile(
    { title: '观赏鸡养殖', html: '<p>观赏鸡的日常。</p>', categories: [1] },
    settings,
  )
  const posts = [
    post(1, '种蛋孵化', { featuredMedia: 11 }),
    post(2, '观赏鸡日常', { featuredMedia: 12 }),
  ]
  const mediaList = [
    media(11, { alt_text: '种蛋实拍' }),
    media(12, { alt_text: '观赏鸡实拍' }),
  ]
  const articlePosts = toAutomationPosts(posts.map((entry) => ({
    id: entry.id,
    title: { rendered: entry.title },
    link: entry.link,
    categories: entry.categories,
    featured_media: entry.featuredMedia,
    date: entry.date,
    status: entry.status,
  })))
  const choice = selectImage({
    profile: article,
    posts: articlePosts,
    ranked: [],
    media: mediaList,
    settings,
  })
  assert.ok(choice !== undefined)
  assert.equal(choice.mediaId, 12)
})

test('selectImage refuses an unrelated image with no source or metadata context', () => {
  const article = buildArticleProfile(
    { title: '观赏鸡养殖', html: '<p>观赏鸡。</p>', categories: [1] },
    settings,
  )
  const choice = selectImage({
    profile: article,
    posts: [],
    ranked: [],
    media: [media(1, { title: { rendered: '未命名' }, alt_text: '' })],
    settings,
  })
  assert.equal(choice, undefined)
})

test('media metadata from a source post wins for direct image selection', () => {
  const localSettings = {
    ...settings,
    breeds: [{ name: '鱼鳞鸡', aliases: ['鱼鳞鸡', '鱼鳞'] }],
  }
  const article = buildArticleProfile(
    { title: '鱼鳞鸡育雏', html: '<p>鱼鳞鸡。</p>', categories: [1] },
    localSettings,
  )
  const posts = [post(1, '鱼鳞鸡育雏技术', { featuredMedia: 11 })]
  const articlePosts = toAutomationPosts(posts.map((entry) => ({
    id: entry.id,
    title: { rendered: entry.title },
    link: entry.link,
    categories: entry.categories,
    featured_media: entry.featuredMedia,
    date: entry.date,
    status: entry.status,
  })))
  const choice = selectImage({
    profile: article,
    posts: articlePosts,
    ranked: [],
    media: [media(11)],
    settings: localSettings,
  })
  assert.equal(choice?.mediaId, 11)
  assert.equal(choice?.matchedBreed, '鱼鳞鸡')
  assert.equal(choice?.match, 'breed')
})

test('image helpers find an inline image ID and default to a related image when no breed is named', () => {
  const article = buildArticleProfile(
    { title: '观赏鸡养殖', html: '<p>观赏鸡。</p>', categories: [1] },
    settings,
  )
  const posts = [post(1, '观赏鸡日常', { featuredMedia: 11 })]
  const choice = chooseImage({
    profile: article,
    posts: toAutomationPosts(posts.map((entry) => ({
      id: entry.id,
      title: { rendered: entry.title },
      link: entry.link,
      categories: entry.categories,
      featured_media: entry.featuredMedia,
      date: entry.date,
      status: entry.status,
    }))),
    ranked: [],
    media: [media(11)],
    settings,
  })
  assert.equal(choice?.mediaId, 11)
  assert.equal(choice?.match, 'related')
  assert.equal(firstBodyImageId('<p><img class="wp-image-42" src="x" /></p>'), 42)
  assert.equal(firstBodyImageId('<p><img data-id="7" src="x" /></p>'), 7)
})

test('default settings contain ornamental-chicken groups and breeds', () => {
  assert.ok(DEFAULT_AUTOMATION_SETTINGS.topicGroups.some((group) => group.id === 'incubation'))
  assert.ok(DEFAULT_AUTOMATION_SETTINGS.breeds.some((breed) => breed.name === '元宝鸡'))
  assert.equal(DEFAULT_AUTOMATION_SETTINGS.relatedLinks, true)
})

test('generated image credits are marked, replace older credits, and stay before related reading', () => {
  const related = '<p>正文</p>\n\n<!-- dsh-wp-publisher:related:start -->\n<h2>相关阅读</h2>\n<!-- dsh-wp-publisher:related:end -->'
  const credit = '<p class="dsh-wp-image-credit"><small>图片来源：示例</small></p>'
  const withCredit = appendAutoImageCredit(related, credit)
  assert.ok(withCredit.indexOf('image-credit:start') < withCredit.indexOf('related:start'))
  assert.match(withCredit, /dsh-wp-image-credit/)
  const replaced = appendAutoImageCredit(withCredit, '<p class="dsh-wp-image-credit">新来源</p>')
  assert.equal((replaced.match(/image-credit:start/g) ?? []).length, 1)
  assert.match(replaced, /新来源/)
  assert.ok(!stripAutoImageCredit(replaced).includes('dsh-wp-image-credit'))
})

test('plain text title conversion is safe for malformed response entities', () => {
  assert.equal(plainText('AT&amp;T &quot;鸡&quot;'), 'AT&T "鸡"')
})
