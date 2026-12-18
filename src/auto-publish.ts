/**
 * High-level WordPress auto publishing: scan the site, rank related posts,
 * inject internal links and choose a matching ornamental-chicken image.
 */

import { renderMarkdownToHtml } from '../lib/markdown.js'
import {
  applyInternalLinks,
  buildArticleProfile,
  collectLinkHrefs,
  containsImage,
  insertInlineImage,
  plainText,
  rankRelatedPosts,
  selectImage,
  titleKey,
  toAutomationPosts,
  type ApplyLinksResult,
  type ArticleProfile,
  type AutomationPost,
  type AutomationSettings,
  type BreedDefinition,
  type ImageChoice,
  type InternalLink,
  type RankedPost,
  type TopicGroupDefinition,
} from './automation.js'
import {
  DshWpError,
  DshWpPublisher,
  type WpMedia,
  type WpPost,
  type WpPostStatus,
} from './index.js'

/** Post statuses exposed by the auto publisher. */
export type AutoPublishStatus = 'draft' | 'publish' | 'pending' | 'private'

/** Resolved plugin settings used by the auto publisher. */
export interface AutoPublishConfig {
  baseUrl: string
  defaultStatus: AutoPublishStatus
  autoInternalLinks: boolean
  maxInternalLinks: number
  relatedLinks: boolean
  relatedSectionTitle: string
  autoImage: boolean
  insertInlineImage: boolean
  setFeaturedImage: boolean
  imageFallback: boolean
  defaultImageAlt: string
  minAnchorLength: number
  searchMaxPosts: number
  searchMaxMedia: number
  updateMediaAlt: boolean
  topicGroups?: readonly TopicGroupDefinition[]
  breeds?: readonly BreedDefinition[]
  excludePostIds?: readonly number[]
  excludeMediaIds?: readonly number[]
}

/** Arguments accepted by the `wordpress_auto_publish_post` tool. */
export interface AutoPublishArgs {
  title?: string
  content?: string
  contentFormat?: 'markdown' | 'html'
  postId?: number
  status?: AutoPublishStatus
  slug?: string
  excerpt?: string
  categories?: number[]
  tags?: number[]
  featuredMedia?: number
  autoInternalLinks?: boolean
  maxInternalLinks?: number
  autoImage?: boolean
  insertInlineImage?: boolean
  setFeaturedImage?: boolean
  dryRun?: boolean
}

/** Image details returned by the auto publisher. */
export interface AutoImageResult extends ImageChoice {
  inlineInserted: boolean
  featuredSet: boolean
  altUpdated: boolean
}

/** Search diagnostics returned alongside the publish result. */
export interface AutoSearchResult {
  postsScanned: number
  mediaScanned: number
  relatedPosts: number
  topics: string[]
  breeds: string[]
}

/** Canonical output of the auto publisher. */
export interface AutoPublishResult {
  applied: boolean
  dryRun: boolean
  operation: 'create' | 'update'
  id?: number
  status: string
  title: string
  link?: string
  editLink?: string
  internalLinks: InternalLink[]
  image?: AutoImageResult
  search: AutoSearchResult
  warnings: string[]
}

function clampInteger(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return minimum
  return Math.min(maximum, Math.max(minimum, Math.trunc(value)))
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true
    || (error instanceof Error && (error.name === 'AbortError' || error.name === 'DshWpTimeoutError'))
}

function imageTitle(media: WpMedia): string {
  return plainText(media.title?.raw ?? media.title?.rendered ?? '')
}

async function listPublishedPosts(
  publisher: DshWpPublisher,
  maximum: number,
  signal: AbortSignal,
): Promise<AutomationPost[]> {
  const posts: WpPost[] = []
  let page = 1
  while (posts.length < maximum) {
    const result = await publisher.listPosts({
      perPage: 100,
      page,
      status: 'publish',
      orderby: 'date',
      order: 'desc',
      fields: ['id', 'title', 'link', 'categories', 'featured_media', 'date', 'status'],
      signal,
    })
    posts.push(...result.posts)
    if (result.posts.length === 0 || page >= result.totalPages) break
    page += 1
  }
  return toAutomationPosts(posts.slice(0, maximum))
}

async function listSiteMedia(
  publisher: DshWpPublisher,
  maximum: number,
  signal: AbortSignal,
): Promise<WpMedia[]> {
  const media: WpMedia[] = []
  let page = 1
  while (media.length < maximum) {
    const result = await publisher.listMedia({
      perPage: 100,
      page,
      mediaType: 'image',
      orderby: 'date',
      order: 'desc',
      fields: ['id', 'title', 'alt_text', 'caption', 'description', 'media_type', 'mime_type', 'source_url', 'post', 'media_details'],
      signal,
    })
    media.push(...result.media)
    if (result.media.length === 0 || page >= result.totalPages) break
    page += 1
  }
  return media.slice(0, maximum)
}

