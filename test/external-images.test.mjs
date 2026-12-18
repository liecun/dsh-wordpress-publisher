import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {
  DEFAULT_AUTOMATION_SETTINGS,
  buildArticleProfile,
} from '../dist/automation.js'
import {
  classifyLicense,
  downloadExternalImage,
  findExternalImage,
  planExternalImageQueries,
} from '../dist/external-images.js'
import { autoPublishPost } from '../dist/auto-publish.js'
import { DshWpPublisher } from '../dist/index.js'

const TINY_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
])

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function imageResponse(bytes = TINY_JPEG, contentType = 'image/jpeg') {
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(bytes.length),
    },
  })
}

function profileFor(title, html = '<p>正文。</p>') {
  return buildArticleProfile({ title, html, categories: [] }, DEFAULT_AUTOMATION_SETTINGS)
}

function seramaPage(overrides = {}) {
  return {
    title: 'File:Serama-Rooster.jpg',
    imageinfo: [{
      mime: 'image/jpeg',
      width: 1600,
      height: 1200,
      thumbwidth: 1600,
      thumbheight: 1200,
      url: 'https://upload.wikimedia.org/wikipedia/commons/f/f0/Serama-Rooster.jpg',
      thumburl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/f/f0/Serama-Rooster.jpg/1920px-Serama-Rooster.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo',
      descriptionurl: 'https://commons.wikimedia.org/wiki/File:Serama-Rooster.jpg',
      user: 'Sammyandchicken',
      extmetadata: {
        LicenseShortName: { value: 'CC BY-SA 4.0' },
        LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' },
        Artist: { value: '<a href="https://commons.wikimedia.org/wiki/User:Sammyandchicken">Sammyandchicken</a>' },
        Credit: { value: 'Own work' },
        ImageDescription: { value: 'Serama rooster' },
        AttributionRequired: { value: 'true' },
      },
      ...overrides,
    }],
  }
}

function commonsSearchFetch(pagesByQuery) {
  const calls = []
  const fetchImpl = async (input) => {
    const url = new URL(String(input))
    calls.push(url)
    if (url.hostname === 'commons.wikimedia.org' && url.pathname.startsWith('/w/rest.php/v1/search/page')) {
      const query = url.searchParams.get('q') ?? ''
      return jsonResponse({ pages: pagesByQuery[query] ?? [] })
    }
    if (url.hostname === 'commons.wikimedia.org' && url.pathname === '/w/api.php' && url.searchParams.get('prop') === 'imageinfo') {
      return jsonResponse({ query: { pages: [seramaPage()] } })
    }
    throw new Error(`Unexpected request in test: ${url}`)
  }
  return { fetchImpl, calls }
}

test('external image queries use breed search terms and optional generic fallbacks', () => {
  const serama = profileFor('塞拉玛饲养指南', '<p>塞拉玛体型娇小，需要保暖。</p>')
  assert.equal(serama.primaryBreed, '塞拉玛')

  const specific = planExternalImageQueries(serama, DEFAULT_AUTOMATION_SETTINGS, false)
  assert.deepEqual(specific.map((query) => query.query), ['Serama chicken'])
  assert.equal(specific[0].kind, 'breed')
  assert.equal(specific[0].breed, '塞拉玛')
  assert.deepEqual(specific[0].requiredTokens, ['serama'])

  const fallback = planExternalImageQueries(serama, DEFAULT_AUTOMATION_SETTINGS, true)
  assert.ok(fallback.some((query) => query.kind === 'generic'))

  const mixed = profileFor('观赏鸡市场观察', '<p>元宝鸡和波兰鸡的价格分化明显。</p>')
  assert.equal(mixed.primaryBreed, undefined)
  assert.deepEqual(planExternalImageQueries(mixed, DEFAULT_AUTOMATION_SETTINGS, false), [])
  assert.ok(planExternalImageQueries(mixed, DEFAULT_AUTOMATION_SETTINGS, true).every((query) => query.kind === 'generic'))
})

