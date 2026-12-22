import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../dist/plugin.js'
import {
  PublisherError,
  classifyHttpStatus,
  normalizeArticle,
} from '../dist/index.js'
import { planStaticGitArticle } from '../dist/adapters/static-git.js'

const testDshHome = mkdtempSync(join(tmpdir(), 'dsh-wp-publisher-multisite-'))
process.env.DSH_HOME = testDshHome
after(() => rmSync(testDshHome, { recursive: true, force: true }))

let ledgerCounter = 0
function nextLedger() {
  ledgerCounter += 1
  return join(testDshHome, `ledger-${ledgerCounter}.json`)
}

async function readJson(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const text = Buffer.concat(chunks).toString('utf8')
  return text === '' ? undefined : JSON.parse(text)
}

function createContext(credentials = {}) {
  const tools = []
  return {
    ctx: {
      tools: {
        register(definition) {
          tools.push(definition)
          return () => {}
        },
      },
      get(name) {
        if (name === 'credentials') {
          return {
            async resolve(ref) {
              return Object.hasOwn(credentials, ref) ? { value: credentials[ref] } : undefined
            },
          }
        }
        return undefined
      },
      effect(callback) {
        return callback()
      },
    },
    tools,
    tool(name) {
      const found = tools.find((entry) => entry.name === name)
      assert.ok(found, `tool ${name} should be registered`)
      return found
    },
  }
}