function articleSettings(config: AutoPublishConfig): AutomationSettings {
  return {
    topicGroups: config.topicGroups ?? [],
    breeds: config.breeds ?? [],
    relatedLinks: config.relatedLinks,
    relatedSectionTitle: config.relatedSectionTitle,
    imageFallback: config.imageFallback,
    defaultImageAlt: config.defaultImageAlt,
    minAnchorLength: Math.max(2, Math.min(30, config.minAnchorLength)),
  }
}

function imageFromMedia(
  media: WpMedia,
  match: ImageChoice['match'],
  fallbackAlt: string,
  matchedBreed?: string,
): ImageChoice {
  const sizes = media.media_details?.sizes ?? {}
  const url = sizes.large?.source_url ?? sizes.full?.source_url ?? media.source_url
  return {
    mediaId: media.id,
    url,
    alt: media.alt_text.trim() !== '' ? plainText(media.alt_text) : matchedBreed === undefined ? fallbackAlt : `${matchedBreed}观赏鸡图片`,
    ...(media.media_details?.width ? { width: media.media_details.width } : {}),
    ...(media.media_details?.height ? { height: media.media_details.height } : {}),
    match,
    score: 0,
    ...(matchedBreed === undefined ? {} : { matchedBreed }),
  }
}

/**
 * Create or update a post, automatically adding internal links and an image.
 * Media uploads are not implemented: images come from the site's media library.
 */