test('license filtering accepts CC/public-domain grants and rejects NC, ND and unknown terms', () => {
  assert.equal(classifyLicense('CC BY-SA 4.0')?.kind, 'cc-by-sa')
  assert.equal(classifyLicense('CC-BY-SA-4.0')?.attributionRequired, true)
  assert.equal(classifyLicense('CC BY 4.0')?.kind, 'cc-by')
  assert.equal(classifyLicense('CC0')?.attributionRequired, false)
  assert.equal(classifyLicense('Public domain')?.kind, 'public-domain')
  assert.equal(classifyLicense('PDM')?.kind, 'public-domain')
  assert.equal(classifyLicense('CC BY-NC-SA 4.0'), undefined)
  assert.equal(classifyLicense('CC BY-ND 4.0'), undefined)
  assert.equal(classifyLicense('GFDL'), undefined)
  assert.equal(classifyLicense('All rights reserved'), undefined)
})

test('external lookup returns a breed-matched licensed candidate with cleaned attribution data', async () => {
  const { fetchImpl, calls } = commonsSearchFetch({
    'Serama chicken': [{ title: 'File:Serama-Rooster.jpg' }],
  })
  const result = await findExternalImage({
    profile: profileFor('塞拉玛饲养指南'),
    settings: DEFAULT_AUTOMATION_SETTINGS,
    allowGeneric: false,
    minWidth: 800,
    fetchImpl,
    requestDelayMs: 0,
  })

  assert.equal(calls.length, 2)
  assert.equal(result.queries[0], 'Serama chicken')
  assert.equal(result.candidate?.provider, 'Wikimedia Commons')
  assert.equal(result.candidate?.match, 'breed')
  assert.equal(result.candidate?.matchedBreed, '塞拉玛')
  assert.equal(result.candidate?.title, 'Serama-Rooster')
  assert.equal(result.candidate?.licenseName, 'CC BY-SA 4.0')
  assert.equal(result.candidate?.licenseUrl, 'https://creativecommons.org/licenses/by-sa/4.0')
  assert.equal(result.candidate?.author, 'Sammyandchicken')
  assert.equal(result.candidate?.attributionRequired, true)
  assert.equal(result.candidate?.sourcePageUrl, 'https://commons.wikimedia.org/wiki/File:Serama-Rooster.jpg')
  assert.equal(
    result.candidate?.downloadUrl,
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/f/f0/Serama-Rooster.jpg/1920px-Serama-Rooster.jpg',
  )
  assert.equal(result.warnings.length, 0)
})

test('external lookup rejects NC licenses, false identity claims and food images', async () => {
  const pages = [
    {
      title: 'File:Serama-NC.jpg',
      imageinfo: [{
        ...seramaPage().imageinfo[0],
        extmetadata: {
          ...seramaPage().imageinfo[0].extmetadata,
          LicenseShortName: { value: 'CC BY-NC-SA 4.0' },
        },
      }],
    },
    {
      title: 'File:Not a Serama.jpg',
      imageinfo: [{
        ...seramaPage().imageinfo[0],
        extmetadata: {
          ...seramaPage().imageinfo[0].extmetadata,
          ImageDescription: { value: 'Bantam but not a Serama rooster' },
        },
      }],
    },
    {
      title: 'File:Serama soup.jpg',
      imageinfo: [{
        ...seramaPage().imageinfo[0],
        extmetadata: {
          ...seramaPage().imageinfo[0].extmetadata,
          ImageDescription: { value: 'Serama chicken soup with dumplings' },
        },
      }],
    },
  ]
  const fetchImpl = async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'commons.wikimedia.org' && url.pathname.startsWith('/w/rest.php')) {
      return jsonResponse({ pages: pages.map((page) => ({ title: page.title })) })
    }
    if (url.hostname === 'commons.wikimedia.org' && url.searchParams.get('prop') === 'imageinfo') {
      return jsonResponse({ query: { pages } })
    }
    throw new Error(`Unexpected request in test: ${url}`)
  }
  const result = await findExternalImage({
    profile: profileFor('塞拉玛饲养指南'),
    settings: DEFAULT_AUTOMATION_SETTINGS,
    allowGeneric: false,
    fetchImpl,
    requestDelayMs: 0,
  })
  assert.equal(result.candidate, undefined)
})

