import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../dist/plugin.js'

const USERNAME = 'admin'
const APP_PASSWORD = 'abcd efgh ijkl mnop qrst uvwx'

const testDshHome = mkdtempSync(join(tmpdir(), 'dsh-wp-publisher-test-'))
process.env.DSH_HOME = testDshHome
after(() => rmSync(testDshHome, { recursive: true, force: true }))

function createContext() {
  const tools = []
  return {
    ctx: {
      tools: {
        register(definition) {
          tools.push(definition)
          return () => {}
        },
      },
      get() {
        return undefined
      },
      effect(callback) {
        return callback()
      },
    },
    tools,
  }
}

async function readJson(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const text = Buffer.concat(chunks).toString('utf8')
  return text === '' ? undefined : JSON.parse(text)
}

async function startMockWordPress() {
  const calls = []
  let baseUrl = ''
  const posts = [
    {
      id: 10,
      title: { raw: '元宝鸡育雏指南', rendered: '元宝鸡育雏指南' },
      content: { raw: '<p>元宝鸡育雏要点。</p>', rendered: '<p>元宝鸡育雏要点。</p>' },
      link: 'http://127.0.0.1/p/10',
      categories: [1],
      featured_media: 100,
      status: 'publish',
      date: '2026-01-01T00:00:00',
    },
    {
      id: 11,
      title: { raw: '元宝鸡饲料配方', rendered: '元宝鸡饲料配方' },
      content: { raw: '<p>元宝鸡饲料。</p>', rendered: '<p>元宝鸡饲料。</p>' },
      link: 'http://127.0.0.1/p/11',
      categories: [2],
      featured_media: 101,
      status: 'publish',
      date: '2026-01-02T00:00:00',
    },
    {
      id: 12,
      title: { raw: '波兰鸡饲养', rendered: '波兰鸡饲养' },
      content: { raw: '<p>波兰鸡。</p>', rendered: '<p>波兰鸡。</p>' },
      link: 'http://127.0.0.1/p/12',
      categories: [3],
      featured_media: 102,
      status: 'publish',
      date: '2026-01-03T00:00:00',
    },
    {
      id: 13,
      title: { raw: '旧标题', rendered: '旧标题' },
      content: { raw: '<p>元宝鸡育雏要点。</p>', rendered: '<p>元宝鸡育雏要点。</p>' },
      link: 'http://127.0.0.1/p/13',
      categories: [1],
      featured_media: 0,
      status: 'draft',
      date: '2026-01-04T00:00:00',
    },
  ]
  const media = [
    {
      id: 100,
      title: { raw: '元宝鸡', rendered: '元宝鸡' },
      alt_text: '',
      caption: { raw: '', rendered: '' },
      description: { raw: '', rendered: '' },
      media_type: 'image',
      mime_type: 'image/jpeg',
      source_url: 'http://127.0.0.1/m/100.jpg',
      post: 10,
      media_details: { width: 1200, height: 800, sizes: {} },
    },
    {
      id: 101,
      title: { raw: '波兰鸡', rendered: '波兰鸡' },
      alt_text: '波兰鸡',
      caption: { raw: '', rendered: '' },
      description: { raw: '', rendered: '' },
      media_type: 'image',
      mime_type: 'image/jpeg',
      source_url: 'http://127.0.0.1/m/101.jpg',
      post: 11,
      media_details: { width: 1200, height: 800, sizes: {} },
    },
    {
      id: 102,
      title: { raw: '站点图标', rendered: '站点图标' },
      alt_text: '站点图标',
      caption: { raw: '', rendered: '' },
      description: { raw: '', rendered: '' },
      media_type: 'image',
      mime_type: 'image/jpeg',
      source_url: 'http://127.0.0.1/m/102.jpg',
      post: null,
      media_details: { width: 512, height: 512, sizes: {} },
    },
    {
      id: 999,
      title: { raw: '站点图标', rendered: '站点图标' },
      alt_text: '站点图标',
      caption: { raw: '', rendered: '' },
      description: { raw: '', rendered: '' },
      media_type: 'image',
      mime_type: 'image/jpeg',
      source_url: 'http://127.0.0.1/m/999.jpg',
      post: null,
      media_details: { width: 512, height: 512, sizes: {} },
    },
  ]

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    const body = request.method === 'POST' && request.headers['content-type']?.includes('application/json')
      ? await readJson(request)
      : undefined
    calls.push({
      method: request.method,
      pathname: url.pathname,
      query: Object.fromEntries(url.searchParams),
      authorization: request.headers.authorization,
      body,
    })

    const json = (status, value, headers = {}) => {
      response.writeHead(status, { 'Content-Type': 'application/json', ...headers })
      response.end(JSON.stringify(value))
    }

    if (url.pathname === '/wp-json/' && request.method === 'GET') {
      json(200, { name: 'Test Site', url: baseUrl, site_icon: 999 })
      return
    }
    if (url.pathname === '/wp-json/wp/v2/users/me' && request.method === 'GET') {
      json(200, { id: 7, name: 'Test User', slug: 'test-user' })
      return
    }
    if (url.pathname === '/wp-json/wp/v2/categories' && request.method === 'GET') {
      json(200, [{ id: 1, name: '元宝鸡', count: 2, parent: 0 }])
      return
    }
    if (url.pathname === '/wp-json/wp/v2/posts' && request.method === 'GET') {
      const filterStatus = url.searchParams.get('status')
      const filterSearch = url.searchParams.get('search')?.toLowerCase() ?? ''
      let matching = posts.filter((post) => filterStatus === undefined || post.status === filterStatus)
      if (filterSearch !== '') {
        matching = matching.filter((post) => {
          const haystack = `${post.title.rendered} ${post.content?.rendered ?? ''}`.toLowerCase()
          return haystack.includes(filterSearch)
        })
      }
      const page = Number(url.searchParams.get('page') ?? '1')
      const perPage = Number(url.searchParams.get('per_page') ?? '10')
      const start = (page - 1) * perPage
      json(200, matching.slice(start, start + perPage), {
        'X-WP-Total': String(matching.length),
        'X-WP-TotalPages': String(Math.max(1, Math.ceil(matching.length / perPage))),
      })
      return
    }
    const postGet = /^\/wp-json\/wp\/v2\/posts\/(\d+)$/.exec(url.pathname)
    if (postGet !== null && request.method === 'GET') {
      const post = posts.find((entry) => entry.id === Number(postGet[1]))
      if (post === undefined) {
        json(404, { code: 'rest_post_invalid_id', message: 'Invalid post ID.' })
        return
      }
      json(200, post)
      return
    }
    if (url.pathname === '/wp-json/wp/v2/posts' && request.method === 'POST') {
      const post = {
        id: 50,
        title: { raw: body.title, rendered: body.title },
        content: { raw: body.content, rendered: body.content },
        link: `${baseUrl}/p/50`,
        categories: body.categories ?? [1],
        featured_media: body.featured_media ?? 0,
        status: body.status ?? 'draft',
        date: '2026-02-01T00:00:00',
      }
      posts.push(post)
      json(201, post)
      return
    }
    if (url.pathname === '/wp-json/wp/v2/posts/13' && request.method === 'POST') {
      const post = posts.find((entry) => entry.id === 13)
      if (post === undefined) {
        json(404, { code: 'rest_post_invalid_id', message: 'Invalid post ID.' })
        return
      }
      if (body.title !== undefined) post.title = { raw: body.title, rendered: body.title }
      if (body.content !== undefined) post.content = { raw: body.content, rendered: body.content }
      if (body.status !== undefined) post.status = body.status
      if (body.featured_media !== undefined) post.featured_media = body.featured_media
      if (body.slug !== undefined) post.slug = body.slug
      json(200, post)
      return
    }
    if (url.pathname === '/wp-json/wp/v2/media' && request.method === 'GET') {
      const search = url.searchParams.get('search')?.toLowerCase() ?? ''
      const matching = media.filter((item) => search === '' || `${item.title.rendered} ${item.alt_text}`.toLowerCase().includes(search))
      json(200, matching, {
        'X-WP-Total': String(matching.length),
        'X-WP-TotalPages': '1',
      })
      return
    }
    const mediaGet = /^\/wp-json\/wp\/v2\/media\/(\d+)$/.exec(url.pathname)
    if (mediaGet !== null && request.method === 'GET') {
      const item = media.find((entry) => entry.id === Number(mediaGet[1]))
      if (item === undefined) {
        json(404, { code: 'rest_post_invalid_id', message: 'Invalid media ID.' })
        return
      }
      json(200, item)
      return
    }
    if (mediaGet !== null && request.method === 'POST') {
      const item = media.find((entry) => entry.id === Number(mediaGet[1]))
      if (item === undefined) {
        json(404, { code: 'rest_post_invalid_id', message: 'Invalid media ID.' })
        return
      }
      if (body.alt_text !== undefined) item.alt_text = body.alt_text
      json(200, item)
      return
    }
    json(404, { code: 'rest_no_route', message: 'Not found' })
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  baseUrl = `http://127.0.0.1:${address.port}`
  for (const post of posts) post.link = `${baseUrl}/p/${post.id}`
  return {
    baseUrl,
    calls,
    posts,
    media,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

function makePlugin(server, extraConfig = {}) {
  const { ctx, tools } = createContext()
  apply(ctx, {
    baseUrl: server.baseUrl,
    username: USERNAME,
    applicationPasswordEnv: 'WP_APP_PASSWORD',
    ...extraConfig,
  })
  return {
    auto: tools.find((tool) => tool.name === 'wordpress_auto_publish_post'),
    search: tools.find((tool) => tool.name === 'wordpress_search_content'),
  }
}

test('auto publish dry run searches the site and reports links and an image without writing', async () => {
  const server = await startMockWordPress()
  process.env.WP_APP_PASSWORD = APP_PASSWORD
  try {
    const { auto } = makePlugin(server)
    const result = await auto.execute({
      title: '元宝鸡育雏新手指南',
      content: '# 元宝鸡育雏\n\n元宝鸡雏鸡需要保温。',
      dry_run: true,
    }, { signal: AbortSignal.timeout(5_000) })

    assert.equal(result.applied, false)
    assert.equal(result.dryRun, true)
    assert.equal(result.operation, 'create')
    assert.equal(result.id, undefined)
    assert.equal(result.search.postsScanned, 3)
    assert.equal(result.image?.mediaId, 100)
    assert.equal(result.image?.featuredSet, true)
    assert.equal(result.image?.inlineInserted, false)
    assert.ok(result.internalLinks.length > 0)
    assert.ok(result.internalLinks.some((link) => link.inlined))
    assert.equal(server.calls.filter((call) => call.method === 'POST').length, 0)
  } finally {
    delete process.env.WP_APP_PASSWORD
    await server.close()
  }
})

test('auto publish creates a draft with links, a featured image and a filled alt text', async () => {
  const server = await startMockWordPress()
  process.env.WP_APP_PASSWORD = APP_PASSWORD
  try {
    const { auto } = makePlugin(server)
    const result = await auto.execute({
      title: '元宝鸡育雏新手指南',
      content: '# 元宝鸡育雏\n\n元宝鸡雏鸡需要保温。',
      categories: [1],
      max_internal_links: 2,
    }, { signal: AbortSignal.timeout(5_000) })

    assert.equal(result.applied, true)
    assert.equal(result.operation, 'create')
    assert.equal(result.id, 50)
    assert.equal(result.status, 'draft')
    assert.equal(result.image?.mediaId, 100)
    assert.equal(result.image?.altUpdated, true)

    const createCall = server.calls.find((call) => call.method === 'POST' && call.pathname === '/wp-json/wp/v2/posts')
    assert.ok(createCall !== undefined)
    assert.equal(createCall.body.status, 'draft')
    assert.equal(createCall.body.featured_media, 100)
    assert.match(createCall.body.content, /元宝鸡/)
    assert.ok(result.internalLinks.length <= 2)
    assert.match(createCall.body.content, /rel=|<a href=/)
    const mediaUpdate = server.calls.find((call) => call.pathname === '/wp-json/wp/v2/media/100' && call.method === 'POST')
    assert.ok(mediaUpdate !== undefined)
    assert.equal(mediaUpdate.body.alt_text, '元宝鸡观赏鸡图片')
  } finally {
    delete process.env.WP_APP_PASSWORD
    await server.close()
  }
})

test('auto publish updates an existing post while preserving its title and status', async () => {
  const server = await startMockWordPress()
  process.env.WP_APP_PASSWORD = APP_PASSWORD
  try {
    const { auto } = makePlugin(server)
    const result = await auto.execute({
      post_id: 13,
      content: '<p>元宝鸡育雏要点。</p>',
      content_format: 'html',
      max_internal_links: 1,
    }, { signal: AbortSignal.timeout(5_000) })

    assert.equal(result.applied, true)
    assert.equal(result.operation, 'update')
    assert.equal(result.id, 13)
    assert.equal(result.title, '旧标题')
    assert.equal(result.status, 'draft')
    assert.equal(result.image?.mediaId, 100)
    const updateCall = server.calls.find((call) => call.method === 'POST' && call.pathname === '/wp-json/wp/v2/posts/13')
    assert.ok(updateCall !== undefined)
    assert.equal(updateCall.body.featured_media, 100)
    assert.match(updateCall.body.content, /元宝鸡/)
    const ids = result.internalLinks.map((link) => link.postId)
    assert.ok(!ids.includes(13))
  } finally {
    delete process.env.WP_APP_PASSWORD
    await server.close()
  }
})

test('auto publish honors manual featured_media and skips automatic image search', async () => {
  const server = await startMockWordPress()
  process.env.WP_APP_PASSWORD = APP_PASSWORD
  try {
    const { auto } = makePlugin(server)
    const result = await auto.execute({
      title: '手动封面文章',
      content: '<p>元宝鸡育雏。</p>',
      content_format: 'html',
      featured_media: 101,
      auto_internal_links: false,
      insert_inline_image: true,
    }, { signal: AbortSignal.timeout(5_000) })

    assert.equal(result.applied, true)
    assert.equal(result.image?.mediaId, 101)
    assert.equal(result.image?.match, 'manual')
    assert.equal(result.image?.inlineInserted, true)
    const createCall = server.calls.find((call) => call.method === 'POST' && call.pathname === '/wp-json/wp/v2/posts')
    assert.equal(createCall?.body.featured_media, 101)
    assert.match(createCall?.body.content ?? '', /<figure class="wp-block-image size-large">/)
    assert.equal(server.calls.some((call) => call.pathname === '/wp-json/wp/v2/posts' && call.method === 'GET'), false)
  } finally {
    delete process.env.WP_APP_PASSWORD
    await server.close()
  }
})

test('auto publish skips all automation when the flags are off', async () => {
  const server = await startMockWordPress()
  process.env.WP_APP_PASSWORD = APP_PASSWORD
  try {
    const { auto } = makePlugin(server)
    const result = await auto.execute({
      title: '纯发布文章',
      content: '<p>只有正文。</p>',
      content_format: 'html',
      auto_internal_links: false,
      auto_image: false,
    }, { signal: AbortSignal.timeout(5_000) })

    assert.equal(result.internalLinks.length, 0)
    assert.equal(result.image, undefined)
    assert.equal(server.calls.filter((call) => call.method === 'GET').length, 0)
    const createCall = server.calls.find((call) => call.method === 'POST' && call.pathname === '/wp-json/wp/v2/posts')
    assert.equal(createCall?.body.content, '<p>只有正文。</p>')
    assert.equal(createCall?.body.featured_media, undefined)
  } finally {
    delete process.env.WP_APP_PASSWORD
    await server.close()
  }
})

test('wordpress_search_content returns posts, media and categories for the agent', async () => {
  const server = await startMockWordPress()
  process.env.WP_APP_PASSWORD = APP_PASSWORD
  try {
    const { search } = makePlugin(server)
    const result = await search.execute({ query: '元宝鸡', max_results: 2 }, { signal: AbortSignal.timeout(5_000) })

    assert.equal(result.query, '元宝鸡')
    assert.ok(result.posts.length > 0)
    assert.ok(result.posts.every((post) => /元宝鸡/.test(post.title)))
    assert.ok(result.media.length > 0)
    assert.deepEqual(result.categories, [{ id: 1, name: '元宝鸡', count: 2 }])
  } finally {
    delete process.env.WP_APP_PASSWORD
    await server.close()
  }
})

test('auto publish enforces create and argument constraints before network access', async () => {
  const server = await startMockWordPress()
  process.env.WP_APP_PASSWORD = APP_PASSWORD
  try {
    const { auto } = makePlugin(server)
    await assert.rejects(
      auto.execute({ content: '<p>x</p>' }, { signal: AbortSignal.timeout(5_000) }),
      /needs a non-empty title/,
    )
    await assert.rejects(
      auto.execute({ title: 'x', content: '<p>x</p>', max_internal_links: 11 }, { signal: AbortSignal.timeout(5_000) }),
      /max_internal_links/,
    )
    assert.equal(server.calls.length, 0)
  } finally {
    delete process.env.WP_APP_PASSWORD
    await server.close()
  }
})
