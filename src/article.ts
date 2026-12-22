/**
 * Canonical Article model shared by every site adapter.
 *
 * Content is HTML inside the model. Markdown input is converted once, before
 * an adapter sees it, so adapters never need to know which markup dialect the
 * caller used. Target-local identifiers (post IDs, category IDs and media IDs)
 * may be numbers or strings because WordPress uses integers while other
 * targets commonly use slugs or UUIDs.
 */

import { renderMarkdownToHtml } from '../lib/markdown.js'
import { PublisherError } from './errors.js'

export const ARTICLE_STATUSES = ['draft', 'publish', 'pending', 'private'] as const
export type ArticleStatus = (typeof ARTICLE_STATUSES)[number]

export type ArticleId = string | number
export type TaxonomyRef = string | number

export interface ArticleMedia {
  id?: ArticleId
  url?: string
  alt?: string
}

export interface ArticleInput {
  title: string
  /** Markdown or HTML body, according to contentFormat (default markdown). */
  content: string
  contentFormat?: 'markdown' | 'html'
  excerpt?: string
  slug?: string
  status?: ArticleStatus
  categories?: TaxonomyRef[]
  tags?: TaxonomyRef[]
  featuredMedia?: ArticleMedia | ArticleId
  meta?: Record<string, unknown>
  /** Caller-supplied idempotency key. Normally derived by the runtime. */
  idempotencyKey?: string
}

export interface Article {
  title: string
  /** Canonical HTML body. */
  content: string
  excerpt?: string
  slug?: string
  status?: ArticleStatus
  categories?: TaxonomyRef[]
  tags?: TaxonomyRef[]
  featuredMedia?: ArticleMedia
  meta?: Record<string, unknown>
  idempotencyKey?: string
}

export function assertArticleStatus(value: unknown, field = 'status'): ArticleStatus {
  if (typeof value !== 'string' || !(ARTICLE_STATUSES as readonly string[]).includes(value)) {
    throw new PublisherError(
      `${field} must be one of ${ARTICLE_STATUSES.join(', ')}.`,
      { category: 'validation' },
    )
  }
  return value as ArticleStatus
}

function normalizeTextRefs(value: unknown, field: string): TaxonomyRef[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new PublisherError(`${field} must be an array of IDs or names.`, { category: 'validation' })
  }
  const refs: TaxonomyRef[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry === 'number') {
      if (!Number.isSafeInteger(entry) || entry < 0) {
        throw new PublisherError(`${field} must contain only non-negative integers or non-empty strings.`, { category: 'validation' })
      }
      const token = `n:${entry}`
      if (!seen.has(token)) {
        seen.add(token)
        refs.push(entry)
      }
      continue
    }
    if (typeof entry === 'string') {
      const normalized = entry.trim()
      if (normalized === '') {
        throw new PublisherError(`${field} must contain only non-negative integers or non-empty strings.`, { category: 'validation' })
      }
      const token = `s:${normalized}`
      if (!seen.has(token)) {
        seen.add(token)
        refs.push(normalized)
      }
      continue
    }
    throw new PublisherError(`${field} must contain only non-negative integers or non-empty strings.`, { category: 'validation' })
  }
  return refs
}