test('external lookup can fall back to a generic ornamental image when allowed', async () => {
  const asilPage = {
    title: 'File:Asil chicken.jpg',
    imageinfo: [{
      mime: 'image/jpeg',
      width: 1200,
      height: 900,
      thumbwidth: 1200,
      thumbheight: 900,
      url: 'https://upload.wikimedia.org/wikipedia/commons/a/a0/Asil_chicken.jpg',
      thumburl: 'https://upload.wikimedia.org/wikipedia/commons/a/a0/Asil_chicken.jpg',
      descriptionurl: 'https://commons.wikimedia.org/wiki/File:Asil_chicken.jpg',
      extmetadata: {
        LicenseShortName: { value: 'CC0' },
        LicenseUrl: { value: 'https://creativecommons.org/publicdomain/zero/1.0/' },
        Artist: { value: 'Example photographer' },
        ImageDescription: { value: 'Ornamental chicken breed' },
      },
    }],
  }
  const fetchImpl = async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'commons.wikimedia.org' && url.pathname.startsWith('/w/rest.php')) {
      const query = url.searchParams.get('q') ?? ''
      if (query === 'Yuanbao chicken') return jsonResponse({ pages: [] })
      if (query === 'ornamental chicken') return jsonResponse({ pages: [{ title: 'File:Asil chicken.jpg' }] })
      return jsonResponse({ pages: [] })
    }
    if (url.hostname === 'commons.wikimedia.org' && url.searchParams.get('prop') === 'imageinfo') {
      return jsonResponse({ query: { pages: [asilPage] } })
    }
    throw new Error(`Unexpected request in test: ${url}`)
  }
  const result = await findExternalImage({
    profile: profileFor('元宝鸡饲养指南'),
    settings: DEFAULT_AUTOMATION_SETTINGS,
    allowGeneric: true,
    fetchImpl,
    requestDelayMs: 0,
  })
  assert.equal(result.candidate?.title, 'Asil chicken')
  assert.equal(result.candidate?.match, 'generic')
  assert.equal(result.candidate?.matchedBreed, undefined)
  assert.ok(result.queries.includes('Yuanbao chicken'))
  assert.ok(result.queries.includes('ornamental chicken'))
})

test('external search falls back to the Action API search when REST search fails', async () => {
  const fetchImpl = async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'commons.wikimedia.org' && url.pathname.startsWith('/w/rest.php')) {
      return jsonResponse({ error: 'busy' }, 503)
    }
    if (url.hostname === 'commons.wikimedia.org' && url.searchParams.get('list') === 'search') {
      return jsonResponse({ query: { search: [{ title: 'File:Serama-Rooster.jpg' }] } })
    }
    if (url.hostname === 'commons.wikimedia.org' && url.searchParams.get('prop') === 'imageinfo') {
      return jsonResponse({ query: { pages: [seramaPage()] } })
    }
    throw new Error(`Unexpected request in test: ${url}`)
  }
  const result = await findExternalImage({
    profile: profileFor('塞拉玛饲养指南'),
    settings: DEFAULT_AUTOMATION_SETTINGS,
    allowGeneric: false,
    fetchImpl,
    requestDelayMs: 0,
  })
  assert.equal(result.candidate?.title, 'Serama-Rooster')
})

