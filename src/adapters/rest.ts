/**
 * Generic REST adapter.
 *
 * Contract (all paths are relative to baseUrl and configurable):
 *   POST   {create}          create, body is the unified Article payload
 *   PATCH  {update}          update, {id} is replaced with the article ID
 *   GET    {get}             read one article
 *   GET    {search}          list/search, query params default to q and limit
 *   GET    {health}          optional connection check
 *
 * Responses may be the article object directly or wrapped in `data`,
 * `article` or `post`. Search may return an array, `{ items }`, or
 * `{ posts, media, categories }`. The create request always carries an
 * `Idempotency-Key` header; adapters do not retry automatically.
 */

import {
  resolveArticleStatus,
  type Article,
  type ArticleId,
  type ArticleMedia,
  type ArticleStatus,
  type TaxonomyRef,
} from '../article.js'
import { classifyHttpStatus, PublisherError } from '../errors.js'
import { appendPathId, joinSiteUrl, normalizeBaseUrl } from '../url.js'
import type { RestPathsConfig } from '../sites.js'
import { plainText } from '../automation.js'
import type {
  AdapterArticle,
  AdapterCapabilities,
  AdapterPublishOptions,
  AdapterPublishResult,
  SiteAdapter,
  SiteConnectionInfo,
  SiteSearchOptions,
  SiteSearchResult,
  SiteSearchPost,
} from './types.js'

export interface RestAdapterOptions {
  siteId: string
  label?: string
  baseUrl: string
  defaultStatus?: ArticleStatus
  timeoutMs?: number
  paths?: RestPathsConfig
  updateMethod?: 'PUT' | 'PATCH' | 'POST'
  queryParam?: string
  limitParam?: string
  authHeaders?: Record<string, string>
}

interface RestRequestOptions {
  body?: unknown
  idempotencyKey?: string
  signal?: AbortSignal
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asArticleId(value: unknown, field: string): ArticleId {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  throw new PublisherError(`${field} is missing or invalid in the REST response.`, {
    category: 'invalid_response',
    code: 'REST_INVALID_RESPONSE',
  })
}

function readText(value: unknown): string {
  if (typeof value === 'string') return plainText(value)
  if (isPlainObject(value)) {
    const raw = value.raw
    if (typeof raw === 'string') return plainText(raw)
    const rendered = value.rendered
    if (typeof rendered === 'string') return plainText(rendered)
  }
  return ''
}

function readLink(value: Record<string, unknown>): string | undefined {
  const link = value.link ?? value.url
  return typeof link === 'string' && link.trim() !== '' ? link : undefined
}

function unwrapArticle(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new PublisherError('REST response must be an object.', {
      category: 'invalid_response',
      code: 'REST_INVALID_RESPONSE',
    })
  }
  if (value.id !== undefined || value.title !== undefined) return value
  for (const key of ['data', 'article', 'post', 'item']) {
    if (isPlainObject(value[key])) return unwrapArticle(value[key])
  }
  return value
}

function readErrorBody(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') return value.trim().slice(0, 500)
  if (!isPlainObject(value)) return undefined
  const error = value.error
  if (typeof error === 'string' && error.trim() !== '') return error.trim().slice(0, 500)
  if (isPlainObject(error)) {
    const message = error.message ?? error.detail
    if (typeof message === 'string' && message.trim() !== '') return message.trim().slice(0, 500)
  }
  const message = value.message ?? value.detail ?? value.code
  return typeof message === 'string' && message.trim() !== '' ? message.trim().slice(0, 500) : undefined
}

function readTaxonomyRefs(value: unknown): TaxonomyRef[] {
  if (!Array.isArray(value)) return []
  const refs: TaxonomyRef[] = []
  for (const entry of value) {
    if (typeof entry === 'string' || typeof entry === 'number') {
      refs.push(entry)
      continue
    }
    if (isPlainObject(entry)) {
      const candidate = entry.id ?? entry.slug ?? entry.name
      if (typeof candidate === 'string' || typeof candidate === 'number') refs.push(candidate)
    }
  }
  return refs
}

function mediaPayload(article: Article): ArticleMedia | undefined {
  if (article.featuredMedia === undefined) return undefined
  return {
    ...(article.featuredMedia.id === undefined ? {} : { id: article.featuredMedia.id }),
    ...(article.featuredMedia.url === undefined ? {} : { url: article.featuredMedia.url }),
    ...(article.featuredMedia.alt === undefined ? {} : { alt: article.featuredMedia.alt }),
  }
}