export function normalizeFeaturedMedia(value: ArticleMedia | ArticleId | undefined): ArticleMedia | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'number' || typeof value === 'string') {
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) {
      throw new PublisherError('featuredMedia must be a non-negative integer or a non-empty string.', { category: 'validation' })
    }
    if (typeof value === 'string' && value.trim() === '') {
      throw new PublisherError('featuredMedia must be a non-negative integer or a non-empty string.', { category: 'validation' })
    }
    return { id: value }
  }
  if (value === null || typeof value !== 'object') {
    throw new PublisherError('featuredMedia must be an ID or an object with id, url or alt.', { category: 'validation' })
  }
  const media: ArticleMedia = {}
  if (value.id !== undefined) {
    if (typeof value.id === 'number' && (!Number.isSafeInteger(value.id) || value.id < 0)) {
      throw new PublisherError('featuredMedia.id must be a non-negative integer or a non-empty string.', { category: 'validation' })
    }
    if (typeof value.id === 'string' && value.id.trim() === '') {
      throw new PublisherError('featuredMedia.id must be a non-negative integer or a non-empty string.', { category: 'validation' })
    }
    if (typeof value.id !== 'number' && typeof value.id !== 'string') {
      throw new PublisherError('featuredMedia.id must be a non-negative integer or a non-empty string.', { category: 'validation' })
    }
    media.id = value.id
  }
  if (value.url !== undefined) {
    if (typeof value.url !== 'string' || value.url.trim() === '') {
      throw new PublisherError('featuredMedia.url must be a non-empty string.', { category: 'validation' })
    }
    media.url = value.url.trim()
  }
  if (value.alt !== undefined) {
    if (typeof value.alt !== 'string') {
      throw new PublisherError('featuredMedia.alt must be a string.', { category: 'validation' })
    }
    media.alt = value.alt
  }
  if (media.id === undefined && media.url === undefined) {
    throw new PublisherError('featuredMedia needs an id or a url.', { category: 'validation' })
  }
  return media
}

/** Validate and normalize plugin/tool input into the canonical Article shape. */
export function normalizeArticle(input: ArticleInput): Article {
  if (input === null || typeof input !== 'object') {
    throw new PublisherError('An article is required.', { category: 'validation' })
  }
  if (typeof input.title !== 'string' || input.title.trim() === '') {
    throw new PublisherError('Article title must not be empty.', { category: 'validation' })
  }
  if (typeof input.content !== 'string') {
    throw new PublisherError('Article content must be a string.', { category: 'validation' })
  }
  const contentFormat = input.contentFormat ?? 'markdown'
  if (contentFormat !== 'markdown' && contentFormat !== 'html') {
    throw new PublisherError('contentFormat must be markdown or html.', { category: 'validation' })
  }
  if (input.excerpt !== undefined && typeof input.excerpt !== 'string') {
    throw new PublisherError('Article excerpt must be a string.', { category: 'validation' })
  }
  if (input.slug !== undefined && typeof input.slug !== 'string') {
    throw new PublisherError('Article slug must be a string.', { category: 'validation' })
  }
  if (input.idempotencyKey !== undefined && (typeof input.idempotencyKey !== 'string' || input.idempotencyKey.trim() === '')) {
    throw new PublisherError('idempotencyKey must be a non-empty string when provided.', { category: 'validation' })
  }
  if (input.meta !== undefined && (input.meta === null || typeof input.meta !== 'object' || Array.isArray(input.meta))) {
    throw new PublisherError('Article meta must be an object.', { category: 'validation' })
  }

  const content = contentFormat === 'html' ? input.content : renderMarkdownToHtml(input.content)
  const categories = normalizeTextRefs(input.categories, 'categories')
  const tags = normalizeTextRefs(input.tags, 'tags')
  const featuredMedia = normalizeFeaturedMedia(input.featuredMedia)
  const status = input.status === undefined ? undefined : assertArticleStatus(input.status)

  return {
    title: input.title.trim(),
    content,
    ...(input.excerpt === undefined ? {} : { excerpt: input.excerpt }),
    ...(input.slug === undefined ? {} : { slug: input.slug.trim() }),
    ...(status === undefined ? {} : { status }),
    ...(categories === undefined ? {} : { categories }),
    ...(tags === undefined ? {} : { tags }),
    ...(featuredMedia === undefined ? {} : { featuredMedia }),
    ...(input.meta === undefined ? {} : { meta: { ...input.meta } }),
    ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey.trim() }),
  }
}

/** Resolve a site default without ever silently upgrading a draft request. */
export function resolveArticleStatus(status: ArticleStatus | undefined, fallback: ArticleStatus | undefined): ArticleStatus {
  return status ?? fallback ?? 'draft'
}

/** True for the article states that are not public yet. */
export function isDraftStatus(status: ArticleStatus): boolean {
  return status !== 'publish'
}