test('downloads reject non-Wikimedia hosts and validate bytes, type and size', async () => {
  const candidate = {
    downloadUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/f/f0/Serama-Rooster.jpg/1920px-Serama-Rooster.jpg',
  }
  let fetchCalled = 0
  const goodFetch = async () => {
    fetchCalled += 1
    return imageResponse()
  }

  const asset = await downloadExternalImage(candidate, { fetchImpl: goodFetch })
  assert.equal(asset.mimeType, 'image/jpeg')
  assert.equal(asset.data.length, TINY_JPEG.length)
  assert.match(asset.fileName, /^wikimedia-chicken-[0-9a-f]{12}\.jpg$/)
  assert.equal(asset.sourceUrl, candidate.downloadUrl)
  assert.equal(fetchCalled, 1)

  await assert.rejects(
    downloadExternalImage({ downloadUrl: 'https://example.com/chicken.jpg' }, { fetchImpl: goodFetch }),
    /host is not allowed/,
  )
  await assert.rejects(
    downloadExternalImage(candidate, {
      fetchImpl: async () => imageResponse(Buffer.from('not an image'), 'image/jpeg'),
    }),
    /not a supported image/,
  )
  await assert.rejects(
    downloadExternalImage(candidate, {
      fetchImpl: async () => new Response('hello', { status: 200, headers: { 'Content-Type': 'text/plain' } }),
    }),
    /unsupported content type/,
  )
  await assert.rejects(
    downloadExternalImage(candidate, {
      fetchImpl: async () => new Response(TINY_JPEG, {
        status: 200,
        headers: { 'Content-Type': 'image/png', 'Content-Length': '22' },
      }),
    }),
    /does not match its content type/,
  )
  await assert.rejects(
    downloadExternalImage(candidate, {
      fetchImpl: async () => new Response(TINY_JPEG, {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg', 'Content-Length': '999999' },
      }),
      maxBytes: 100000,
    }),
    /too large/,
  )
})

function externalAutoPublishFetch() {
  const calls = []
  const fetchImpl = async (input) => {
    const url = new URL(String(input))
    calls.push(url)
    if (url.hostname === 'commons.wikimedia.org' && url.pathname.startsWith('/w/rest.php/v1/search/page')) {
      return jsonResponse({
        pages: url.searchParams.get('q') === 'Serama chicken'
          ? [{ title: 'File:Serama-Rooster.jpg' }]
          : [],
      })
    }
    if (url.hostname === 'commons.wikimedia.org' && url.pathname === '/w/api.php' && url.searchParams.get('prop') === 'imageinfo') {
      return jsonResponse({ query: { pages: [seramaPage()] } })
    }
    if (url.hostname === 'thumb.wikimedia.org' || url.hostname === 'upload.wikimedia.org') {
      return imageResponse()
    }
    throw new Error(`Unexpected request in test: ${url}`)
  }
  return { fetchImpl, calls }
}

function externalAutoPublisher(mediaId = 700) {
  const calls = {
    uploaded: [],
    mediaUpdates: [],
    created: [],
    mediaList: [],
  }
  const uploadedMedia = {
    id: mediaId,
    title: { raw: 'Serama-Rooster', rendered: 'Serama-Rooster' },
    alt_text: '',
    caption: { raw: '', rendered: '' },
    description: { raw: '', rendered: '' },
    media_type: 'image',
    mime_type: 'image/jpeg',
    source_url: 'https://example.com/wp-content/uploads/serama.jpg',
    post: null,
    media_details: {
      width: 1600,
      height: 1200,
      sizes: {
        large: { source_url: 'https://example.com/wp-content/uploads/serama-large.jpg', width: 1600, height: 1200 },
      },
    },
  }
  return {
    calls,
    async listPosts() {
      return { posts: [], total: 0, totalPages: 0 }
    },
    async listMedia() {
      return { media: calls.mediaList, total: calls.mediaList.length, totalPages: 1 }
    },
    async getSiteInfo() {
      return {}
    },
    async uploadMedia(options) {
      calls.uploaded.push(options)
      return { ...uploadedMedia }
    },
    async updateMedia(id, changes) {
      calls.mediaUpdates.push({ id, changes })
      return {
        ...uploadedMedia,
        alt_text: changes.altText ?? '',
        caption: { raw: changes.caption ?? '', rendered: changes.caption ?? '' },
        description: { raw: changes.description ?? '', rendered: changes.description ?? '' },
      }
    },
    async createPost(options) {
      calls.created.push(options)
      return {
        id: 601,
        status: options.status ?? 'draft',
        title: { raw: options.title, rendered: options.title },
        content: { raw: options.content, rendered: options.content },
        link: 'https://example.com/601',
      }
    },
  }
}

