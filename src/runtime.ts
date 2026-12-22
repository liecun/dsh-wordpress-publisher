/**
 * Multi-site publishing runtime.
 *
 * The runtime owns site selection, credentials (by reference only), adapter
 * construction, draft defaults, idempotency and error context. Tool handlers
 * stay thin and expose one unified `siteId` selector.
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  ARTICLE_STATUSES,
  normalizeArticle,
  resolveArticleStatus,
  type Article,
  type ArticleId,
  type ArticleInput,
  type ArticleMedia,
  type ArticleStatus,
  type TaxonomyRef,
} from './article.js'
import {
  createCredentialResolver,
  requireCredential,
  type CredentialResolver,
} from './credentials.js'
import {
  attachErrorContext,
  PublisherError,
} from './errors.js'
import {
  autoPublishPost,
  type AutoPublishArgs,
  type AutoPublishConfig,
  type AutoPublishResult,
} from './auto-publish.js'
import {
  deriveIdempotencyKey,
  FileIdempotencyStore,
  type IdempotencyRecord,
  type IdempotencyStore,
} from './idempotency.js'
import { siteDescriptors, type SiteConfig, type WordPressSiteConfig } from './sites.js'
import type { Settings } from './config.js'
import { assertHttpBaseUrl, normalizeBaseUrl } from './url.js'
import {
  DshWpPublisher,
  toWordPressId,
  toWordPressTaxonomyIds,
  WordPressAdapter,
} from './adapters/wordpress.js'
import { RestAdapter, restAuthHeadersFromSite } from './adapters/rest.js'
import { StaticGitAdapter } from './adapters/static-git.js'
import type {
  SiteAdapter,
  SiteAdapterKind,
  SiteConnectionInfo,
  SiteSearchResult,
} from './adapters/types.js'

const LEGACY_CONFIG_MESSAGE = 'wordpress-publisher: WordPress site is not configured. '
  + 'Set config.baseUrl and config.username, or save credential refs WP_BASE_URL and WP_USERNAME '
  + '(environment variables with the same names also work).'

export interface SiteDescriptorOutput {
  siteId: string
  adapter: SiteAdapterKind
  label?: string
  default: boolean
  enabled: boolean
}

export interface RuntimeConnectionResult extends SiteConnectionInfo {
  availableSites: SiteDescriptorOutput[]
}

export interface CreateArticleResult {
  id: ArticleId
  status: string
  title: string
  link?: string
  editLink?: string
  siteId: string
  adapter: SiteAdapterKind
  deduplicated?: boolean
  warnings?: string[]
}

export interface SearchContentResult extends SiteSearchResult {
  siteId: string
  query: string
}

export interface AutoPublishRequest {
  title?: string
  content?: string
  contentFormat?: 'markdown' | 'html'
  postId?: ArticleId
  status?: ArticleStatus
  slug?: string
  excerpt?: string
  categories?: TaxonomyRef[]
  tags?: TaxonomyRef[]
  featuredMedia?: ArticleMedia | ArticleId
  autoInternalLinks?: boolean
  maxInternalLinks?: number
  autoImage?: boolean
  externalImage?: boolean
  insertInlineImage?: boolean
  setFeaturedImage?: boolean
  dryRun?: boolean
}

export interface AutoPublishRuntimeResult extends Omit<AutoPublishResult, 'id'> {
  id?: ArticleId
  siteId: string
  adapter: SiteAdapterKind
  deduplicated?: boolean
}

function isArticleStatus(value: string): value is ArticleStatus {
  return (ARTICLE_STATUSES as readonly string[]).includes(value)
}


function siteTargetIdentity(site: SiteConfig): Record<string, unknown> {
  if (site.adapter === 'wordpress') {
    return {
      adapter: 'wordpress',
      baseUrl: site.baseUrl ?? null,
      baseUrlRef: site.baseUrlRef ?? null,
      username: site.username ?? null,
      usernameRef: site.usernameRef ?? null,
      applicationPasswordEnv: site.applicationPasswordEnv ?? null,
      legacy: site.legacy === true,
    }
  }
  if (site.adapter === 'rest') {
    return {
      adapter: 'rest',
      baseUrl: site.baseUrl,
      auth: site.auth ?? null,
      paths: site.paths ?? null,
      updateMethod: site.updateMethod ?? null,
      queryParam: site.queryParam ?? null,
      limitParam: site.limitParam ?? null,
    }
  }
  return {
    adapter: 'static-git',
    repositoryPath: site.repositoryPath,
    contentDir: site.contentDir ?? null,
    draftsDir: site.draftsDir ?? null,
    fileExtension: site.fileExtension ?? null,
    branch: site.branch ?? null,
    pushTokenEnv: site.pushTokenEnv ?? null,
  }
}

function emptySearch(): AutoPublishResult['search'] {
  return { postsScanned: 0, mediaScanned: 0, relatedPosts: 0, topics: [], breeds: [] }
}

function genericAutoResult(input: {
  applied: boolean
  dryRun: boolean
  operation: 'create' | 'update'
  id?: ArticleId
  status: string
  title: string
  link?: string
  editLink?: string
  warnings: string[]
  siteId: string
  adapter: SiteAdapterKind
  deduplicated?: boolean
}): AutoPublishRuntimeResult {
  return {
    applied: input.applied,
    dryRun: input.dryRun,
    operation: input.operation,
    ...(input.id === undefined ? {} : { id: input.id }),
    status: input.status,
    title: input.title,
    ...(input.link === undefined ? {} : { link: input.link }),
    ...(input.editLink === undefined ? {} : { editLink: input.editLink }),
    internalLinks: [],
    search: emptySearch(),
    warnings: input.warnings,
    siteId: input.siteId,
    adapter: input.adapter,
    ...(input.deduplicated === true ? { deduplicated: true } : {}),
  }
}

export class PublisherRuntime {
  private readonly ctx: Context
  private readonly settings: Settings
  private readonly resolver: CredentialResolver
  private readonly store?: IdempotencyStore
  private readonly inflight = new Map<string, Promise<unknown>>()

  constructor(ctx: Context, settings: Settings) {
    this.ctx = ctx
    this.settings = settings
    this.resolver = createCredentialResolver(ctx)
    this.store = settings.idempotency.enabled
      ? new FileIdempotencyStore(settings.idempotency.file, { maxRecords: settings.idempotency.maxRecords })
      : undefined
  }

  siteDescriptors(): SiteDescriptorOutput[] {
    return siteDescriptors(this.settings.sites, this.settings.defaultSiteId)
  }

  resolveSite(siteId?: string): SiteConfig {
    if (siteId !== undefined && typeof siteId !== 'string') {
      throw attachErrorContext(
        new PublisherError('siteId must be a string when provided.', { category: 'validation', code: 'SITE_ID_INVALID' }),
        {},
      )
    }
    const requested = siteId === undefined ? undefined : siteId.trim()
    if (requested === '') {
      throw attachErrorContext(
        new PublisherError('siteId must not be empty when provided.', {
          category: 'validation',
          code: 'SITE_ID_EMPTY',
        }),
        {},
      )
    }
    const selected = requested ?? this.settings.defaultSiteId
    if (selected === undefined) {
      throw attachErrorContext(new PublisherError(
        'siteId is required because multiple sites are configured and no defaultSiteId is set. '
        + `Available sites: ${this.settings.sites.map((site) => site.id).join(', ')}.`,
        { category: 'config', code: 'SITE_ID_REQUIRED' },
      ), {})
    }
    const site = this.settings.sites.find((entry) => entry.id === selected)
    if (site === undefined) {
      throw attachErrorContext(new PublisherError(
        `Unknown siteId "${selected}". Available sites: ${this.settings.sites.map((entry) => entry.id).join(', ')}.`,
        { category: 'config', code: 'SITE_NOT_FOUND', siteId: selected },
      ), { siteId: selected })
    }
    if (site.enabled === false) {
      throw attachErrorContext(new PublisherError(`Site "${selected}" is disabled in the multi-site configuration.`, {
        category: 'config',
        code: 'SITE_DISABLED',
        siteId: selected,
      }), { siteId: selected, adapter: site.adapter })
    }
    return site
  }

  private siteDefaultStatus(site: SiteConfig): ArticleStatus {
    return site.defaultStatus ?? this.settings.defaultStatus
  }

  private withSiteContext<T>(site: SiteConfig, operation: () => Promise<T>): Promise<T> {
    return operation().catch((error: unknown) => {
      throw attachErrorContext(error, { siteId: site.id, adapter: site.adapter })
    })
  }

  private async buildAdapter(site: SiteConfig): Promise<SiteAdapter> {
    if (site.adapter === 'wordpress') return this.buildWordPressAdapter(site)
    if (site.adapter === 'rest') return this.buildRestAdapter(site)
    return new StaticGitAdapter({
      siteId: site.id,
      ...(site.label === undefined ? {} : { label: site.label }),
      repositoryPath: site.repositoryPath,
      ...(site.contentDir === undefined ? {} : { contentDir: site.contentDir }),
      ...(site.draftsDir === undefined ? {} : { draftsDir: site.draftsDir }),
      ...(site.fileExtension === undefined ? {} : { fileExtension: site.fileExtension }),
      ...(site.branch === undefined ? {} : { branch: site.branch }),
      defaultStatus: this.siteDefaultStatus(site),
      ...(site.timeoutMs === undefined ? {} : { timeoutMs: site.timeoutMs }),
    })
  }

  private async buildWordPressAdapter(site: WordPressSiteConfig): Promise<WordPressAdapter> {
    const baseUrlRef = site.baseUrlRef ?? (site.legacy === true ? 'WP_BASE_URL' : undefined)
    const baseUrlRaw = site.baseUrl ?? (baseUrlRef === undefined ? undefined : await this.resolver.resolve(baseUrlRef))
    const usernameRef = site.usernameRef ?? (site.legacy === true ? 'WP_USERNAME' : undefined)
    const usernameRaw = site.username
      ?? (usernameRef === undefined ? undefined : await this.resolver.resolve(usernameRef))
    if (baseUrlRaw === undefined || baseUrlRaw.trim() === '' || usernameRaw === undefined || usernameRaw.trim() === '') {
      if (site.legacy === true) throw new PublisherError(LEGACY_CONFIG_MESSAGE, { category: 'config', code: 'SITE_NOT_CONFIGURED' })
      throw new PublisherError(
        `Site "${site.id}" is missing a WordPress base URL or username. Set baseUrl/username, or baseUrlRef/usernameRef.`,
        { category: 'config', code: 'SITE_NOT_CONFIGURED' },
      )
    }
    let baseUrl: string
    try {
      baseUrl = assertHttpBaseUrl(baseUrlRaw, `Site "${site.id}"`)
    } catch (error) {
      throw new PublisherError(error instanceof Error ? error.message : String(error), {
        category: 'config',
        code: 'SITE_BASE_URL_INVALID',
        cause: error,
      })
    }
    const applicationPasswordEnv = site.applicationPasswordEnv ?? this.settings.applicationPasswordEnv
    const password = await requireCredential(
      this.resolver,
      applicationPasswordEnv,
      `Application password credential for site "${site.id}"`,
    )
    const defaultStatus = this.siteDefaultStatus(site)
    const timeoutMs = site.timeoutMs ?? this.settings.timeoutMs
    const publisher = new DshWpPublisher({
      baseUrl,
      username: usernameRaw.trim(),
      applicationPasswordEnv,
      applicationPassword: password,
      defaultStatus,
      timeoutMs,
    })
    return new WordPressAdapter({
      siteId: site.id,
      ...(site.label === undefined ? {} : { label: site.label }),
      publisher,
      baseUrl: normalizeBaseUrl(baseUrl),
      username: usernameRaw.trim(),
      defaultStatus,
    })
  }

  private async buildRestAdapter(site: Extract<SiteConfig, { adapter: 'rest' }>): Promise<RestAdapter> {
    const auth = site.auth
    const type = auth?.type ?? 'none'
    let headers: Record<string, string> = {}
    if (type === 'bearer') {
      if (auth?.tokenEnv === undefined) throw new PublisherError(`Site "${site.id}" bearer auth has no tokenEnv.`, { category: 'config' })
      const token = await requireCredential(this.resolver, auth.tokenEnv, `REST bearer token for site "${site.id}"`)
      headers = restAuthHeadersFromSite(auth, { token })
    } else if (type === 'basic') {
      if (auth?.passwordEnv === undefined) throw new PublisherError(`Site "${site.id}" basic auth has no passwordEnv.`, { category: 'config' })
      const username = auth.username
        ?? (auth.usernameEnv === undefined
          ? undefined
          : await requireCredential(this.resolver, auth.usernameEnv, `REST basic username for site "${site.id}"`))
      if (username === undefined || username.trim() === '') {
        throw new PublisherError(`Site "${site.id}" basic auth has no username or usernameEnv.`, { category: 'config' })
      }
      const password = await requireCredential(this.resolver, auth.passwordEnv, `REST basic password for site "${site.id}"`)
      headers = restAuthHeadersFromSite(auth, { username: username.trim(), password })
    } else if (type === 'header') {
      if (auth?.tokenEnv === undefined) throw new PublisherError(`Site "${site.id}" header auth has no tokenEnv.`, { category: 'config' })
      const token = await requireCredential(this.resolver, auth.tokenEnv, `REST header token for site "${site.id}"`)
      headers = restAuthHeadersFromSite(auth, { token })
    }
    return new RestAdapter({
      siteId: site.id,
      ...(site.label === undefined ? {} : { label: site.label }),
      baseUrl: site.baseUrl,
      defaultStatus: this.siteDefaultStatus(site),
      timeoutMs: site.timeoutMs ?? this.settings.timeoutMs,
      ...(site.paths === undefined ? {} : { paths: site.paths }),
      ...(site.updateMethod === undefined ? {} : { updateMethod: site.updateMethod }),
      ...(site.queryParam === undefined ? {} : { queryParam: site.queryParam }),
      ...(site.limitParam === undefined ? {} : { limitParam: site.limitParam }),
      authHeaders: headers,
    })
  }

  async testConnection(siteId?: string, signal?: AbortSignal): Promise<RuntimeConnectionResult> {
    const site = this.resolveSite(siteId)
    return this.withSiteContext(site, async () => {
      const adapter = await this.buildAdapter(site)
      const info = await adapter.testConnection(signal)
      return {
        ...info,
        availableSites: this.siteDescriptors(),
      }
    })
  }

  async publish(siteId: string | undefined, input: ArticleInput, signal?: AbortSignal): Promise<CreateArticleResult> {
    const site = this.resolveSite(siteId)
    return this.withSiteContext(site, () => this.publishInternal(site, input, signal))
  }

  private async publishInternal(
    site: SiteConfig,
    input: ArticleInput,
    signal?: AbortSignal,
    providedAdapter?: SiteAdapter,
  ): Promise<CreateArticleResult> {
    const normalized = normalizeArticle(input)
    const article: Article = {
      ...normalized,
      status: resolveArticleStatus(normalized.status, this.siteDefaultStatus(site)),
    }
    const key = article.idempotencyKey ?? deriveIdempotencyKey(site.id, 'publish', {
      target: siteTargetIdentity(site),
      title: article.title,
      slug: article.slug ?? '',
      content: article.content,
      excerpt: article.excerpt ?? '',
      status: article.status,
      categories: article.categories ?? [],
      tags: article.tags ?? [],
      featuredMedia: article.featuredMedia ?? null,
      meta: article.meta ?? null,
    })
    if (this.store !== undefined) {
      const record = this.store.get(site.id, key)
      if (record !== undefined) {
        this.assertRecordKind(record, 'publish')
        return this.replayPublish(site, record)
      }
      const flightKey = `${site.id}\u0000${key}`
      const pending = this.inflight.get(flightKey) as Promise<CreateArticleResult> | undefined
      if (pending !== undefined) {
        return this.markBasicDeduplicated(await pending)
      }
      const promise = this.createWithAdapter(site, article, key, signal, providedAdapter)
      this.inflight.set(flightKey, promise)
      try {
        return await promise
      } finally {
        this.inflight.delete(flightKey)
      }
    }
    const adapter = providedAdapter ?? await this.buildAdapter(site)
    return this.createWithAdapter(site, article, null, signal, adapter)
  }

  private async createWithAdapter(
    site: SiteConfig,
    article: Article,
    key: string | null,
    signal: AbortSignal | undefined,
    providedAdapter?: SiteAdapter,
  ): Promise<CreateArticleResult> {
    const adapter = providedAdapter ?? await this.buildAdapter(site)
    // Re-check the ledger after an await: another process may have written it while
    // this call waited for credentials.
    if (key !== null && this.store !== undefined) {
      const record = this.store.get(site.id, key)
      if (record !== undefined) {
        this.assertRecordKind(record, 'publish')
        return this.replayPublish(site, record)
      }
    }
    const published = await adapter.publish(article, {
      ...(key === null ? {} : { idempotencyKey: key }),
      ...(signal === undefined ? {} : { signal }),
    })
    const result: CreateArticleResult = {
      id: published.id,
      status: published.status,
      title: published.title,
      ...(published.link === undefined ? {} : { link: published.link }),
      ...(published.editLink === undefined ? {} : { editLink: published.editLink }),
      siteId: site.id,
      adapter: site.adapter,
    }
    if (key !== null && this.store !== undefined) {
      const storeWarning = this.remember({
        siteId: site.id,
        key,
        kind: 'publish',
        adapter: site.adapter,
        articleId: result.id,
        status: result.status,
        title: result.title,
        ...(result.link === undefined ? {} : { link: result.link }),
        ...(result.editLink === undefined ? {} : { editLink: result.editLink }),
        createdAt: new Date().toISOString(),
      })
      if (storeWarning !== undefined) result.warnings = [storeWarning]
    }
    return result
  }

  private assertRecordKind(record: IdempotencyRecord, expected: 'publish' | 'auto'): void {
    if (record.kind !== expected) {
      throw new PublisherError(
        `Idempotency key "${record.key}" already belongs to a ${record.kind} record; use a distinct key.`,
        { category: 'conflict', code: 'IDEMPOTENCY_KEY_CONFLICT', siteId: record.siteId },
      )
    }
  }

  private replayPublish(site: SiteConfig, record: IdempotencyRecord): CreateArticleResult {
    return {
      id: record.articleId,
      status: record.status,
      title: record.title,
      ...(record.link === undefined ? {} : { link: record.link }),
      ...(record.editLink === undefined ? {} : { editLink: record.editLink }),
      siteId: site.id,
      adapter: site.adapter,
      deduplicated: true,
      warnings: ['Idempotent replay: reused the post created by an identical earlier call; no new post was written.'],
    }
  }

  private markBasicDeduplicated(result: CreateArticleResult): CreateArticleResult {
    return {
      ...result,
      deduplicated: true,
      warnings: [
        ...(result.warnings ?? []),
        'Idempotent replay: an identical call was already in progress; reused its result.',
      ],
    }
  }

  private remember(record: IdempotencyRecord): string | undefined {
    if (this.store === undefined) return undefined
    try {
      this.store.set(record)
      return undefined
    } catch (error) {
      return `Post was saved, but the idempotency ledger could not be updated: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  async search(
    siteId: string | undefined,
    query: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<SearchContentResult> {
    const site = this.resolveSite(siteId)
    return this.withSiteContext(site, async () => {
      const adapter = await this.buildAdapter(site)
      if (adapter.search === undefined) {
        throw new PublisherError(`Adapter "${site.adapter}" does not support content search.`, {
          category: 'unsupported',
          code: 'SEARCH_UNSUPPORTED',
        })
      }
      const result = await adapter.search({ query, limit, ...(signal === undefined ? {} : { signal }) })
      return { siteId: site.id, query, ...result }
    })
  }

  async autoPublish(
    siteId: string | undefined,
    request: AutoPublishRequest,
    signal?: AbortSignal,
  ): Promise<AutoPublishRuntimeResult> {
    const site = this.resolveSite(siteId)
    return this.withSiteContext(site, () => this.autoPublishWithSite(site, request, signal))
  }

  private async autoPublishWithSite(
    site: SiteConfig,
    request: AutoPublishRequest,
    signal?: AbortSignal,
  ): Promise<AutoPublishRuntimeResult> {
    const isUpdate = request.postId !== undefined
    if (!isUpdate) {
      if (request.title === undefined || request.title.trim() === '') {
        throw new PublisherError('A new post needs a non-empty title.', { category: 'validation' })
      }
      if (request.content === undefined || request.content.trim() === '') {
        throw new PublisherError('A new post needs non-empty content.', { category: 'validation' })
      }
    } else if (request.title !== undefined && request.title.trim() === '') {
      throw new PublisherError('title must not be empty when provided.', { category: 'validation' })
    }

    const dryRun = request.dryRun === true
    let autoKey: string | undefined
    if (!isUpdate && !dryRun) {
      const identity = normalizeArticle({
        title: request.title as string,
        content: request.content as string,
        ...(request.contentFormat === undefined ? {} : { contentFormat: request.contentFormat }),
        ...(request.slug === undefined ? {} : { slug: request.slug }),
        ...(request.excerpt === undefined ? {} : { excerpt: request.excerpt }),
        ...(request.status === undefined ? {} : { status: request.status }),
        ...(request.categories === undefined ? {} : { categories: request.categories }),
        ...(request.tags === undefined ? {} : { tags: request.tags }),
        ...(request.featuredMedia === undefined ? {} : { featuredMedia: request.featuredMedia }),
      })
      const automation = {
        autoInternalLinks: request.autoInternalLinks ?? this.settings.auto.autoInternalLinks,
        maxInternalLinks: request.maxInternalLinks ?? this.settings.auto.maxInternalLinks,
        relatedLinks: this.settings.auto.relatedLinks,
        relatedSectionTitle: this.settings.auto.relatedSectionTitle,
        autoImage: request.autoImage ?? this.settings.auto.autoImage,
        insertInlineImage: request.insertInlineImage ?? this.settings.auto.insertInlineImage,
        setFeaturedImage: request.setFeaturedImage ?? this.settings.auto.setFeaturedImage,
        imageFallback: this.settings.auto.imageFallback,
        defaultImageAlt: this.settings.auto.defaultImageAlt,
        externalImages: request.externalImage ?? this.settings.auto.externalImages,
        externalImageMinWidth: this.settings.auto.externalImageMinWidth,
        minAnchorLength: this.settings.auto.minAnchorLength,
        searchMaxPosts: this.settings.auto.searchMaxPosts,
        searchMaxMedia: this.settings.auto.searchMaxMedia,
        updateMediaAlt: this.settings.auto.updateMediaAlt,
        topicGroups: this.settings.auto.topicGroups ?? [],
        breeds: this.settings.auto.breeds ?? [],
        excludePostIds: this.settings.auto.excludePostIds ?? [],
        excludeMediaIds: this.settings.auto.excludeMediaIds ?? [],
      }
      autoKey = deriveIdempotencyKey(site.id, 'auto', {
        target: siteTargetIdentity(site),
        title: identity.title,
        slug: identity.slug ?? '',
        content: identity.content,
        excerpt: identity.excerpt ?? '',
        status: resolveArticleStatus(identity.status, this.siteDefaultStatus(site)),
        categories: identity.categories ?? [],
        tags: identity.tags ?? [],
        featuredMedia: identity.featuredMedia ?? null,
        automation,
      })
    }

    if (autoKey !== undefined && this.store !== undefined) {
      const record = this.store.get(site.id, autoKey)
      if (record !== undefined) {
        this.assertRecordKind(record, 'auto')
        return this.replayAuto(site, record, autoKey)
      }
      const flightKey = `${site.id}\u0000${autoKey}`
      const pending = this.inflight.get(flightKey) as Promise<AutoPublishRuntimeResult> | undefined
      if (pending !== undefined) return this.markAutoDeduplicated(await pending)
      const promise = this.runAutoCreate(site, request, autoKey, signal)
      this.inflight.set(flightKey, promise)
      try {
        return await promise
      } finally {
        this.inflight.delete(flightKey)
      }
    }

    if (isUpdate) return this.runAutoUpdate(site, request, signal)
    return this.runAutoCreate(site, request, autoKey ?? null, signal)
  }

  private async runAutoCreate(
    site: SiteConfig,
    request: AutoPublishRequest,
    autoKey: string | null,
    signal?: AbortSignal,
  ): Promise<AutoPublishRuntimeResult> {
    // Re-check after credential resolution to narrow the cross-process race window.
    if (autoKey !== null && this.store !== undefined) {
      const record = this.store.get(site.id, autoKey)
      if (record !== undefined) {
        this.assertRecordKind(record, 'auto')
        return this.replayAuto(site, record, autoKey)
      }
    }
    const adapter = await this.buildAdapter(site)
    if (adapter.kind === 'wordpress') {
      if (adapter instanceof WordPressAdapter) {
        return this.runWordPressAuto(site, adapter, request, autoKey, signal)
      }
    }
    return this.runGenericAutoCreate(site, adapter, request, autoKey, signal)
  }

  private async runWordPressAuto(
    site: SiteConfig,
    adapter: WordPressAdapter,
    request: AutoPublishRequest,
    autoKey: string | null,
    signal?: AbortSignal,
  ): Promise<AutoPublishRuntimeResult> {
    const args = this.toWordPressAutoArgs(request)
    const config: AutoPublishConfig = {
      ...this.settings.auto,
      baseUrl: adapter.baseUrl,
      defaultStatus: this.siteDefaultStatus(site),
    }
    const result = await autoPublishPost(adapter.publisher, config, args, signal)
    const output: AutoPublishRuntimeResult = {
      ...result,
      siteId: site.id,
      adapter: 'wordpress',
    }
    if (autoKey !== null && this.store !== undefined && result.applied && result.operation === 'create' && result.id !== undefined) {
      const warning = this.remember({
        siteId: site.id,
        key: autoKey,
        kind: 'auto',
        adapter: 'wordpress',
        articleId: result.id,
        status: result.status,
        title: result.title,
        ...(result.link === undefined ? {} : { link: result.link }),
        ...(result.editLink === undefined ? {} : { editLink: result.editLink }),
        createdAt: new Date().toISOString(),
        result: output,
      })
      if (warning !== undefined) output.warnings = [...output.warnings, warning]
    }
    return output
  }

  private toWordPressAutoArgs(request: AutoPublishRequest): AutoPublishArgs {
    const categories = request.categories === undefined ? undefined : toWordPressTaxonomyIds(request.categories, 'categories')
    const tags = request.tags === undefined ? undefined : toWordPressTaxonomyIds(request.tags, 'tags')
    let featuredMedia: number | undefined
    if (request.featuredMedia !== undefined) {
      if (typeof request.featuredMedia === 'number' || typeof request.featuredMedia === 'string') {
        featuredMedia = toWordPressId(request.featuredMedia, 'featured_media', true)
      } else if (request.featuredMedia.id !== undefined) {
        featuredMedia = toWordPressId(request.featuredMedia.id, 'featured_media', true)
      } else {
        throw new PublisherError('featured_media for WordPress must be a numeric media ID.', { category: 'validation' })
      }
    }
    return {
      ...(request.title === undefined ? {} : { title: request.title }),
      ...(request.content === undefined ? {} : { content: request.content }),
      ...(request.contentFormat === undefined ? {} : { contentFormat: request.contentFormat }),
      ...(request.postId === undefined ? {} : { postId: toWordPressId(request.postId, 'post_id') }),
      ...(request.status === undefined ? {} : { status: request.status }),
      ...(request.slug === undefined ? {} : { slug: request.slug }),
      ...(request.excerpt === undefined ? {} : { excerpt: request.excerpt }),
      ...(categories === undefined ? {} : { categories }),
      ...(tags === undefined ? {} : { tags }),
      ...(featuredMedia === undefined ? {} : { featuredMedia }),
      ...(request.autoInternalLinks === undefined ? {} : { autoInternalLinks: request.autoInternalLinks }),
      ...(request.maxInternalLinks === undefined ? {} : { maxInternalLinks: request.maxInternalLinks }),
      ...(request.autoImage === undefined ? {} : { autoImage: request.autoImage }),
      ...(request.externalImage === undefined ? {} : { externalImage: request.externalImage }),
      ...(request.insertInlineImage === undefined ? {} : { insertInlineImage: request.insertInlineImage }),
      ...(request.setFeaturedImage === undefined ? {} : { setFeaturedImage: request.setFeaturedImage }),
      ...(request.dryRun === undefined ? {} : { dryRun: request.dryRun }),
    }
  }

  private async runGenericAutoCreate(
    site: SiteConfig,
    adapter: SiteAdapter,
    request: AutoPublishRequest,
    autoKey: string | null,
    signal?: AbortSignal,
  ): Promise<AutoPublishRuntimeResult> {
    const warning = `Automatic internal links and image selection are only implemented for WordPress adapters; the "${adapter.kind}" adapter ${request.dryRun === true ? 'would publish' : 'publishes'} the article without them.`
    const articleInput: ArticleInput = {
      title: request.title as string,
      content: request.content as string,
      ...(request.contentFormat === undefined ? {} : { contentFormat: request.contentFormat }),
      ...(request.slug === undefined ? {} : { slug: request.slug }),
      ...(request.excerpt === undefined ? {} : { excerpt: request.excerpt }),
      ...(request.status === undefined ? {} : { status: request.status }),
      ...(request.categories === undefined ? {} : { categories: request.categories }),
      ...(request.tags === undefined ? {} : { tags: request.tags }),
      ...(request.featuredMedia === undefined ? {} : { featuredMedia: request.featuredMedia }),
    }
    if (request.dryRun === true) {
      const article = normalizeArticle(articleInput)
      return genericAutoResult({
        applied: false,
        dryRun: true,
        operation: 'create',
        status: resolveArticleStatus(article.status, this.siteDefaultStatus(site)),
        title: article.title,
        warnings: [warning],
        siteId: site.id,
        adapter: site.adapter,
      })
    }
    const created = await this.publishInternal(site, articleInput, signal, adapter)
    const result = genericAutoResult({
      applied: true,
      dryRun: false,
      operation: 'create',
      id: created.id,
      status: created.status,
      title: created.title,
      ...(created.link === undefined ? {} : { link: created.link }),
      ...(created.editLink === undefined ? {} : { editLink: created.editLink }),
      warnings: [warning, ...(created.warnings ?? [])],
      siteId: site.id,
      adapter: site.adapter,
      ...(created.deduplicated === true ? { deduplicated: true } : {}),
    })
    if (autoKey !== null && this.store !== undefined) {
      const storeWarning = this.remember({
        siteId: site.id,
        key: autoKey,
        kind: 'auto',
        adapter: site.adapter,
        articleId: result.id as ArticleId,
        status: result.status,
        title: result.title,
        ...(result.link === undefined ? {} : { link: result.link }),
        ...(result.editLink === undefined ? {} : { editLink: result.editLink }),
        createdAt: new Date().toISOString(),
        result,
      })
      if (storeWarning !== undefined) result.warnings = [...result.warnings, storeWarning]
    }
    return result
  }

  private async runAutoUpdate(
    site: SiteConfig,
    request: AutoPublishRequest,
    signal?: AbortSignal,
  ): Promise<AutoPublishRuntimeResult> {
    const adapter = await this.buildAdapter(site)
    if (adapter.kind === 'wordpress' && adapter instanceof WordPressAdapter) {
      const args = this.toWordPressAutoArgs(request)
      const config: AutoPublishConfig = {
        ...this.settings.auto,
        baseUrl: adapter.baseUrl,
        defaultStatus: this.siteDefaultStatus(site),
      }
      const result = await autoPublishPost(adapter.publisher, config, args, signal)
      return { ...result, siteId: site.id, adapter: 'wordpress' }
    }
    return this.runGenericAutoUpdate(site, adapter, request, signal)
  }

  private async runGenericAutoUpdate(
    site: SiteConfig,
    adapter: SiteAdapter,
    request: AutoPublishRequest,
    signal?: AbortSignal,
  ): Promise<AutoPublishRuntimeResult> {
    const id = request.postId as ArticleId
    const existing = await adapter.get(id, signal)
    const existingStatus = isArticleStatus(existing.status) ? existing.status : undefined
    const title = request.title ?? existing.title
    const content = request.content ?? existing.content
    if (content === undefined) {
      throw new PublisherError(
        'Could not read the existing article body from this adapter; pass content explicitly when updating.',
        { category: 'validation', code: 'UPDATE_CONTENT_UNAVAILABLE' },
      )
    }
    const contentFormat = request.content === undefined ? 'html' : (request.contentFormat ?? 'markdown')
    const status = request.status ?? existingStatus
    const article = normalizeArticle({
      title,
      content,
      contentFormat,
      ...(request.slug === undefined ? (existing.slug === undefined ? {} : { slug: existing.slug }) : { slug: request.slug }),
      ...(request.excerpt === undefined ? (existing.excerpt === undefined ? {} : { excerpt: existing.excerpt }) : { excerpt: request.excerpt }),
      ...(status === undefined ? {} : { status }),
      ...(request.categories === undefined
        ? (existing.categories === undefined ? {} : { categories: existing.categories })
        : { categories: request.categories }),
      ...(request.tags === undefined
        ? (existing.tags === undefined ? {} : { tags: existing.tags })
        : { tags: request.tags }),
      ...(request.featuredMedia === undefined
        ? (existing.featuredMedia === undefined ? {} : { featuredMedia: existing.featuredMedia })
        : { featuredMedia: request.featuredMedia }),
    })
    const warning = 'Automatic internal links and image selection are only implemented for WordPress adapters; the update was applied without them.'
    if (request.dryRun === true) {
      return genericAutoResult({
        applied: false,
        dryRun: true,
        operation: 'update',
        id: existing.id,
        status: article.status ?? existing.status,
        title: article.title,
        ...(existing.link === undefined ? {} : { link: existing.link }),
        ...(existing.editLink === undefined ? {} : { editLink: existing.editLink }),
        warnings: [warning],
        siteId: site.id,
        adapter: site.adapter,
      })
    }
    const updated = await adapter.update(id, article, { ...(signal === undefined ? {} : { signal }) })
    return genericAutoResult({
      applied: true,
      dryRun: false,
      operation: 'update',
      id: updated.id,
      status: updated.status,
      title: updated.title,
      ...(updated.link === undefined ? {} : { link: updated.link }),
      ...(updated.editLink === undefined ? {} : { editLink: updated.editLink }),
      warnings: [warning],
      siteId: site.id,
      adapter: site.adapter,
    })
  }

  private replayAuto(site: SiteConfig, record: IdempotencyRecord, _key: string): AutoPublishRuntimeResult {
    const stored = (record.result !== null && typeof record.result === 'object')
      ? record.result as Partial<AutoPublishRuntimeResult>
      : undefined
    if (stored !== undefined && stored.operation !== undefined && stored.search !== undefined) {
      return {
        ...stored,
        applied: stored.applied ?? true,
        dryRun: false,
        operation: stored.operation,
        status: stored.status ?? record.status,
        title: stored.title ?? record.title,
        internalLinks: stored.internalLinks ?? [],
        search: stored.search,
        warnings: [
          ...(stored.warnings ?? []),
          'Idempotent replay: reused the post created by an identical earlier call; no new post was written.',
        ],
        siteId: site.id,
        adapter: site.adapter,
        deduplicated: true,
      }
    }
    return {
      applied: true,
      dryRun: false,
      operation: 'create',
      id: record.articleId,
      status: record.status,
      title: record.title,
      ...(record.link === undefined ? {} : { link: record.link }),
      ...(record.editLink === undefined ? {} : { editLink: record.editLink }),
      internalLinks: [],
      search: emptySearch(),
      warnings: [
        'Idempotent replay: reused the post created by an identical earlier call; no new post was written.',
      ],
      siteId: site.id,
      adapter: site.adapter,
      deduplicated: true,
    }
  }

  private markAutoDeduplicated(result: AutoPublishRuntimeResult): AutoPublishRuntimeResult {
    return {
      ...result,
      deduplicated: true,
      warnings: [
        ...result.warnings,
        'Idempotent replay: an identical call was already in progress; reused its result.',
      ],
    }
  }
}
