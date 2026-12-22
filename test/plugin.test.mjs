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

function createContext({ credentials, skills } = {}) {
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
        if (name === 'credentials') return credentials
        if (name === 'skills') return skills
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
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    const body = request.method === 'POST' ? await readJson(request) : undefined
    calls.push({
      method: request.method,
      pathname: url.pathname,
      query: Object.fromEntries(url.searchParams),
      authorization: request.headers.authorization,
      body,
    })

    if (url.pathname === '/wp-json/wp/v2/users/me' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ id: 7, name: 'Test User', slug: 'test-user' }))
      return
    }

    if (url.pathname === '/wp-json/wp/v2/posts' && request.method === 'POST') {
      response.writeHead(201, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({
        id: 123,
        status: body?.status ?? 'draft',
        title: { raw: body?.title, rendered: body?.title },
        link: 'http://127.0.0.1/post-123',
      }))
      return
    }

    response.writeHead(404, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ code: 'rest_no_route', message: 'Not found' }))
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    calls,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

test('apply registers the connection and publishing tools', () => {
  const { ctx, tools } = createContext()
  apply(ctx, {
    baseUrl: 'https://example.com',
    username: 'admin',
    applicationPasswordEnv: 'WP_APP_PASSWORD',
  })
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'wordpress_auto_publish_post',
    'wordpress_publish_post',
    'wordpress_search_content',
    'wordpress_test_connection',
  ])
})

test('apply registers the embedded auto-publish skill and can opt out', () => {
  let registered
  const skills = {
    register(skill) {
      registered = skill
      return () => {}
    },
  }
  const { ctx } = createContext({ skills })
  apply(ctx, {
    baseUrl: 'https://example.com',
    username: 'admin',
  })
  assert.equal(registered.name, 'wordpress-auto-publish')
  assert.equal(registered.source, 'runtime')
  assert.match(registered.content, /wordpress_auto_publish_post/)

  registered = undefined
  const disabled = createContext({ skills })
  apply(disabled.ctx, {
    baseUrl: 'https://example.com',
    username: 'admin',
    registerSkill: false,
  })
  assert.equal(registered, undefined)
})

test('apply validates automation configuration', () => {
  const { ctx } = createContext()
  assert.throws(
    () => apply(ctx, { baseUrl: 'https://example.com', username: 'admin', maxInternalLinks: 11 }),
    /maxInternalLinks/,
  )
  assert.throws(
    () => apply(ctx, { baseUrl: 'https://example.com', username: 'admin', autoImage: 'yes' }),
    /autoImage/,
  )
  assert.throws(
    () => apply(ctx, { baseUrl: 'https://example.com', username: 'admin', excludeImageIds: [0] }),
    /excludeImageIds/,
  )
  assert.throws(
    () => apply(ctx, {
      baseUrl: 'https://example.com',
      username: 'admin',
      topicGroups: [{ id: 'breed:bad', keywords: ['鸡'] }],
    }),
    /must not start with "breed:"/,
  )
})

test('the auto publish tool exposes external image controls and validates external image config', () => {
  const { ctx, tools } = createContext()
  apply(ctx, {
    baseUrl: 'https://example.com',
    username: 'admin',
  })
  const auto = tools.find((tool) => tool.name === 'wordpress_auto_publish_post')
  assert.ok(auto.parameters.properties.external_image)
  assert.equal(auto.parameters.properties.external_image.type, 'boolean')
  const imageSchema = auto.output.schema.properties.image.properties
  assert.ok(imageSchema.external)

  const invalid = createContext()
  assert.throws(
    () => apply(invalid.ctx, { baseUrl: 'https://example.com', username: 'admin', externalImages: 'yes' }),
    /externalImages/,
  )
  assert.throws(
    () => apply(invalid.ctx, { baseUrl: 'https://example.com', username: 'admin', externalImageMinWidth: 100 }),
    /externalImageMinWidth/,
  )
  assert.throws(
    () => apply(invalid.ctx, {
      baseUrl: 'https://example.com',
      username: 'admin',
      breeds: [{ name: '测试鸡', aliases: ['测试鸡'], searchTerms: [''] }],
    }),
    /searchTerms/,
  )
})

test('a missing site configuration is reported when a tool is called, not when the plugin loads', async () => {
  const { ctx, tools } = createContext()
  apply(ctx, {})
  assert.equal(tools.length, 4)
  const tool = tools.find(item => item.name === 'wordpress_test_connection')
  await assert.rejects(
    tool.execute({}, { signal: AbortSignal.timeout(5_000) }),
    /WordPress site is not configured/,
  )
})

test('site URL and username can be resolved from DSH credential refs', async () => {
  const server = await startMockWordPress()
  delete process.env.WP_APP_PASSWORD
  try {
    const credentials = {
      async resolve(ref) {
        if (ref === 'WP_BASE_URL') return { value: server.baseUrl }
        if (ref === 'WP_USERNAME') return { value: USERNAME }
        if (ref === 'WP_APP_PASSWORD') return { value: APP_PASSWORD }
        return undefined
      },
    }
    const { ctx, tools } = createContext({ credentials })
    apply(ctx, {})
    const tool = tools.find(item => item.name === 'wordpress_test_connection')
    const result = await tool.execute({}, { signal: AbortSignal.timeout(5_000) })
    assert.equal(result.connected, true)
    assert.equal(result.siteUrl, server.baseUrl)
    assert.equal(result.username, USERNAME)
  } finally {
    await server.close()
  }
})