function autoConfig(overrides = {}) {
  return {
    baseUrl: 'https://example.com',
    defaultStatus: 'draft',
    autoInternalLinks: false,
    maxInternalLinks: 0,
    relatedLinks: true,
    relatedSectionTitle: '相关阅读',
    autoImage: true,
    insertInlineImage: false,
    setFeaturedImage: true,
    imageFallback: true,
    defaultImageAlt: '观赏鸡图片',
    externalImages: true,
    externalImageMinWidth: 800,
    externalImageUserAgent: 'test-agent',
    minAnchorLength: 2,
    searchMaxPosts: 10,
    searchMaxMedia: 10,
    updateMediaAlt: true,
    topicGroups: DEFAULT_AUTOMATION_SETTINGS.topicGroups,
    breeds: DEFAULT_AUTOMATION_SETTINGS.breeds,
    ...overrides,
  }
}

test('auto publish uploads a licensed external image, adds its credit and sets the featured image', async () => {
  const { fetchImpl } = externalAutoPublishFetch()
  const publisher = externalAutoPublisher()
  const originalFetch = globalThis.fetch
  globalThis.fetch = fetchImpl
  try {
    const result = await autoPublishPost(
      publisher,
      autoConfig(),
      {
        title: '塞拉玛饲养指南',
        content: '<p>塞拉玛体型小，注意保温。</p>',
        contentFormat: 'html',
        externalImage: true,
      },
    )
    assert.equal(result.applied, true)
    assert.equal(result.operation, 'create')
    assert.equal(result.image?.mediaId, 700)
    assert.equal(result.image?.match, 'breed')
    assert.equal(result.image?.matchedBreed, '塞拉玛')
    assert.equal(result.image?.featuredSet, true)
    assert.equal(result.image?.altUpdated, true)
    assert.equal(result.image?.inlineInserted, false)
    assert.equal(result.image?.external?.provider, 'Wikimedia Commons')
    assert.equal(result.image?.external?.licenseName, 'CC BY-SA 4.0')
    assert.equal(result.image?.external?.author, 'Sammyandchicken')

    assert.equal(publisher.calls.uploaded.length, 1)
    assert.match(publisher.calls.uploaded[0].fileName, /^wikimedia-chicken-[0-9a-f]{12}\.jpg$/)
    assert.equal(publisher.calls.uploaded[0].mimeType, 'image/jpeg')
    assert.ok(publisher.calls.uploaded[0].data.length > 0)

    assert.equal(publisher.calls.mediaUpdates.length, 1)
    assert.equal(publisher.calls.mediaUpdates[0].changes.altText, '塞拉玛观赏鸡图片')
    assert.match(publisher.calls.mediaUpdates[0].changes.caption, /Wikimedia Commons/)
    assert.match(publisher.calls.mediaUpdates[0].changes.caption, /CC BY-SA 4\.0/)
    assert.match(publisher.calls.mediaUpdates[0].changes.description, /commons\.wikimedia\.org/)

    assert.equal(publisher.calls.created.length, 1)
    assert.equal(publisher.calls.created[0].featuredMedia, 700)
    assert.match(publisher.calls.created[0].content, /dsh-wp-publisher:image-credit:start/)
    assert.match(publisher.calls.created[0].content, /Wikimedia Commons/)
    assert.match(publisher.calls.created[0].content, /CC BY-SA 4\.0/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('auto publish replaces a generic site image with a breed-specific external image', async () => {
  const { fetchImpl } = externalAutoPublishFetch()
  const publisher = externalAutoPublisher()
  publisher.calls.mediaList.push({
    id: 100,
    title: { raw: '观赏鸡', rendered: '观赏鸡' },
    alt_text: '观赏鸡图片',
    caption: { raw: '', rendered: '' },
    description: { raw: '', rendered: '' },
    media_type: 'image',
    mime_type: 'image/jpeg',
    source_url: 'https://example.com/site-generic.jpg',
    post: null,
    media_details: { width: 1200, height: 800, sizes: {} },
  })
  const originalFetch = globalThis.fetch
  globalThis.fetch = fetchImpl
  try {
    const result = await autoPublishPost(
      publisher,
      autoConfig(),
      {
        title: '塞拉玛饲养指南',
        content: '<p>塞拉玛体型小，注意保温。</p>',
        contentFormat: 'html',
      },
    )
    assert.equal(result.image?.mediaId, 700)
    assert.equal(result.image?.matchedBreed, '塞拉玛')
    assert.equal(result.image?.external?.provider, 'Wikimedia Commons')
    assert.equal(publisher.calls.uploaded.length, 1)
    assert.equal(publisher.calls.mediaUpdates.length, 1)
    assert.equal(publisher.calls.mediaUpdates[0].id, 700)
    assert.ok(!result.warnings.some((warning) => warning.includes('No 塞拉玛-specific image')))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('auto publish external image preview does not upload media', async () => {
  const { fetchImpl } = externalAutoPublishFetch()
  const publisher = externalAutoPublisher()
  const originalFetch = globalThis.fetch
  globalThis.fetch = fetchImpl
  try {
    const result = await autoPublishPost(
      publisher,
      autoConfig(),
      {
        title: '塞拉玛饲养指南',
        content: '<p>塞拉玛体型小，注意保温。</p>',
        contentFormat: 'html',
        dryRun: true,
      },
    )
    assert.equal(result.applied, false)
    assert.equal(result.dryRun, true)
    assert.equal(result.image?.mediaId, 0)
    assert.equal(result.image?.external?.provider, 'Wikimedia Commons')
    assert.equal(publisher.calls.uploaded.length, 0)
    assert.equal(publisher.calls.mediaUpdates.length, 0)
    assert.equal(publisher.calls.created.length, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('WordPress client uploads binary media and writes attribution metadata', async () => {
  const calls = []
  const media = {
    id: 700,
    title: { rendered: 'Serama-Rooster' },
    alt_text: '',
    caption: { rendered: '' },
    description: { rendered: '' },
    media_type: 'image',
    mime_type: 'image/jpeg',
    source_url: 'http://127.0.0.1/wp-content/uploads/serama.jpg',
    post: null,
    media_details: { width: 1600, height: 1200, sizes: {} },
  }
  const server = http.createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    calls.push({
      method: request.method,
      pathname: new URL(request.url, 'http://127.0.0.1').pathname,
      headers: request.headers,
      body,
    })
    response.writeHead(request.method === 'POST' && request.url === '/wp-json/wp/v2/media' ? 201 : 200, {
      'Content-Type': 'application/json',
    })
    response.end(JSON.stringify(media))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  try {
    const publisher = new DshWpPublisher({
      baseUrl: `http://127.0.0.1:${address.port}`,
      username: 'admin',
      applicationPasswordEnv: 'TEST_PASSWORD',
      applicationPassword: 'test password',
    })
    const uploaded = await publisher.uploadMedia({
      data: TINY_JPEG,
      fileName: 'wikimedia-chicken-test.jpg',
      mimeType: 'image/jpeg',
    })
    assert.equal(uploaded.id, 700)
    assert.equal(calls[0].pathname, '/wp-json/wp/v2/media')
    assert.match(String(calls[0].headers['content-disposition']), /filename="wikimedia-chicken-test\.jpg"/)
    assert.equal(calls[0].headers['content-type'], 'image/jpeg')
    assert.match(String(calls[0].headers.authorization), /^Basic /)
    assert.deepEqual(calls[0].body, TINY_JPEG)

    await publisher.updateMedia(700, {
      altText: '塞拉玛观赏鸡图片',
      title: 'Serama-Rooster',
      caption: '图片来源：Wikimedia Commons',
      description: '来源：https://commons.wikimedia.org/wiki/File:Serama-Rooster.jpg',
    })
    assert.equal(calls[1].pathname, '/wp-json/wp/v2/media/700')
    const payload = JSON.parse(calls[1].body.toString('utf8'))
    assert.equal(payload.alt_text, '塞拉玛观赏鸡图片')
    assert.equal(payload.title, 'Serama-Rooster')
    assert.equal(payload.caption, '图片来源：Wikimedia Commons')
    assert.match(payload.description, /commons\.wikimedia\.org/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