function articlePayload(article: Article, status: ArticleStatus | undefined, idempotencyKey?: string): Record<string, unknown> {
  const media = mediaPayload(article)
  return {
    title: article.title,
    content: article.content,
    contentFormat: 'html',
    ...(status === undefined ? {} : { status }),
    ...(article.excerpt === undefined ? {} : { excerpt: article.excerpt }),
    ...(article.slug === undefined ? {} : { slug: article.slug }),
    ...(article.categories === undefined ? {} : { categories: article.categories }),
    ...(article.tags === undefined ? {} : { tags: article.tags }),
    ...(media === undefined ? {} : { featuredMedia: media }),
    ...(article.meta === undefined ? {} : { meta: article.meta }),
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
  }
}

export class RestAdapter implements SiteAdapter {
  readonly siteId: string
  readonly kind = 'rest' as const
  readonly label?: string
  readonly defaultStatus: ArticleStatus
  readonly capabilities: AdapterCapabilities = {
    publish: true,
    update: true,
    search: true,
    mediaLibrary: false,
    automaticInternalLinks: false,
    draftStatus: true,
  }
  readonly baseUrl: string
  private readonly timeoutMs: number
  private readonly paths: Required<Pick<RestPathsConfig, 'create' | 'update' | 'get' | 'search'>> & Pick<RestPathsConfig, 'health'>
  private readonly updateMethod: 'PUT' | 'PATCH' | 'POST'
  private readonly queryParam: string
  private readonly limitParam: string
  private readonly authHeaders: Record<string, string>

  constructor(options: RestAdapterOptions) {
    this.siteId = options.siteId
    this.label = options.label
    this.baseUrl = normalizeBaseUrl(options.baseUrl)
    this.defaultStatus = options.defaultStatus ?? 'draft'
    this.timeoutMs = options.timeoutMs ?? 15_000
    this.paths = {
      create: options.paths?.create ?? '/articles',
      update: options.paths?.update ?? '/articles/{id}',
      get: options.paths?.get ?? options.paths?.update ?? '/articles/{id}',
      search: options.paths?.search ?? '/articles',
      ...(options.paths?.health === undefined ? {} : { health: options.paths.health }),
    }
    this.updateMethod = options.updateMethod ?? 'PATCH'
    this.queryParam = options.queryParam ?? 'q'
    this.limitParam = options.limitParam ?? 'limit'
    this.authHeaders = { ...(options.authHeaders ?? {}) }
  }

  private endpoint(path: string, id?: ArticleId): string {
    return joinSiteUrl(this.baseUrl, id === undefined ? path : appendPathId(path, id))
  }