export async function autoPublishPost(
  publisher: DshWpPublisher,
  config: AutoPublishConfig,
  args: AutoPublishArgs,
  signal?: AbortSignal,
): Promise<AutoPublishResult> {
  const effectiveSignal = signal ?? new AbortController().signal
  const isUpdate = args.postId !== undefined
  const warnings: string[] = []
  let existing: WpPost | undefined

  if (isUpdate) {
    if (!Number.isSafeInteger(args.postId) || (args.postId ?? 0) <= 0) {
      throw new DshWpError('postId must be a positive integer.')
    }
    existing = await publisher.getPost(args.postId as number, 'edit', effectiveSignal)
  }

  const title = typeof args.title === 'string' && args.title.trim() !== ''
    ? args.title.trim()
    : existing === undefined
      ? ''
      : plainText(existing.title.raw ?? existing.title.rendered).trim()
  if (title === '') throw new DshWpError('A new WordPress post needs a title, or an existing post needs its title preserved.')

  let content: string
  let contentChanged = false
  if (typeof args.content === 'string') {
    content = args.contentFormat === 'html' ? args.content : renderMarkdownToHtml(args.content)
    contentChanged = true
  } else if (existing !== undefined) {
    content = existing.content.raw ?? existing.content.rendered ?? ''
  } else {
    throw new DshWpError('A new WordPress post needs content.')
  }
  if (!isUpdate && content.trim() === '') throw new DshWpError('A new WordPress post needs content.')

  const categories = args.categories ?? existing?.categories ?? []
  const autoLinksEnabled = args.autoInternalLinks ?? config.autoInternalLinks
  const requestedMaxLinks = clampInteger(args.maxInternalLinks ?? config.maxInternalLinks, 0, 10)
  const maxLinks = autoLinksEnabled ? requestedMaxLinks : 0
  const autoImageEnabled = args.autoImage ?? config.autoImage
  const inlineImagesEnabled = args.insertInlineImage ?? config.insertInlineImage
  const setFeaturedImage = args.setFeaturedImage ?? config.setFeaturedImage
  const dryRun = args.dryRun === true
  const manualFeaturedProvided = args.featuredMedia !== undefined
  const existingFeatured = existing?.featured_media ?? 0
  const manualImageNeeded = manualFeaturedProvided && (args.featuredMedia ?? 0) > 0
  const automaticImageSearch = autoImageEnabled
    && !manualFeaturedProvided
    && existingFeatured <= 0
    && (setFeaturedImage || inlineImagesEnabled)
  const needsSiteSearch = maxLinks > 0 || automaticImageSearch

  const settings = articleSettings(config)
  const profile = buildArticleProfile({ title, html: content, categories }, settings)
  let rankedPosts: RankedPost[] = []
  let automationPosts: AutomationPost[] = []
  let media: WpMedia[] = []
  let siteIconId: number | undefined
  let postsScanned = 0
  let mediaScanned = 0
  let postsIndexed = true
  let applyResult: ApplyLinksResult = { html: content, links: [], warnings: [] }

  if (needsSiteSearch) {
    try {
      automationPosts = await listPublishedPosts(
        publisher,
        Math.max(1, config.searchMaxPosts),
        effectiveSignal,
      )
      postsScanned = automationPosts.length
    } catch (error) {
      if (isAbort(error, signal)) throw error
      postsIndexed = false
      warnings.push(`Site post search failed; automatic internal links and image sourcing were limited: ${errorMessage(error)}`)
    }

    if (maxLinks > 0 || automaticImageSearch) {
      const existingUrls = collectLinkHrefs(content)
      rankedPosts = rankRelatedPosts(profile, automationPosts, {
        settings,
        existingUrls,
        baseUrl: config.baseUrl,
        excludePostIds: [
          ...(existing === undefined ? [] : [existing.id]),
          ...(config.excludePostIds ?? []),
        ],
      })
    }
    if (maxLinks > 0 && postsIndexed) {
      applyResult = applyInternalLinks({
        html: content,
        profile,
        ranked: rankedPosts,
        settings,
        maxLinks,
        baseUrl: config.baseUrl,
      })
      content = applyResult.html
      contentChanged = true
      warnings.push(...applyResult.warnings)
    }

    if (automaticImageSearch) {
      try {
        media = await listSiteMedia(publisher, Math.max(1, config.searchMaxMedia), effectiveSignal)
        mediaScanned = media.length
      } catch (error) {
        if (isAbort(error, signal)) throw error
        warnings.push(`Media library search failed; no image was selected automatically: ${errorMessage(error)}`)
      }
      if (media.length === 0) warnings.push('The media library returned no images; no image was selected automatically.')
      try {
        const site = await publisher.getSiteInfo(effectiveSignal)
        siteIconId = site.siteIcon
      } catch (error) {
        if (isAbort(error, signal)) throw error
        // Site metadata is optional. The media-first selection still works.
      }
    }
  }

  let choice: ImageChoice | undefined
  let mediaAltWasEmpty = false
  if (manualImageNeeded) {
    const mediaItem = await publisher.getMedia(args.featuredMedia as number, effectiveSignal)
    choice = imageFromMedia(mediaItem, 'manual', profile.primaryBreed === undefined ? config.defaultImageAlt : `${profile.primaryBreed}观赏鸡图片`, profile.primaryBreed)
    mediaAltWasEmpty = mediaItem.alt_text.trim() === ''
  } else if (!manualFeaturedProvided && existingFeatured > 0 && (inlineImagesEnabled || config.updateMediaAlt)) {
    try {
      const mediaItem = await publisher.getMedia(existingFeatured, effectiveSignal)
      choice = imageFromMedia(mediaItem, 'manual', profile.primaryBreed === undefined ? config.defaultImageAlt : `${profile.primaryBreed}观赏鸡图片`, profile.primaryBreed)
      mediaAltWasEmpty = mediaItem.alt_text.trim() === ''
    } catch (error) {
      if (isAbort(error, signal)) throw error
      warnings.push(`Could not read the existing featured image: ${errorMessage(error)}`)
    }
  } else if (automaticImageSearch && media.length > 0) {
    choice = selectImage({
      profile,
      posts: automationPosts,
      ranked: rankedPosts,
      media,
      ...(siteIconId === undefined ? {} : { siteIconId }),
      settings,
      excludeMediaIds: config.excludeMediaIds,
    })
    if (choice === undefined) {
      warnings.push('No matching image was found in the media library.')
    } else if (choice.match === 'generic' && profile.primaryBreed !== undefined) {
      warnings.push(`No ${profile.primaryBreed}-specific image was found; a generic ornamental-chicken image was selected.`)
    }
    if (choice !== undefined && config.updateMediaAlt) {
      try {
        const item = await publisher.getMedia(choice.mediaId, effectiveSignal)
        mediaAltWasEmpty = item.alt_text.trim() === ''
      } catch (error) {
        if (isAbort(error, signal)) throw error
      }
    }
  }

  let inlineInserted = false
  if (choice !== undefined && inlineImagesEnabled) {
    if (containsImage(content)) {
      warnings.push('The article already contains an image; no additional inline image was inserted.')
    } else {
      content = insertInlineImage(content, choice)
      contentChanged = true
      inlineInserted = true
    }
  }

  let featuredMedia: number | undefined
  const featuredFromAuto = !manualFeaturedProvided && existingFeatured <= 0 && choice !== undefined && setFeaturedImage
  if (manualFeaturedProvided) {
    featuredMedia = args.featuredMedia
  } else if (featuredFromAuto) {
    featuredMedia = choice?.mediaId
  }

  const plannedStatus = args.status ?? (existing?.status as AutoPublishStatus | undefined) ?? config.defaultStatus

  let finalPost: WpPost | undefined
  let altUpdated = false
  if (!dryRun) {
    if (isUpdate) {
      const changes: Parameters<DshWpPublisher['updatePost']>[1] = {
        ...(contentChanged || args.content !== undefined ? { content } : {}),
        ...(args.title === undefined ? {} : { title }),
        ...(args.status === undefined ? {} : { status: args.status as WpPostStatus }),
        ...(args.slug === undefined ? {} : { slug: args.slug }),
        ...(args.excerpt === undefined ? {} : { excerpt: args.excerpt }),
        ...(args.categories === undefined ? {} : { categories: args.categories }),
        ...(args.tags === undefined ? {} : { tags: args.tags }),
        ...(featuredMedia === undefined ? {} : { featuredMedia }),
        signal: effectiveSignal,
      }
      finalPost = await publisher.updatePost(args.postId as number, changes)
    } else {
      finalPost = await publisher.createPost({
        title,
        content,
        ...(args.status === undefined ? { status: plannedStatus } : { status: args.status as WpPostStatus }),
        ...(args.slug === undefined ? {} : { slug: args.slug }),
        ...(args.excerpt === undefined ? {} : { excerpt: args.excerpt }),
        ...(args.categories === undefined ? {} : { categories: args.categories }),
        ...(args.tags === undefined ? {} : { tags: args.tags }),
        ...(featuredMedia === undefined || featuredMedia === 0 ? {} : { featuredMedia }),
        context: 'edit',
        signal: effectiveSignal,
      })
    }

    if (choice !== undefined && mediaAltWasEmpty && config.updateMediaAlt) {
      try {
        await publisher.updateMedia(choice.mediaId, { altText: choice.alt }, effectiveSignal)
        altUpdated = true
      } catch (error) {
        if (isAbort(error, signal)) throw error
        warnings.push(`The post was saved, but its image alt text could not be updated: ${errorMessage(error)}`)
      }
    }
  }

  const resultPost = finalPost
  const outputStatus = resultPost?.status ?? plannedStatus
  const outputTitle = plainText(resultPost?.title?.raw ?? resultPost?.title?.rendered ?? title)
  const link = resultPost?.link ?? (isUpdate ? existing?.link : undefined)
  const postId = resultPost?.id ?? (isUpdate ? existing?.id : undefined)
  const editLink = postId === undefined ? undefined : `${config.baseUrl}/wp-admin/post.php?post=${postId}&action=edit`
  const topics = Array.from(new Set(
    Object.keys(profile.groups)
      .filter((key) => !key.startsWith('breed:') && key !== 'general')
      .map((key) => settings.topicGroups.find((group) => group.id === key)?.label ?? key),
  ))

  return {
    applied: !dryRun,
    dryRun,
    operation: isUpdate ? 'update' : 'create',
    ...(postId === undefined ? {} : { id: postId }),
    status: outputStatus,
    title: outputTitle,
    ...(link === undefined ? {} : { link }),
    ...(editLink === undefined ? {} : { editLink }),
    internalLinks: applyResult.links,
    ...(choice === undefined ? {} : {
      image: {
        ...choice,
        inlineInserted,
        featuredSet: featuredMedia !== undefined && featuredMedia === choice.mediaId,
        altUpdated,
      },
    }),
    search: {
      postsScanned,
      mediaScanned,
      relatedPosts: rankedPosts.length,
      topics,
      breeds: profile.breeds,
    },
    warnings,
  }
}