async function startMockWordPress({ username, password }) {
  const calls = []
  const posts = []
  let nextId = 500
  let baseUrl = ''

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, baseUrl || 'http://127.0.0.1')
    const body = request.method === 'POST' ? await readJson(request) : undefined
    calls.push({
      method: request.method,
      pathname: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body,
      authorization: request.headers.authorization,
    })
    const json = (status, value) => {
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(value))
    }
    const expectedAuth = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
    if (request.headers.authorization !== expectedAuth) {
      json(401, { code: 'rest_forbidden', message: 'Invalid credentials.' })
      return
    }
    if (url.pathname === '/wp-json/wp/v2/users/me' && request.method === 'GET') {
      json(200, { id: 7, name: `${username} display`, slug: username })
      return
    }
    if (url.pathname === '/wp-json/' && request.method === 'GET') {
      json(200, { name: 'Mock site', url: baseUrl })
      return
    }
    if (url.pathname === '/wp-json/wp/v2/posts' && request.method === 'GET') {
      json(200, [], { 'X-WP-Total': '0', 'X-WP-TotalPages': '0' })
      return
    }
    if (url.pathname === '/wp-json/wp/v2/posts' && request.method === 'POST') {
      const id = nextId
      nextId += 1
      const post = {
        id,
        slug: body.slug ?? `post-${id}`,
        status: body.status ?? 'draft',
        title: { raw: body.title, rendered: body.title },
        content: { raw: body.content, rendered: body.content },
        excerpt: { raw: body.excerpt ?? '', rendered: body.excerpt ?? '' },
        link: `${baseUrl}/p/${id}`,
        categories: body.categories ?? [],
        tags: body.tags ?? [],
        featured_media: body.featured_media ?? 0,
        date: '2026-12-22T00:00:00',
      }
      posts.push(post)
      json(201, post)
      return
    }
    const postRoute = /^\/wp-json\/wp\/v2\/posts\/(\d+)$/.exec(url.pathname)
    if (postRoute !== null && request.method === 'GET') {
      const post = posts.find((entry) => entry.id === Number(postRoute[1]))
      if (post === undefined) {
        json(404, { code: 'rest_post_invalid_id', message: 'Invalid post ID.' })
      } else {
        json(200, post)
      }
      return
    }
    if (postRoute !== null && request.method === 'POST') {
      const post = posts.find((entry) => entry.id === Number(postRoute[1]))
      if (post === undefined) {
        json(404, { code: 'rest_post_invalid_id', message: 'Invalid post ID.' })
      } else {
        if (body.title !== undefined) post.title = { raw: body.title, rendered: body.title }
        if (body.content !== undefined) post.content = { raw: body.content, rendered: body.content }
        if (body.status !== undefined) post.status = body.status
        json(200, post)
      }
      return
    }
    if (url.pathname === '/wp-json/wp/v2/media' && request.method === 'GET') {
      json(200, [], { 'X-WP-Total': '0', 'X-WP-TotalPages': '0' })
      return
    }
    if (url.pathname === '/wp-json/wp/v2/categories' && request.method === 'GET') {
      json(200, [])
      return
    }
    json(404, { code: 'rest_no_route', message: 'Not found.' })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
  return {
    baseUrl,
    calls,
    posts,
    postWrites: () => calls.filter((call) => call.method === 'POST' && call.pathname === '/wp-json/wp/v2/posts').length,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function startMockRest({ token }) {
  const calls = []
  const articles = new Map()
  let nextId = 1
  let baseUrl = ''

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, baseUrl || 'http://127.0.0.1')
    const body = ['POST', 'PATCH', 'PUT'].includes(request.method) ? await readJson(request) : undefined
    calls.push({
      method: request.method,
      pathname: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body,
      authorization: request.headers.authorization,
      idempotencyKey: request.headers['idempotency-key'],
    })
    const json = (status, value) => {
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(value))
    }
    if (request.headers.authorization !== `Bearer ${token}`) {
      json(401, { message: 'Invalid bearer token.' })
      return
    }
    if (url.pathname === '/api/health' && request.method === 'GET') {
      json(200, { ok: true })
      return
    }
    if (url.pathname === '/api/limited' && request.method === 'GET') {
      json(429, { message: 'Slow down.' })
      return
    }
    if (url.pathname === '/api/empty-shape' && request.method === 'GET') {
      json(200, { ok: true })
      return
    }
    if (url.pathname === '/api/bad-json' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end('not json')
      return
    }
    if (url.pathname === '/api/articles' && request.method === 'GET') {
      const query = (url.searchParams.get('q') ?? '').toLowerCase()
      const limit = Number(url.searchParams.get('limit') ?? '0')
      let items = [...articles.values()]
      if (query !== '') items = items.filter((article) => `${article.title} ${article.content}`.toLowerCase().includes(query))
      if (limit > 0) items = items.slice(0, limit)
      json(200, {
        posts: items,
        media: [],
        categories: [{ id: 'news', name: 'News', count: items.length }],
      })
      return
    }
    if (url.pathname === '/api/articles' && request.method === 'POST') {
      const id = `art-${nextId}`
      nextId += 1
      const article = {
        id,
        title: body.title,
        content: body.content,
        excerpt: body.excerpt ?? '',
        slug: body.slug ?? `art-${nextId}`,
        status: body.status ?? 'draft',
        categories: body.categories ?? [],
        tags: body.tags ?? [],
        featuredMedia: body.featuredMedia,
        link: `${baseUrl}/articles/${id}`,
        editLink: `${baseUrl}/admin/articles/${id}`,
      }
      articles.set(id, article)
      json(201, { data: article })
      return
    }
    const noContentRoute = /^\/api\/articles-nocontent\/([^/]+)$/.exec(url.pathname)
    if (noContentRoute !== null && request.method === 'GET') {
      const id = decodeURIComponent(noContentRoute[1])
      const article = articles.get(id)
      if (article === undefined) {
        json(404, { message: 'Article not found.' })
        return
      }
      json(200, {
        data: {
          id: article.id,
          title: article.title,
          status: article.status,
          categories: article.categories,
          tags: article.tags,
        },
      })
      return
    }
    const articleRoute = /^\/api\/articles\/([^/]+)$/.exec(url.pathname)
    if (articleRoute !== null) {
      const id = decodeURIComponent(articleRoute[1])
      const article = articles.get(id)
      if (article === undefined) {
        json(404, { message: 'Article not found.' })
        return
      }
      if (request.method === 'GET') {
        // Wordpress-like raw/rendered shape: the adapter must read content.raw.
        json(200, {
          data: {
            ...article,
            content: { raw: article.content, rendered: article.content },
          },
        })
        return
      }
      if (request.method === 'PATCH' || request.method === 'PUT') {
        for (const field of ['title', 'content', 'excerpt', 'slug', 'status', 'categories', 'tags', 'featuredMedia']) {
          if (body[field] !== undefined) article[field] = body[field]
        }
        json(200, { data: article })
        return
      }
    }
    json(404, { message: 'Not found.' })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
  return {
    baseUrl,
    calls,
    articles,
    postWrites: () => calls.filter((call) => call.method === 'POST' && call.pathname === '/api/articles').length,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

test('all four tools expose the same optional siteId selector', () => {
  const { ctx, tools } = createContext()
  apply(ctx, {})
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'wordpress_auto_publish_post',
    'wordpress_publish_post',
    'wordpress_search_content',
    'wordpress_test_connection',
  ])
  for (const tool of tools) {
    assert.equal(tool.parameters.properties.siteId?.type, 'string', `${tool.name} needs siteId`)
  }
})

