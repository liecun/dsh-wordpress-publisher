/**
 * High-level WordPress auto publishing: scan the site, rank related posts,
 * inject internal links and choose a matching ornamental-chicken image.
 */

import { renderMarkdownToHtml } from '../lib/markdown.js'
import {
  appendAutoImageCredit,
  applyInternalLinks,
  buildArticleProfile,
  collectLinkHrefs,
  containsImage,
  escapeHtmlAttribute,
  escapeHtmlText,
  insertInlineImage,
  plainText,
  rankRelatedPosts,
  selectImage,
  stripAutoImageCredit,
  titleKey,
  toAutomationPosts,
  type ApplyLinksResult,
  type ArticleProfile,
  type AutomationPost,
  type AutomationSettings,
  type BreedDefinition,
  type ExternalImageAttribution,
  type ImageChoice,
  type InternalLink,
  type RankedPost,
  type TopicGroupDefinition,
} from './automation.js'
import {
  downloadExternalImage,
  findExternalImage,
  type ExternalImageCandidate,
} from './external-images.js'
import {
  DshWpError,
  DshWpPublisher,
  type WpMedia,
  type WpPost,
  type WpPostStatus,
} from './adapters/wordpress.js'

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
  externalImages: boolean
  externalImageMinWidth: number
  externalImageUserAgent: string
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
  externalImage?: boolean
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

function externalAttribution(candidate: ExternalImageCandidate): ExternalImageAttribution {
  return {
    provider: candidate.provider,
    sourcePageUrl: candidate.sourcePageUrl,
    ...(candidate.author === undefined ? {} : { author: candidate.author }),
    licenseName: candidate.licenseName,
    ...(candidate.licenseUrl === undefined ? {} : { licenseUrl: candidate.licenseUrl }),
    attributionRequired: candidate.attributionRequired,
  }
}

function externalAlt(candidate: ExternalImageCandidate, fallbackAlt: string): string {
  return candidate.matchedBreed === undefined ? fallbackAlt : `${candidate.matchedBreed}观赏鸡图片`
}

function externalImageChoice(
  candidate: ExternalImageCandidate,
  fallbackAlt: string,
): ImageChoice {
  return {
    mediaId: 0,
    url: candidate.downloadUrl,
    alt: externalAlt(candidate, fallbackAlt),
    width: candidate.width,
    height: candidate.height,
    ...(candidate.matchedBreed === undefined ? {} : { matchedBreed: candidate.matchedBreed }),
    match: candidate.match,
    score: candidate.score,
    external: externalAttribution(candidate),
  }
}

function uploadedExternalChoice(
  media: WpMedia,
  candidate: ExternalImageCandidate,
  fallbackAlt: string,
): ImageChoice {
  const choice = imageFromMedia(media, candidate.match, fallbackAlt, candidate.matchedBreed)
  return {
    ...choice,
    alt: externalAlt(candidate, fallbackAlt),
    score: candidate.score,
    external: externalAttribution(candidate),
  }
}

function externalCreditInline(attribution: ExternalImageAttribution): string {
  const source = escapeHtmlAttribute(attribution.sourcePageUrl)
  const provider = `<a href="${source}" rel="nofollow noopener" target="_blank">${escapeHtmlText(attribution.provider)}</a>`
  const author = attribution.author === undefined
    ? ''
    : `<a href="${source}" rel="nofollow noopener" target="_blank">${escapeHtmlText(attribution.author)}</a>，`
  const license = attribution.licenseUrl === undefined
    ? escapeHtmlText(attribution.licenseName)
    : `<a href="${escapeHtmlAttribute(attribution.licenseUrl)}" rel="nofollow noopener" target="_blank">${escapeHtmlText(attribution.licenseName)}</a>`
  return `图片来源：${author}${provider}，${license}。`
}

function externalCreditBlock(attribution: ExternalImageAttribution): string {
  return `<p class="dsh-wp-image-credit"><small>${externalCreditInline(attribution)}</small></p>`
}

function externalCreditPlain(attribution: ExternalImageAttribution, candidate: ExternalImageCandidate): string {
  return [
    `来源：${attribution.sourcePageUrl}`,
    `作者：${attribution.author ?? '未提供'}`,
    `许可：${attribution.licenseName}${attribution.licenseUrl === undefined ? '' : ` (${attribution.licenseUrl})`}`,
    `原始标题：${candidate.title}`,
    '由 @liehong/dsh-wordpress-publisher 自动下载并入库。',
  ].join('\n')
}