test('the connection tool reads the authenticated WordPress user', async () => {
  const server = await startMockWordPress()
  process.env.WP_APP_PASSWORD = APP_PASSWORD
  try {
    const { ctx, tools } = createContext()
    apply(ctx, {
      baseUrl: server.baseUrl,
      username: USERNAME,
      applicationPasswordEnv: 'WP_APP_PASSWORD',
    })
    const tool = tools.find(item => item.name === 'wordpress_test_connection')
    const result = await tool.execute({}, { signal: AbortSignal.timeout(5_000) })
    assert.deepEqual(result, {
      connected: true,
      siteId: 'default',
      adapter: 'wordpress',
      label: 'Legacy WordPress site',
      siteUrl: server.baseUrl,
      writable: true,
      username: USERNAME,
      userId: 7,
      displayName: 'Test User',
      userSlug: 'test-user',
      availableSites: [{
        siteId: 'default',
        adapter: 'wordpress',
        label: 'Legacy WordPress site',
        default: true,
        enabled: true,
      }],
    })
    assert.equal(server.calls.length, 1)
    assert.equal(server.calls[0].method, 'GET')
    assert.equal(server.calls[0].pathname, '/wp-json/wp/v2/users/me')
  } finally {
    delete process.env.WP_APP_PASSWORD
    await server.close()
  }
})

test('the tools resolve the application password from the DSH credential store', async () => {
  const server = await startMockWordPress()
  delete process.env.WP_APP_PASSWORD
  try {
    const credentials = {
      async resolve(ref) {
        return ref === 'WP_APP_PASSWORD' ? { value: APP_PASSWORD, source: 'file' } : undefined
      },
    }
    const { ctx, tools } = createContext({ credentials })
    apply(ctx, {
      baseUrl: server.baseUrl,
      username: USERNAME,
      applicationPasswordEnv: 'WP_APP_PASSWORD',
    })
    const tool = tools.find(item => item.name === 'wordpress_test_connection')
    const result = await tool.execute({}, { signal: AbortSignal.timeout(5_000) })
    assert.equal(result.connected, true)
    assert.equal(server.calls[0].authorization, `Basic ${Buffer.from(`${USERNAME}:${APP_PASSWORD}`).toString('base64')}`)
  } finally {
    await server.close()
  }
})

test('the publish tool converts Markdown and defaults to draft', async () => {
  const server = await startMockWordPress()
  process.env.WP_APP_PASSWORD = APP_PASSWORD
  try {
    const { ctx, tools } = createContext()
    apply(ctx, {
      baseUrl: server.baseUrl,
      username: USERNAME,
      applicationPasswordEnv: 'WP_APP_PASSWORD',
    })
    const tool = tools.find(item => item.name === 'wordpress_publish_post')
    const result = await tool.execute({
      title: 'A draft article',
      content: '# Heading\n\n**Bold** text',
      categories: [7],
      tags: [20],
    }, { signal: AbortSignal.timeout(5_000) })

    assert.deepEqual(result, {
      id: 123,
      status: 'draft',
      title: 'A draft article',
      link: 'http://127.0.0.1/post-123',
      editLink: `${server.baseUrl}/wp-admin/post.php?post=123&action=edit`,
      siteId: 'default',
      adapter: 'wordpress',
    })

    assert.equal(server.calls.length, 1)
    const call = server.calls[0]
    assert.equal(call.method, 'POST')
    assert.equal(call.pathname, '/wp-json/wp/v2/posts')
    assert.equal(call.query.context, 'edit')
    assert.equal(call.authorization, `Basic ${Buffer.from(`${USERNAME}:${APP_PASSWORD}`).toString('base64')}`)
    assert.equal(call.body.status, 'draft')
    assert.match(call.body.content, /<h1>Heading<\/h1>/)
    assert.match(call.body.content, /<strong>Bold<\/strong>/)
    assert.deepEqual(call.body.categories, [7])
    assert.deepEqual(call.body.tags, [20])
  } finally {
    delete process.env.WP_APP_PASSWORD
    await server.close()
  }
})

test('the publish tool passes through HTML when content_format is html', async () => {
  const server = await startMockWordPress()
  process.env.WP_APP_PASSWORD = APP_PASSWORD
  try {
    const { ctx, tools } = createContext()
    apply(ctx, {
      baseUrl: server.baseUrl,
      username: USERNAME,
      applicationPasswordEnv: 'WP_APP_PASSWORD',
    })
    const tool = tools.find(item => item.name === 'wordpress_publish_post')
    await tool.execute({
      title: 'HTML article',
      content: '<p>Already HTML</p>',
      content_format: 'html',
      status: 'publish',
    }, { signal: AbortSignal.timeout(5_000) })

    const call = server.calls[0]
    assert.equal(call.body.content, '<p>Already HTML</p>')
    assert.equal(call.body.status, 'publish')
  } finally {
    delete process.env.WP_APP_PASSWORD
    await server.close()
  }
})

test('a missing application password fails with the environment variable name', async () => {
  delete process.env.WP_APP_PASSWORD
  const { ctx, tools } = createContext()
  apply(ctx, {
    baseUrl: 'https://example.com',
    username: USERNAME,
    applicationPasswordEnv: 'WP_APP_PASSWORD',
  })
  const tool = tools.find(item => item.name === 'wordpress_test_connection')
  await assert.rejects(
    tool.execute({}, { signal: AbortSignal.timeout(5_000) }),
    /WP_APP_PASSWORD/,
  )
})