test('multiple WordPress sites route by siteId and use per-site credential refs', async () => {
  const siteA = await startMockWordPress({ username: 'alice', password: 'pass-a' })
  const siteB = await startMockWordPress({ username: 'bob', password: 'pass-b' })
  try {
    const { ctx, tools } = createContext({ PASS_A: 'pass-a', PASS_B: 'pass-b' })
    apply(ctx, {
      defaultSiteId: 'site-a',
      sites: [
        {
          id: 'site-a',
          adapter: 'wordpress',
          baseUrl: siteA.baseUrl,
          username: 'alice',
          applicationPasswordEnv: 'PASS_A',
        },
        {
          id: 'site-b',
          adapter: 'wordpress',
          baseUrl: siteB.baseUrl,
          username: 'bob',
          applicationPasswordEnv: 'PASS_B',
        },
      ],
      idempotency: { file: nextLedger() },
    })
    const connection = tools.find((tool) => tool.name === 'wordpress_test_connection')
    const publish = tools.find((tool) => tool.name === 'wordpress_publish_post')
    const auto = tools.find((tool) => tool.name === 'wordpress_auto_publish_post')

    const defaultConnection = await connection.execute({}, { signal: AbortSignal.timeout(5_000) })
    assert.equal(defaultConnection.siteId, 'site-a')
    assert.equal(defaultConnection.adapter, 'wordpress')
    assert.equal(defaultConnection.writable, true)
    assert.deepEqual(defaultConnection.availableSites.map((site) => [site.siteId, site.default]), [
      ['site-a', true],
      ['site-b', false],
    ])

    const secondConnection = await connection.execute({ siteId: 'site-b' }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(secondConnection.siteId, 'site-b')
    assert.equal(secondConnection.username, 'bob')

    const published = await publish.execute({
      siteId: 'site-b',
      title: 'Site B draft',
      content: '# Site B\n\nDraft body.',
    }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(published.siteId, 'site-b')
    assert.equal(published.adapter, 'wordpress')
    assert.equal(published.status, 'draft')
    assert.equal(siteB.posts.length, 1)
    assert.equal(siteA.posts.length, 0)
    const siteBWrite = siteB.calls.filter((call) => call.pathname === '/wp-json/wp/v2/posts' && call.method === 'POST')[0]
    assert.equal(siteBWrite.authorization, `Basic ${Buffer.from('bob:pass-b').toString('base64')}`)
    assert.equal(siteBWrite.body.status, 'draft')

    const firstAuto = await auto.execute({
      siteId: 'site-b',
      title: 'Site B auto draft',
      content: 'Site B automatic body.',
      auto_internal_links: false,
      auto_image: false,
    }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(firstAuto.siteId, 'site-b')
    assert.equal(firstAuto.applied, true)
    assert.equal(firstAuto.status, 'draft')
    assert.equal(firstAuto.deduplicated, undefined)
    assert.equal(siteB.postWrites(), 2)

    const secondAuto = await auto.execute({
      siteId: 'site-b',
      title: 'Site B auto draft',
      content: 'Site B automatic body.',
      auto_internal_links: false,
      auto_image: false,
    }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(secondAuto.id, firstAuto.id)
    assert.equal(secondAuto.deduplicated, true)
    assert.equal(siteB.postWrites(), 2)
    assert.equal(siteA.postWrites(), 0)

    const changedOptions = await auto.execute({
      siteId: 'site-b',
      title: 'Site B auto draft',
      content: 'Site B automatic body.',
      auto_internal_links: true,
      auto_image: false,
    }, { signal: AbortSignal.timeout(5_000) })
    assert.notEqual(changedOptions.id, firstAuto.id)
    assert.equal(changedOptions.deduplicated, undefined)
    assert.equal(siteB.postWrites(), 3)
  } finally {
    await siteA.close()
    await siteB.close()
  }
})

test('a multi-site JSON file supplies routing while passwords stay as credential refs', async () => {
  const siteA = await startMockWordPress({ username: 'file-a', password: 'file-pass-a' })
  const siteB = await startMockWordPress({ username: 'file-b', password: 'file-pass-b' })
  try {
    const sitesFile = join(testDshHome, 'sites.json')
    writeFileSync(sitesFile, JSON.stringify({
      version: 1,
      defaultSiteId: 'file-b',
      sites: [
        {
          id: 'file-a',
          adapter: 'wordpress',
          baseUrl: siteA.baseUrl,
          username: 'file-a',
          applicationPasswordEnv: 'FILE_PASS_A',
        },
        {
          id: 'file-b',
          adapter: 'wordpress',
          baseUrlRef: 'FILE_B_BASE_URL',
          usernameRef: 'FILE_B_USERNAME',
          applicationPasswordEnv: 'FILE_PASS_B',
        },
      ],
    }))
    const { ctx, tools } = createContext({
      FILE_PASS_A: 'file-pass-a',
      FILE_PASS_B: 'file-pass-b',
      FILE_B_BASE_URL: siteB.baseUrl,
      FILE_B_USERNAME: 'file-b',
    })
    apply(ctx, { sitesFile, idempotency: { file: nextLedger() } })
    const connection = tools.find((tool) => tool.name === 'wordpress_test_connection')
    const publish = tools.find((tool) => tool.name === 'wordpress_publish_post')
    const connected = await connection.execute({}, { signal: AbortSignal.timeout(5_000) })
    assert.equal(connected.siteId, 'file-b')
    assert.deepEqual(connected.availableSites.map((site) => [site.siteId, site.default]), [
      ['file-a', false],
      ['file-b', true],
    ])
    const published = await publish.execute({
      title: 'Default file site draft',
      content: 'Body for the default site.',
    }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(published.siteId, 'file-b')
    assert.equal(siteB.posts.length, 1)
    assert.equal(siteA.posts.length, 0)
  } finally {
    await siteA.close()
    await siteB.close()
  }
})

test('the shipped site example parses as a valid multi-site configuration', () => {
  const { ctx, tools } = createContext()
  apply(ctx, { sitesFile: new URL('../docs/sites.example.json', import.meta.url).pathname })
  assert.equal(tools.length, 4)
  assert.ok(tools.every((tool) => tool.parameters.properties.siteId))
})

test('site configuration rejects plaintext credentials and a missing explicit file', () => {
  const { ctx } = createContext()
  assert.throws(() => apply(ctx, {
    sites: [{
      id: 'bad',
      adapter: 'wordpress',
      baseUrl: 'https://example.com',
      username: 'user',
      applicationPassword: 'plaintext',
    }],
  }), /plaintext credential/i)
  assert.throws(() => apply(ctx, {
    sites: [{
      id: 'bad-rest',
      adapter: 'rest',
      baseUrl: 'https://example.com',
      auth: { type: 'bearer', token: 'plaintext-token' },
    }],
  }), /plaintext credential/i)
  const badFile = join(testDshHome, 'bad-sites.json')
  writeFileSync(badFile, JSON.stringify({
    version: 1,
    sites: [{
      id: 'bad-file',
      adapter: 'rest',
      baseUrl: 'https://example.com',
      auth: { type: 'bearer', token: 'file-plaintext-token' },
    }],
  }))
  assert.throws(() => apply(ctx, { sitesFile: badFile }), /plaintext credential/i)
  assert.throws(() => apply(ctx, {
    sites: [{
      id: 'url-userinfo',
      adapter: 'wordpress',
      baseUrl: 'https://user:plaintext-secret@example.com',
      username: 'user',
      applicationPasswordEnv: 'URL_PASS',
    }],
  }), /embedded credentials/i)
  assert.throws(() => apply(ctx, {
    baseUrl: 'https://user:plaintext-secret@example.com',
    username: 'user',
  }), /embedded credentials/i)
  assert.throws(() => apply(ctx, {
    baseUrl: 'https://example.com/?token=plaintext-secret',
    username: 'user',
  }), /query string or fragment/i)
  assert.throws(() => apply(ctx, {
    sites: [{
      id: 'url-query',
      adapter: 'wordpress',
      baseUrl: 'https://example.com/?token=plaintext-secret',
      username: 'user',
      applicationPasswordEnv: 'URL_PASS',
    }],
  }), /query string or fragment/i)
  assert.throws(() => apply(ctx, {
    sites: [{
      id: 'path-query',
      adapter: 'rest',
      baseUrl: 'https://example.com',
      paths: { search: '/api/articles?token=plaintext-secret' },
    }],
  }), /query string or fragment/i)
  assert.throws(
    () => apply(ctx, { sitesFile: join(testDshHome, 'missing-sites.json') }),
    /Sites file not found/,
  )
})

test('multiple sites without a default require siteId and unknown IDs list available sites', async () => {
  const server = await startMockWordPress({ username: 'multi', password: 'multi-pass' })
  try {
    const { ctx, tools } = createContext({ MULTI_PASS: 'multi-pass' })
    apply(ctx, {
      sites: [
        {
          id: 'one',
          adapter: 'wordpress',
          baseUrl: server.baseUrl,
          username: 'multi',
          applicationPasswordEnv: 'MULTI_PASS',
        },
        {
          id: 'two',
          adapter: 'wordpress',
          baseUrl: server.baseUrl,
          username: 'multi',
          applicationPasswordEnv: 'MULTI_PASS',
        },
      ],
      idempotency: { file: nextLedger() },
    })
    const connection = tools.find((tool) => tool.name === 'wordpress_test_connection')
    await assert.rejects(
      connection.execute({}, { signal: AbortSignal.timeout(5_000) }),
      /siteId is required.*one, two/s,
    )
    const missingError = await connection.execute({ siteId: 'missing' }, { signal: AbortSignal.timeout(5_000) })
      .then(() => undefined, (error) => error)
    assert.equal(missingError.category, 'config')
    assert.match(missingError.message, /Unknown siteId "missing".*one, two/s)
    assert.match(missingError.message, /\[config, site=missing\]$/)
    const ok = await connection.execute({ siteId: 'two' }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(ok.siteId, 'two')
  } finally {
    await server.close()
  }
})

test('generic REST adapter publishes drafts, searches, updates and dedupes by ledger', async () => {
  const server = await startMockRest({ token: 'rest-secret' })
  try {
    const siteConfig = {
      id: 'cms',
      adapter: 'rest',
      baseUrl: server.baseUrl,
      auth: { type: 'bearer', tokenEnv: 'CMS_TOKEN' },
      paths: {
        create: '/api/articles',
        update: '/api/articles/{id}',
        get: '/api/articles/{id}',
        search: '/api/articles',
        health: '/api/health',
      },
      defaultStatus: 'draft',
    }
    const storeFile = nextLedger()
    const config = {
      defaultSiteId: 'cms',
      sites: [siteConfig],
      idempotency: { file: storeFile },
    }
    const first = createContext({ CMS_TOKEN: 'rest-secret' })
    apply(first.ctx, config)
    const connection = first.tools.find((tool) => tool.name === 'wordpress_test_connection')
    const publish = first.tools.find((tool) => tool.name === 'wordpress_publish_post')
    const search = first.tools.find((tool) => tool.name === 'wordpress_search_content')
    const auto = first.tools.find((tool) => tool.name === 'wordpress_auto_publish_post')

    const connected = await connection.execute({ siteId: 'cms' }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(connected.siteId, 'cms')
    assert.equal(connected.adapter, 'rest')
    assert.equal(connected.writable, true)
    assert.equal(connected.username, undefined)

    const published = await publish.execute({
      siteId: 'cms',
      title: 'REST draft',
      content: '# REST\n\nBody with **bold**.',
      categories: ['news'],
      tags: ['chicken'],
    }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(published.id, 'art-1')
    assert.equal(published.status, 'draft')
    assert.equal(published.adapter, 'rest')
    assert.equal(published.siteId, 'cms')
    const createCall = server.calls.find((call) => call.pathname === '/api/articles' && call.method === 'POST')
    assert.equal(createCall.authorization, 'Bearer rest-secret')
    assert.equal(createCall.body.status, 'draft')
    assert.match(createCall.body.content, /<h1>REST<\/h1>/)
    assert.deepEqual(createCall.body.categories, ['news'])
    assert.deepEqual(createCall.body.tags, ['chicken'])
    assert.match(createCall.idempotencyKey, /^dsh-publish-/)
    assert.equal(server.postWrites(), 1)

    const duplicate = await publish.execute({
      siteId: 'cms',
      title: 'REST draft',
      content: '# REST\n\nBody with **bold**.',
      categories: ['news'],
      tags: ['chicken'],
    }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(duplicate.id, 'art-1')
    assert.equal(duplicate.deduplicated, true)
    assert.equal(server.postWrites(), 1)

    const found = await search.execute({ siteId: 'cms', query: 'REST', max_results: 5 }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(found.siteId, 'cms')
    assert.equal(found.posts[0].id, 'art-1')
    assert.deepEqual(found.categories, [{ id: 'news', name: 'News', count: 1 }])

    const updated = await auto.execute({
      siteId: 'cms',
      post_id: 'art-1',
      title: 'REST draft updated',
      content: 'Updated body.',
    }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(updated.operation, 'update')
    assert.equal(updated.adapter, 'rest')
    assert.equal(updated.siteId, 'cms')
    assert.equal(updated.applied, true)
    assert.ok(updated.warnings.some((warning) => warning.includes('only implemented for WordPress adapters')))
    const updateCall = server.calls.find((call) => call.method === 'PATCH' && call.pathname === '/api/articles/art-1')
    assert.equal(updateCall.body.title, 'REST draft updated')
    assert.equal(updateCall.authorization, 'Bearer rest-secret')

    // A title-only update must preserve content returned as { raw, rendered }.
    const titleOnly = await auto.execute({
      siteId: 'cms',
      post_id: 'art-1',
      title: 'REST title only',
    }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(titleOnly.operation, 'update')
    const patchCalls = server.calls.filter((call) => call.method === 'PATCH' && call.pathname === '/api/articles/art-1')
    assert.equal(patchCalls.length, 2)
    assert.equal(patchCalls.at(-1).body.title, 'REST title only')
    assert.equal(patchCalls.at(-1).body.content, '<p>Updated body.</p>')

    const storeText = readFileSync(storeFile, 'utf8')
    assert.ok(!storeText.includes('rest-secret'))
    assert.ok(!storeText.includes('CMS_TOKEN'))
    assert.ok(!storeText.includes('<h1>REST</h1>'))

    const second = createContext({ CMS_TOKEN: 'rest-secret' })
    apply(second.ctx, config)
    const publishAgain = second.tools.find((tool) => tool.name === 'wordpress_publish_post')
    const persisted = await publishAgain.execute({
      siteId: 'cms',
      title: 'REST draft',
      content: '# REST\n\nBody with **bold**.',
      categories: ['news'],
      tags: ['chicken'],
    }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(persisted.deduplicated, true)
    assert.equal(server.postWrites(), 1)
    assert.equal(existsSync(`${storeFile}.lock`), false)

    const noContent = createContext({ CMS_TOKEN: 'rest-secret' })
    apply(noContent.ctx, {
      defaultSiteId: 'cms-nocontent',
      sites: [{
        id: 'cms-nocontent',
        adapter: 'rest',
        baseUrl: server.baseUrl,
        auth: { type: 'bearer', tokenEnv: 'CMS_TOKEN' },
        paths: {
          get: '/api/articles-nocontent/{id}',
          update: '/api/articles/{id}',
        },
      }],
      idempotency: false,
    })
    const noContentAuto = noContent.tools.find((tool) => tool.name === 'wordpress_auto_publish_post')
    const missingBodyError = await noContentAuto.execute({
      siteId: 'cms-nocontent',
      post_id: 'art-1',
      title: 'Cannot update without a body',
    }, { signal: AbortSignal.timeout(5_000) }).then(() => undefined, (error) => error)
    assert.ok(missingBodyError instanceof PublisherError)
    assert.equal(missingBodyError.category, 'validation')
    assert.match(missingBodyError.message, /Could not read the existing article body/)
  } finally {
    await server.close()
  }
})

test('creation idempotency includes status and taxonomy in the request identity', async () => {
  const server = await startMockRest({ token: 'rest-secret' })
  try {
    const { ctx, tools } = createContext({ CMS_TOKEN: 'rest-secret' })
    apply(ctx, {
      defaultSiteId: 'cms',
      sites: [{
        id: 'cms',
        adapter: 'rest',
        baseUrl: server.baseUrl,
        auth: { type: 'bearer', tokenEnv: 'CMS_TOKEN' },
        paths: {
          create: '/api/articles',
          update: '/api/articles/{id}',
          get: '/api/articles/{id}',
          search: '/api/articles',
          health: '/api/health',
        },
      }],
      idempotency: { file: nextLedger() },
    })
    const publish = tools.find((tool) => tool.name === 'wordpress_publish_post')
    const draft = await publish.execute({
      title: 'Same body',
      content: 'Body.',
    }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(draft.status, 'draft')

    const publicPost = await publish.execute({
      title: 'Same body',
      content: 'Body.',
      status: 'publish',
    }, { signal: AbortSignal.timeout(5_000) })
    assert.notEqual(publicPost.id, draft.id)
    assert.equal(publicPost.status, 'publish')

    const tagged = await publish.execute({
      title: 'Same body',
      content: 'Body.',
      tags: ['extra'],
    }, { signal: AbortSignal.timeout(5_000) })
    assert.notEqual(tagged.id, publicPost.id)
    assert.equal(server.postWrites(), 3)

    const replay = await publish.execute({
      title: 'Same body',
      content: 'Body.',
      status: 'publish',
    }, { signal: AbortSignal.timeout(5_000) })
    assert.equal(replay.id, publicPost.id)
    assert.equal(replay.deduplicated, true)
    assert.equal(server.postWrites(), 3)
  } finally {
    await server.close()
  }
})

test('an idempotency receipt is scoped to the configured site target', async () => {
  const firstTarget = await startMockRest({ token: 'rest-secret' })
  const secondTarget = await startMockRest({ token: 'rest-secret' })
  try {
    const storeFile = nextLedger()
    const makeConfig = (baseUrl) => ({
      defaultSiteId: 'cms',
      sites: [{
        id: 'cms',
        adapter: 'rest',
        baseUrl,
        auth: { type: 'bearer', tokenEnv: 'CMS_TOKEN' },
        paths: {
          create: '/api/articles',
          update: '/api/articles/{id}',
          get: '/api/articles/{id}',
          search: '/api/articles',
          health: '/api/health',
        },
      }],
      idempotency: { file: storeFile },
    })
    const args = { siteId: 'cms', title: 'Target-scoped draft', content: 'Same body.' }

    const one = createContext({ CMS_TOKEN: 'rest-secret' })
    apply(one.ctx, makeConfig(firstTarget.baseUrl))
    const onePublish = one.tools.find((tool) => tool.name === 'wordpress_publish_post')
    const first = await onePublish.execute(args, { signal: AbortSignal.timeout(5_000) })
    assert.equal(firstTarget.postWrites(), 1)

    const two = createContext({ CMS_TOKEN: 'rest-secret' })
    apply(two.ctx, makeConfig(secondTarget.baseUrl))
    const twoPublish = two.tools.find((tool) => tool.name === 'wordpress_publish_post')
    const second = await twoPublish.execute(args, { signal: AbortSignal.timeout(5_000) })
    assert.equal(second.deduplicated, undefined)
    assert.equal(secondTarget.postWrites(), 1)
    assert.equal(firstTarget.postWrites(), 1)
  } finally {
    await firstTarget.close()
    await secondTarget.close()
  }
})

test('idempotency can be disabled for a site configuration', async () => {
  const server = await startMockRest({ token: 'rest-secret' })
  try {
    const { ctx, tools } = createContext({ CMS_TOKEN: 'rest-secret' })
    apply(ctx, {
      defaultSiteId: 'cms',
      sites: [{
        id: 'cms',
        adapter: 'rest',
        baseUrl: server.baseUrl,
        auth: { type: 'bearer', tokenEnv: 'CMS_TOKEN' },
        paths: {
          create: '/api/articles',
          update: '/api/articles/{id}',
          get: '/api/articles/{id}',
          search: '/api/articles',
          health: '/api/health',
        },
      }],
      idempotency: false,
    })
    const publish = tools.find((tool) => tool.name === 'wordpress_publish_post')
    const args = { siteId: 'cms', title: 'No ledger draft', content: 'Body.' }
    const one = await publish.execute(args, { signal: AbortSignal.timeout(5_000) })
    const two = await publish.execute(args, { signal: AbortSignal.timeout(5_000) })
    assert.notEqual(one.id, two.id)
    assert.equal(two.deduplicated, undefined)
    assert.equal(server.postWrites(), 2)
    assert.equal(server.calls.find((call) => call.method === 'POST').idempotencyKey, undefined)
  } finally {
    await server.close()
  }
})

test('REST and WordPress errors carry category, retryability and site context', async () => {
  const rest = await startMockRest({ token: 'good-token' })
  const wordpress = await startMockWordPress({ username: 'wp-user', password: 'good-password' })
  try {
    const restContext = createContext({ BAD_TOKEN: 'bad-token', GOOD_TOKEN: 'good-token' })
    apply(restContext.ctx, {
      defaultSiteId: 'bad-site',
      sites: [
        {
          id: 'bad-site',
          adapter: 'rest',
          baseUrl: rest.baseUrl,
          auth: { type: 'bearer', tokenEnv: 'BAD_TOKEN' },
          paths: { health: '/api/health' },
        },
        {
          id: 'limited-site',
          adapter: 'rest',
          baseUrl: rest.baseUrl,
          auth: { type: 'bearer', tokenEnv: 'GOOD_TOKEN' },
          paths: { health: '/api/limited' },
        },
        {
          id: 'bad-search',
          adapter: 'rest',
          baseUrl: rest.baseUrl,
          auth: { type: 'bearer', tokenEnv: 'GOOD_TOKEN' },
          paths: { search: '/api/empty-shape' },
        },
        {
          id: 'bad-json',
          adapter: 'rest',
          baseUrl: rest.baseUrl,
          auth: { type: 'bearer', tokenEnv: 'GOOD_TOKEN' },
          paths: { health: '/api/bad-json' },
        },
      ],
      idempotency: false,
    })
    const restConnection = restContext.tools.find((tool) => tool.name === 'wordpress_test_connection')
    const authError = await restConnection.execute({ siteId: 'bad-site' }, { signal: AbortSignal.timeout(5_000) })
      .then(() => undefined, (error) => error)
    assert.ok(authError instanceof PublisherError)
    assert.equal(authError.category, 'auth')
    assert.equal(authError.retryable, false)
    assert.equal(authError.siteId, 'bad-site')
    assert.match(authError.message, /\[auth, site=bad-site, adapter=rest\]/)

    const limitedError = await restConnection.execute({ siteId: 'limited-site' }, { signal: AbortSignal.timeout(5_000) })
      .then(() => undefined, (error) => error)
    assert.ok(limitedError instanceof PublisherError)
    assert.equal(limitedError.category, 'rate_limit')
    assert.equal(limitedError.retryable, true)

    const badSearchError = await restConnection.execute({ siteId: 'bad-search' }, { signal: AbortSignal.timeout(5_000) })
      .then(() => undefined, (error) => error)
    assert.ok(badSearchError instanceof PublisherError)
    assert.equal(badSearchError.category, 'invalid_response')
    assert.match(badSearchError.message, /\[invalid_response, site=bad-search, adapter=rest\]$/)

    const badJsonError = await restConnection.execute({ siteId: 'bad-json' }, { signal: AbortSignal.timeout(5_000) })
      .then(() => undefined, (error) => error)
    assert.ok(badJsonError instanceof PublisherError)
    assert.equal(badJsonError.category, 'invalid_response')
    assert.match(badJsonError.message, /\[invalid_response, site=bad-json, adapter=rest\]$/)

    const wordpressContext = createContext({ WP_TEST_PASS: 'wrong-password' })
    apply(wordpressContext.ctx, {
      defaultSiteId: 'wp',
      sites: [{
        id: 'wp',
        adapter: 'wordpress',
        baseUrl: wordpress.baseUrl,
        username: 'wp-user',
        applicationPasswordEnv: 'WP_TEST_PASS',
      }],
      idempotency: false,
    })
    const wpConnection = wordpressContext.tools.find((tool) => tool.name === 'wordpress_test_connection')
    const wpError = await wpConnection.execute({}, { signal: AbortSignal.timeout(5_000) })
      .then(() => undefined, (error) => error)
    assert.ok(wpError instanceof PublisherError)
    assert.equal(wpError.category, 'auth')
    assert.equal(wpError.siteId, 'wp')
    assert.match(wpError.message, /\[auth, site=wp, adapter=wordpress\]/)

    assert.deepEqual(classifyHttpStatus(422), { category: 'validation', retryable: false })
    assert.deepEqual(classifyHttpStatus(409), { category: 'conflict', retryable: false })
    assert.deepEqual(classifyHttpStatus(404), { category: 'not_found', retryable: false })
    assert.deepEqual(classifyHttpStatus(503), { category: 'server', retryable: true })
  } finally {
    await rest.close()
    await wordpress.close()
  }
})

test('static Git adapter is a read-only skeleton and browser automation is not a dependency', async () => {
  const repositoryPath = join(testDshHome, 'static-repo')
  mkdirSync(join(repositoryPath, '.git'), { recursive: true })
  const { ctx, tools } = createContext()
  apply(ctx, {
    defaultSiteId: 'docs',
    sites: [{
      id: 'docs',
      adapter: 'static-git',
      repositoryPath,
      contentDir: 'content/posts',
      draftsDir: 'drafts',
      fileExtension: 'md',
    }],
    idempotency: false,
  })
  const connection = tools.find((tool) => tool.name === 'wordpress_test_connection')
  const publish = tools.find((tool) => tool.name === 'wordpress_publish_post')
  const auto = tools.find((tool) => tool.name === 'wordpress_auto_publish_post')

  const connected = await connection.execute({ siteId: 'docs' }, { signal: AbortSignal.timeout(5_000) })
  assert.equal(connected.adapter, 'static-git')
  assert.equal(connected.connected, true)
  assert.equal(connected.writable, false)
  assert.match(connected.message, /skeleton/i)

  const publishError = await publish.execute({
    siteId: 'docs',
    title: 'Static draft',
    content: 'Body.',
  }, { signal: AbortSignal.timeout(5_000) }).then(() => undefined, (error) => error)
  assert.ok(publishError instanceof PublisherError)
  assert.equal(publishError.category, 'unsupported')
  assert.equal(publishError.siteId, 'docs')
  assert.match(publishError.message, /skeleton/i)

  const preview = await auto.execute({
    siteId: 'docs',
    title: 'Static preview',
    content: 'Preview body.',
    dry_run: true,
  }, { signal: AbortSignal.timeout(5_000) })
  assert.equal(preview.applied, false)
  assert.equal(preview.dryRun, true)
  assert.equal(preview.adapter, 'static-git')
  assert.ok(preview.warnings.some((warning) => warning.includes('static-git')))

  assert.equal(existsSync(join(repositoryPath, 'drafts')), false)
  assert.equal(existsSync(join(repositoryPath, 'content')), false)

  const article = normalizeArticle({ title: 'Static Plan', content: 'Body.' })
  const plan = planStaticGitArticle(article, { repositoryPath, contentDir: 'content/posts', draftsDir: 'drafts' })
  assert.equal(plan.relativePath, 'drafts/static-plan.md')
  assert.equal(plan.status, 'draft')
  assert.match(plan.content, /^---\ntitle: "Static Plan"/)
  assert.equal(existsSync(plan.absolutePath), false)

  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const names = Object.keys(packageJson[section] ?? {})
    assert.equal(
      names.some((name) => /playwright|puppeteer|chromium/i.test(name)),
      false,
      `${section} must not ship a browser runtime`,
    )
  }
})