/**
 * Create or update a post, automatically adding internal links and an image.
 * Site media is preferred; licensed Wikimedia Commons images can be fetched
 * and uploaded as a fallback when external images are enabled.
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
      throw new DshWpError('postId must be a positive integer.', { category: 'validation' })
    }
    existing = await publisher.getPost(args.postId as number, 'edit', effectiveSignal)
  }

  const title = typeof args.title === 'string' && args.title.trim() !== ''
    ? args.title.trim()
    : existing === undefined
      ? ''
      : plainText(existing.title.raw ?? existing.title.rendered).trim()
  if (title === '') throw new DshWpError('A new WordPress post needs a title, or an existing post needs its title preserved.', { category: 'validation' })

  let content: string
  let contentChanged = false
  if (typeof args.content === 'string') {
    content = args.contentFormat === 'html' ? args.content : renderMarkdownToHtml(args.content)
    contentChanged = true
  } else if (existing !== undefined) {
    content = existing.content.raw ?? existing.content.rendered ?? ''
  } else {
    throw new DshWpError('A new WordPress post needs content.', { category: 'validation' })
  }
  if (!isUpdate && content.trim() === '') throw new DshWpError('A new WordPress post needs content.', { category: 'validation' })

  const categories = args.categories ?? existing?.categories ?? []
  const autoLinksEnabled = args.autoInternalLinks ?? config.autoInternalLinks
  const requestedMaxLinks = clampInteger(args.maxInternalLinks ?? config.maxInternalLinks, 0, 10)
  const maxLinks = autoLinksEnabled ? requestedMaxLinks : 0
  const autoImageEnabled = args.autoImage ?? config.autoImage
  const externalImagesEnabled = args.externalImage ?? config.externalImages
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

  if (automaticImageSearch) {
    const withoutCredit = stripAutoImageCredit(content)
    if (withoutCredit !== content) {
      content = withoutCredit
      contentChanged = true
    }
  }

  const settings = articleSettings(config)
  const profile = buildArticleProfile({ title, html: content, categories }, settings)
  let rankedPosts: RankedPost[] = []
  let automationPosts: AutomationPost[] = []
  let media: WpMedia[] = []
  let siteIconId: number | undefined
  let postsScanned = 0
  let mediaScanned = 0
  let mediaLibraryError: string | undefined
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
        mediaLibraryError = errorMessage(error)
      }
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
  let altUpdated = false
  let externalCredit: ExternalImageAttribution | undefined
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
  } else if (automaticImageSearch) {
    const localChoice = media.length > 0
      ? selectImage({
        profile,
        posts: automationPosts,
        ranked: rankedPosts,
        media,
        ...(siteIconId === undefined ? {} : { siteIconId }),
        settings,
        excludeMediaIds: config.excludeMediaIds,
      })
      : undefined
    choice = localChoice
    let externalChosen = false

    const canImproveWithExternal = localChoice === undefined
      || (localChoice.match === 'generic' && profile.breeds.length > 0)
    if (externalImagesEnabled && canImproveWithExternal) {
      const replacingGeneric = localChoice !== undefined
      const allowGeneric = replacingGeneric
        ? false
        : profile.breeds.length === 0
          ? true
          : config.imageFallback
      try {
        const lookup = await findExternalImage({
          profile,
          settings,
          allowGeneric,
          minWidth: config.externalImageMinWidth,
          signal: effectiveSignal,
          userAgent: config.externalImageUserAgent,
        })
        warnings.push(...lookup.warnings)
        const candidate = lookup.candidate
        if (candidate !== undefined) {
          if (dryRun) {
            choice = externalImageChoice(candidate, config.defaultImageAlt)
            externalChosen = true
          } else {
            try {
              const asset = await downloadExternalImage(candidate, {
                signal: effectiveSignal,
                userAgent: config.externalImageUserAgent,
              })
              const uploaded = await publisher.uploadMedia({
                data: asset.data,
                fileName: asset.fileName,
                mimeType: asset.mimeType,
                signal: effectiveSignal,
              })
              const attribution = externalAttribution(candidate)
              let metadataUpdated = false
              try {
                await publisher.updateMedia(uploaded.id, {
                  altText: externalAlt(candidate, config.defaultImageAlt),
                  title: candidate.title,
                  caption: externalCreditInline(attribution),
                  description: externalCreditPlain(attribution, candidate),
                }, effectiveSignal)
                metadataUpdated = true
              } catch (error) {
                if (isAbort(error, signal)) throw error
                warnings.push(`External image was uploaded, but its alt and attribution metadata could not be saved: ${errorMessage(error)}`)
              }
              choice = uploadedExternalChoice(uploaded, candidate, config.defaultImageAlt)
              externalChosen = true
              externalCredit = attribution
              altUpdated = metadataUpdated
            } catch (error) {
              if (isAbort(error, signal)) throw error
              warnings.push(`External image download or upload failed: ${errorMessage(error)}`)
            }
          }
        }
      } catch (error) {
        if (isAbort(error, signal)) throw error
        warnings.push(`External image search failed: ${errorMessage(error)}`)
      }
    }

    if (choice === undefined) {
      if (mediaLibraryError !== undefined) {
        warnings.push(`Site media library search failed: ${mediaLibraryError}`)
      } else if (media.length === 0) {
        warnings.push('The site media library returned no images.')
      } else {
        warnings.push('No matching image was found in the site media library.')
      }
      warnings.push(externalImagesEnabled
        ? 'Licensed external image search found no usable image.'
        : 'Licensed external image search is disabled.')
    } else if (choice.match === 'generic' && profile.primaryBreed !== undefined) {
      warnings.push(`No ${profile.primaryBreed}-specific image was found; a generic ornamental-chicken image was selected.`)
    }

    if (mediaLibraryError !== undefined && externalChosen) {
      warnings.push(`Site media library search failed; a licensed external image was used instead: ${mediaLibraryError}`)
    }
    if (!externalChosen && choice !== undefined && config.updateMediaAlt) {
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

  if (externalCredit !== undefined && !dryRun) {
    content = appendAutoImageCredit(content, externalCreditBlock(externalCredit))
    contentChanged = true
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