  private async request(
    method: string,
    url: string,
    options: RestRequestOptions = {},
  ): Promise<unknown> {
    const controller = new AbortController()
    const abortFromCaller = () => controller.abort()
    if (options.signal?.aborted) controller.abort()
    else options.signal?.addEventListener('abort', abortFromCaller, { once: true })
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(options.idempotencyKey === undefined ? {} : { 'Idempotency-Key': options.idempotencyKey }),
          ...this.authHeaders,
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        signal: controller.signal,
      })
      if (!response.ok) {
        const text = await response.text()
        let detail: string | undefined
        if (text.trim() !== '') {
          try {
            detail = readErrorBody(JSON.parse(text)) ?? text.trim().slice(0, 500)
          } catch {
            detail = text.trim().slice(0, 500)
          }
        }
        const classified = classifyHttpStatus(response.status)
        const suffix = detail === undefined ? '' : `: ${detail}`
        throw new PublisherError(`REST API error (HTTP ${response.status} ${response.statusText})${suffix}`, {
          category: classified.category,
          retryable: classified.retryable,
          httpStatus: response.status,
          code: 'REST_HTTP_ERROR',
        })
      }
      if (response.status === 204) return undefined
      // Keep the timeout and caller-abort listener active through the body read.
      const text = await response.text()
      if (text.trim() === '') return undefined
      try {
        return JSON.parse(text)
      } catch (error) {
        throw new PublisherError('REST response was not valid JSON.', {
          category: 'invalid_response',
          code: 'REST_INVALID_JSON',
          cause: error,
        })
      }
    } catch (error) {
      if (error instanceof PublisherError) throw error
      if (options.signal?.aborted) {
        throw new PublisherError('REST request was cancelled.', {
          category: 'cancelled',
          code: 'REST_CANCELLED',
          cause: error,
        })
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new PublisherError(`REST request timed out after ${this.timeoutMs}ms.`, {
          category: 'timeout',
          retryable: true,
          code: 'REST_TIMEOUT',
          cause: error,
        })
      }
      throw new PublisherError(`REST network request failed: ${error instanceof Error ? error.message : String(error)}`, {
        category: 'network',
        retryable: true,
        code: 'REST_NETWORK',
        cause: error,
      })
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', abortFromCaller)
    }
  }

  async testConnection(signal?: AbortSignal): Promise<SiteConnectionInfo> {
    if (this.paths.health !== undefined) {
      await this.request('GET', this.endpoint(this.paths.health), { signal })
    } else {
      const url = new URL(this.endpoint(this.paths.search))
      url.searchParams.set(this.limitParam, '1')
      const sample = await this.request('GET', url.toString(), { signal })
      parseSearchResponse(sample)
    }
    return {
      connected: true,
      siteId: this.siteId,
      adapter: 'rest',
      ...(this.label === undefined ? {} : { label: this.label }),
      siteUrl: this.baseUrl,
      writable: true,
    }
  }

  async publish(article: Article, options: AdapterPublishOptions = {}): Promise<AdapterPublishResult> {
    const status = resolveArticleStatus(article.status, this.defaultStatus)
    const data = unwrapArticle(await this.request('POST', this.endpoint(this.paths.create), {
      body: articlePayload(article, status, options.idempotencyKey),
      ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    }))
    const id = asArticleId(data.id, 'id')
    return {
      id,
      status: typeof data.status === 'string' ? data.status : status,
      title: readText(data.title) || article.title,
      ...(readLink(data) === undefined ? {} : { link: readLink(data) }),
      ...(typeof data.editLink === 'string' && data.editLink !== '' ? { editLink: data.editLink } : {}),
    }
  }

  async update(id: ArticleId, article: Article, options: AdapterPublishOptions = {}): Promise<AdapterPublishResult> {
    const status = article.status
    const data = unwrapArticle(await this.request(this.updateMethod, this.endpoint(this.paths.update, id), {
      body: articlePayload(article, status, options.idempotencyKey),
      ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    }))
    return {
      id: data.id === undefined ? id : asArticleId(data.id, 'id'),
      status: typeof data.status === 'string' ? data.status : (status ?? article.status ?? 'updated'),
      title: readText(data.title) || article.title,
      ...(readLink(data) === undefined ? {} : { link: readLink(data) }),
      ...(typeof data.editLink === 'string' && data.editLink !== '' ? { editLink: data.editLink } : {}),
    }
  }

  async get(id: ArticleId, signal?: AbortSignal): Promise<AdapterArticle> {
    const data = unwrapArticle(await this.request('GET', this.endpoint(this.paths.get, id), { signal }))
    let content: string | undefined
    if (typeof data.content === 'string') {
      content = data.content
    } else if (isPlainObject(data.content)) {
      if (typeof data.content.raw === 'string') content = data.content.raw
      else if (typeof data.content.rendered === 'string') content = data.content.rendered
    }
    return {
      id: data.id === undefined ? id : asArticleId(data.id, 'id'),
      title: readText(data.title),
      ...(content === undefined ? {} : { content }),
      ...(typeof data.excerpt === 'string' ? { excerpt: data.excerpt } : {}),
      ...(typeof data.slug === 'string' ? { slug: data.slug } : {}),
      status: typeof data.status === 'string' ? data.status : 'unknown',
      ...(readLink(data) === undefined ? {} : { link: readLink(data) }),
      ...(typeof data.editLink === 'string' && data.editLink !== '' ? { editLink: data.editLink } : {}),
      ...(data.categories === undefined ? {} : { categories: readTaxonomyRefs(data.categories) }),
      ...(data.tags === undefined ? {} : { tags: readTaxonomyRefs(data.tags) }),
      ...(isPlainObject(data.featuredMedia)
        ? {
            featuredMedia: {
              ...(data.featuredMedia.id === undefined ? {} : { id: asArticleId(data.featuredMedia.id, 'featuredMedia.id') }),
              ...(typeof data.featuredMedia.url === 'string' ? { url: data.featuredMedia.url } : {}),
              ...(typeof data.featuredMedia.alt === 'string' ? { alt: data.featuredMedia.alt } : {}),
            },
          }
        : {}),
    }
  }

  async search(options: SiteSearchOptions = {}): Promise<SiteSearchResult> {
    const url = new URL(this.endpoint(this.paths.search))
    const query = (options.query ?? '').trim()
    if (query !== '') url.searchParams.set(this.queryParam, query)
    if (options.limit !== undefined) url.searchParams.set(this.limitParam, String(options.limit))
    const raw = await this.request('GET', url.toString(), { signal: options.signal })
    return parseSearchResponse(raw)
  }
}

const POST_ARRAY_KEYS = ['posts', 'items', 'results', 'articles'] as const

function hasPostArray(value: Record<string, unknown>): boolean {
  return POST_ARRAY_KEYS.some((key) => Array.isArray(value[key]))
}