/** Exposed for tests and library consumers that want to inspect ranking without publishing. */
export interface RankInput {
  title: string
  html: string
  categories?: number[]
  posts: readonly AutomationPost[]
  settings: AutomationSettings
  existingUrls?: Iterable<string>
  baseUrl?: string
  excludePostIds?: Iterable<number>
}

/** Build a profile and rank posts without touching WordPress. */
export function rankForArticle(input: RankInput): {
  profile: ArticleProfile
  ranked: RankedPost[]
} {
  const profile = buildArticleProfile(
    { title: input.title, html: input.html, categories: input.categories },
    input.settings,
  )
  return {
    profile,
    ranked: rankRelatedPosts(profile, input.posts, {
      settings: input.settings,
      ...(input.existingUrls === undefined ? {} : { existingUrls: input.existingUrls }),
      ...(input.baseUrl === undefined ? {} : { baseUrl: input.baseUrl }),
      ...(input.excludePostIds === undefined ? {} : { excludePostIds: input.excludePostIds }),
    }),
  }
}

/** Images can be selected without attaching them to a post. */
export function chooseImageForArticle(input: {
  profile: ArticleProfile
  posts: readonly AutomationPost[]
  ranked: readonly RankedPost[]
  media: readonly WpMedia[]
  settings: AutomationSettings
  siteIconId?: number
  excludeMediaIds?: Iterable<number>
}): ImageChoice | undefined {
  return selectImage(input)
}

/** Keep a couple of pure helpers reachable for callers importing this module. */
export const automationInternals = {
  collectLinkHrefs,
  imageTitle,
  titleKey,
}