function findSearchPayload(value: unknown): unknown {
  if (Array.isArray(value)) return value
  if (!isPlainObject(value)) return value
  if (hasPostArray(value)) return value
  for (const key of ['data', 'result', 'payload']) {
    const nested = value[key]
    if (nested === undefined) continue
    const resolved = findSearchPayload(nested)
    if (Array.isArray(resolved) || (isPlainObject(resolved) && hasPostArray(resolved))) return resolved
  }
  return value
}

function parseSearchResponse(raw: unknown): SiteSearchResult {
  if (raw === undefined) return { posts: [], media: [], categories: [] }
  const value = findSearchPayload(raw)
  if (Array.isArray(value)) {
    return {
      posts: value.map(parsePost),
      media: [],
      categories: [],
    }
  }
  if (!isPlainObject(value) || !hasPostArray(value)) {
    throw new PublisherError(
      'REST search response must be an array of posts or an object with posts/items/results/articles.',
      { category: 'invalid_response', code: 'REST_INVALID_RESPONSE' },
    )
  }
  const postsRaw = POST_ARRAY_KEYS
    .map((key) => value[key])
    .find((entry): entry is unknown[] => Array.isArray(entry)) ?? []
  if (value.media !== undefined && !Array.isArray(value.media)) {
    throw new PublisherError('REST search response media field must be an array.', {
      category: 'invalid_response',
      code: 'REST_INVALID_RESPONSE',
    })
  }
  if (value.categories !== undefined && !Array.isArray(value.categories)) {
    throw new PublisherError('REST search response categories field must be an array.', {
      category: 'invalid_response',
      code: 'REST_INVALID_RESPONSE',
    })
  }
  const mediaRaw = Array.isArray(value.media) ? value.media : []
  const categoriesRaw = Array.isArray(value.categories) ? value.categories : []
  return {
    posts: postsRaw.map(parsePost),
    media: mediaRaw.map((entry) => {
      const item = isPlainObject(entry) ? entry : {}
      const url = item.url ?? item.source_url
      return {
        id: asArticleId(item.id, 'media.id'),
        title: readText(item.title),
        url: typeof url === 'string' ? url : '',
        alt: typeof item.alt === 'string' ? item.alt : typeof item.alt_text === 'string' ? item.alt_text : '',
      }
    }),
    categories: categoriesRaw.map((entry) => {
      const item = isPlainObject(entry) ? entry : {}
      const id = item.id ?? item.slug ?? item.name
      return {
        id: asArticleId(id, 'category.id'),
        name: readText(item.name) || readText(item.title) || String(id ?? ''),
        count: typeof item.count === 'number' && Number.isFinite(item.count) ? item.count : 0,
      }
    }),
  }
}

function parsePost(entry: unknown): SiteSearchPost {
  const item = isPlainObject(entry) ? entry : {}
  const id = asArticleId(item.id, 'post.id')
  const link = item.link ?? item.url ?? ''
  return {
    id,
    title: readText(item.title),
    link: typeof link === 'string' ? link : '',
    categories: readTaxonomyRefs(item.categories),
    ...(item.featuredMedia !== undefined
      ? { featuredMedia: asArticleId(item.featuredMedia, 'post.featuredMedia') }
      : item.featured_media !== undefined
        ? { featuredMedia: asArticleId(item.featured_media, 'post.featured_media') }
        : {}),
    ...(typeof item.date === 'string' ? { date: item.date } : {}),
    ...(typeof item.status === 'string' ? { status: item.status } : {}),
  }
}

export function buildBasicAuthHeader(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`
}

export function restAuthHeadersFromSite(
  auth: { type?: 'none' | 'bearer' | 'basic' | 'header'; tokenEnv?: string; headerName?: string; prefix?: string } | undefined,
  resolved: { token?: string; username?: string; password?: string },
): Record<string, string> {
  const type = auth?.type ?? 'none'
  if (type === 'bearer') {
    if (resolved.token === undefined) throw new PublisherError('REST bearer token was not resolved.', { category: 'config' })
    return { Authorization: `Bearer ${resolved.token}` }
  }
  if (type === 'basic') {
    if (resolved.password === undefined) throw new PublisherError('REST basic password was not resolved.', { category: 'config' })
    return { Authorization: buildBasicAuthHeader(resolved.username ?? '', resolved.password) }
  }
  if (type === 'header') {
    if (resolved.token === undefined || auth?.headerName === undefined) {
      throw new PublisherError('REST header auth token was not resolved.', { category: 'config' })
    }
    return { [auth.headerName]: `${auth.prefix ?? ''}${resolved.token}` }
  }
  return {}
}

