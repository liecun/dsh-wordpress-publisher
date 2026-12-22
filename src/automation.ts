/**
 * Content analysis for the WordPress auto publisher.
 *
 * Everything in this module is deterministic and side-effect free: it scores
 * existing site posts, chooses natural anchor text, injects internal links and
 * picks an image from the site's own media library. Network access stays in
 * `index.ts`, `auto-publish.ts` and `external-images.ts`.
 */

import type { WpMedia } from './adapters/wordpress.js'

/** A configurable topic group used both for related-post search and anchors. */
export interface TopicGroupDefinition {
  id: string
  label?: string
  keywords: string[]
  /** Relative importance when scoring a site post. Defaults to 1. */
  weight?: number
}

/** A chicken breed (or other named subject) with aliases seen in titles and alt text. */
export interface BreedDefinition {
  name: string
  aliases: string[]
  /**
   * Optional search terms for licensed external-image providers. Use
   * distinctive breed names (for example "Sebright chicken") rather than
   * generic terms such as "chicken". When omitted, the name and aliases are
   * used as a best-effort fallback.
   */
  searchTerms?: string[]
}

/** Settings that drive the automatic search, link and image pipeline. */
export interface AutomationSettings {
  topicGroups: readonly TopicGroupDefinition[]
  breeds: readonly BreedDefinition[]
  relatedLinks: boolean
  relatedSectionTitle: string
  imageFallback: boolean
  defaultImageAlt: string
  minAnchorLength: number
}

/** A post as returned by the REST API, reduced to the fields automation needs. */
export interface AutomationPost {
  id: number
  title: string
  htmlTitle?: string
  link: string
  categories: number[]
  featuredMedia: number
  date?: string
  status?: string
}

/** A published post after relevance scoring. */
export interface RankedPost extends AutomationPost {
  score: number
  primaryGroup: string
  contributions: Array<{ key: string; value: number }>
  matchedGroups: string[]
  matchedBreeds: string[]
  titleGroups: Record<string, string[]>
}

/** Article-side detections, grouped by where the phrase was found. */
export interface ArticleProfile {
  title: string
  htmlTitle: string
  text: string
  headingText: string
  categories: number[]
  titleGroups: Record<string, string[]>
  headingGroups: Record<string, string[]>
  bodyGroups: Record<string, string[]>
  groups: Record<string, string[]>
  breeds: string[]
  titleBreeds: string[]
  primaryBreed?: string
  headings: string[]
}

/** An internal link chosen (or proposed) for the article. */
export interface InternalLink {
  postId: number
  title: string
  url: string
  anchor?: string
  inlined: boolean
}

/** Result of applying internal links to a body. */
export interface ApplyLinksResult {
  html: string
  links: InternalLink[]
  warnings: string[]
}

/** Attribution details for an image fetched from a licensed external source. */
export interface ExternalImageAttribution {
  /** Display name of the source, for example "Wikimedia Commons". */
  provider: string
  /** Public file page used for attribution and license verification. */
  sourcePageUrl: string
  /** Author or attribution line, when the source provides one. */
  author?: string
  /** Short license name, for example "CC BY-SA 4.0" or "CC0". */
  licenseName: string
  /** License deed or summary URL, when available. */
  licenseUrl?: string
  /** Whether the license requires attribution. */
  attributionRequired: boolean
}

/** An image selected from the site's media library or a licensed external source. */
export interface ImageChoice {
  mediaId: number
  url: string
  alt: string
  width?: number
  height?: number
  sourcePostId?: number
  sourcePostTitle?: string
  matchedBreed?: string
  match: 'breed' | 'related' | 'generic' | 'manual'
  score: number
  external?: ExternalImageAttribution
}

/** Default ornamental-chicken topic groups. Configure `topicGroups` to replace them. */
export const DEFAULT_TOPIC_GROUPS: readonly TopicGroupDefinition[] = [
  {
    id: 'chicks',
    label: '雏鸡育雏',
    weight: 1,
    keywords: ['雏鸡', '幼鸡', '小鸡', '育雏', '育雏期', '成活率', '保温', '开食', '开水', '小鸡成活', '雏鸡育雏'],
  },
  {
    id: 'incubation',
    label: '种蛋孵化',
    weight: 1,
    keywords: ['种蛋', '孵化', '种蛋孵化', '照蛋', '翻蛋', '出雏', '孵化器', '水床', '温湿度', '受精率', '孵化率', '孵化技术'],
  },
  {
    id: 'feeding',
    label: '饲料喂养',
    weight: 1,
    keywords: ['饲料', '饲料配方', '喂食', '喂养', '日粮', '投喂', '玉米', '豆粕', '青料', '蛋白', '矿物质', '饮水', '饲喂'],
  },
  {
    id: 'disease',
    label: '疾病防治',
    weight: 1,
    keywords: ['疾病', '疾病防治', '防治', '生病', '拉稀', '球虫', '呼吸道', '呼吸道疾病', '寄生虫', '预防', '治疗', '隔离', '用药', '疫苗', '防病'],
  },
  {
    id: 'breeds',
    label: '品种图鉴',
    weight: 0.6,
    keywords: ['品种', '观赏鸡品种', '品种推荐', '品种图鉴', '种类'],
  },
  {
    id: 'selection',
    label: '挑选鉴别',
    weight: 1,
    keywords: ['挑选', '选种', '选种提纯', '纯种', '辨别', '品相', '血统', '杂交', '串子', '引种', '购买', '纯种辨别'],
  },
  {
    id: 'housing',
    label: '鸡舍环境',
    weight: 1,
    keywords: ['鸡舍', '庭院', '笼养', '栖架', '砂浴', '围网', '密度', '空间', '光照', '通风', '鸡舍搭建'],
  },
  {
    id: 'breeding',
    label: '繁殖配对',
    weight: 1,
    keywords: ['繁育', '繁殖', '配种', '配对', '近亲繁殖', '种鸡', '公母比', '抱窝'],
  },
  {
    id: 'market',
    label: '行情成本',
    weight: 0.8,
    keywords: ['行情', '价格', '市场', '市场行情', '成本', '养殖成本', '销路', '渠道', '收益', '赚钱', '投入', '风险'],
  },
  {
    id: 'qa',
    label: '常见问答',
    weight: 1,
    keywords: ['常见问题', '问答', '养殖问答', '新手问答', '咨询', '技巧'],
  },
  {
    id: 'management',
    label: '日常管理',
    weight: 0.8,
    keywords: ['日常管理', '管理', '消毒', '驱虫', '换羽', '越冬', '度夏'],
  },
  {
    id: 'general',
    label: '观赏鸡',
    weight: 0.05,
    keywords: ['观赏鸡', '观赏鸡养殖', '观赏鸡饲养', '家养观赏鸡'],
  },
]

/** Common ornamental-chicken breed names and aliases. Configure `breeds` to replace them. */
export const DEFAULT_BREEDS: readonly BreedDefinition[] = [
  { name: '越南小竹鸡', aliases: ['越南小竹鸡', '小竹鸡', '越南迷你斗鸡', '迷你斗鸡', 'Gà tre'], searchTerms: ['Ga Tre chicken', 'Vietnamese bamboo chicken'] },
  { name: '元宝鸡', aliases: ['元宝鸡'], searchTerms: ['Yuanbao chicken'] },
  { name: '波兰鸡', aliases: ['波兰鸡', '凤头鸡'], searchTerms: ['Polish chicken'] },
  { name: '丝羽乌骨鸡', aliases: ['丝羽乌骨鸡', '乌骨鸡', '丝羽'], searchTerms: ['Silkie chicken'] },
  { name: '矮脚鸡', aliases: ['矮脚鸡'], searchTerms: ['Japanese bantam'] },
  { name: '长尾鸡', aliases: ['长尾鸡'], searchTerms: ['Phoenix chicken', 'Onagadori'] },
  { name: '卷羽鸡', aliases: ['卷羽鸡', '翻毛鸡'], searchTerms: ['Frizzle chicken'] },
  { name: '塞拉玛', aliases: ['塞拉玛', '塞拉玛鸡'], searchTerms: ['Serama chicken'] },
  { name: '科钦鸡', aliases: ['科钦鸡', '科钦'], searchTerms: ['Cochin chicken'] },
  { name: '黄金五彩鸡', aliases: ['黄金五彩鸡', '五彩鸡'] },
  { name: '鱼鳞鸡', aliases: ['鱼鳞鸡', '怀特鱼鳞', '鱼鳞怀特', '鱼鳞'], searchTerms: ['Wyandotte chicken'] },
  { name: '七彩山鸡', aliases: ['七彩山鸡', '山鸡'], searchTerms: ['Ring-necked pheasant'] },
  { name: '东涛鸡', aliases: ['东涛鸡'], searchTerms: ['Dong Tao chicken'] },
  { name: '婆罗门鸡', aliases: ['婆罗门鸡', '婆罗门'], searchTerms: ['Brahma chicken'] },
  { name: '斗鸡', aliases: ['斗鸡'], searchTerms: ['Game chicken', 'Asil chicken'] },
]

export const DEFAULT_AUTOMATION_SETTINGS: AutomationSettings = {
  topicGroups: DEFAULT_TOPIC_GROUPS,
  breeds: DEFAULT_BREEDS,
  relatedLinks: true,
  relatedSectionTitle: '相关阅读',
  imageFallback: true,
  defaultImageAlt: '观赏鸡图片',
  minAnchorLength: 2,
}

const RELATED_START = '<!-- dsh-wp-publisher:related:start -->'
const RELATED_END = '<!-- dsh-wp-publisher:related:end -->'
const IMAGE_CREDIT_START = '<!-- dsh-wp-publisher:image-credit:start -->'
const IMAGE_CREDIT_END = '<!-- dsh-wp-publisher:image-credit:end -->'

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  times: '×',
  copy: '©',
  reg: '®',
  deg: '°',
}

/** Decode the HTML entities that commonly appear in WordPress titles and content. */
export function decodeHtmlEntities(value: string): string {
  return String(value ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : _match
    })
    .replace(/&#(\d+);/g, (_match, decimal: string) => {
      const code = Number.parseInt(decimal, 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : _match
    })
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name: string) => {
      return NAMED_ENTITIES[name.toLowerCase()] ?? match
    })
}

/** Strip markup and decoding entities into readable plain text. */
export function plainText(value: string): string {
  return decodeHtmlEntities(
    String(value ?? '')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/?[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
}

/** Escape text for an HTML text node. */
export function escapeHtmlText(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Escape text for a double-quoted HTML attribute. */
export function escapeHtmlAttribute(value: string): string {
  return escapeHtmlText(value).replace(/"/g, '&quot;')
}

function normalizeForMatch(value: string): string {
  return plainText(value).normalize('NFKC').toLowerCase()
}

/**
 * Normalize a title or URL for deduplication. Unlike `plainText`, this drops
 * punctuation and spacing so near-identical Chinese titles compare equal.
 */
export function titleKey(value: string): string {
  return plainText(value).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
}

/** Approximate the number of meaningful characters in an anchor. */
export function anchorLength(value: string): number {
  const plain = plainText(value)
  const cjk = (plain.match(/[\u3400-\u9fff]/gu) ?? []).length
  if (cjk > 0) return cjk
  return plain.split(/[\s\-\/]+/).filter(Boolean).join('').length
}

/** Return headlines in document order. */
export function extractHeadings(html: string): string[] {
  const headings: string[] = []
  const re = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(html)) !== null) {
    const text = plainText(match[2])
    if (text !== '') headings.push(text)
  }
  return headings
}

/**
 * Match configured topic groups and breeds. Each matched phrase is returned
 * verbatim so the anchor selector can reuse the same wording as the article.
 */
export function detectGroups(
  rawText: string,
  settings: Pick<AutomationSettings, 'topicGroups' | 'breeds'>,
): Record<string, string[]> {
  const text = normalizeForMatch(rawText)
  const found: Record<string, string[]> = {}

  for (const group of settings.topicGroups) {
    const hits = group.keywords
      .filter((keyword) => normalizeForMatch(keyword).length > 0)
      .filter((keyword) => text.includes(normalizeForMatch(keyword)))
      .sort((a, b) => b.length - a.length)
    if (hits.length > 0) found[group.id] = Array.from(new Set(hits))
  }

  for (const breed of settings.breeds) {
    const hits = breed.aliases
      .filter((alias) => normalizeForMatch(alias).length > 0)
      .filter((alias) => text.includes(normalizeForMatch(alias)))
      .sort((a, b) => b.length - a.length)
    if (hits.length > 0) found[`breed:${breed.name}`] = Array.from(new Set(hits))
  }

  return found
}

function unionGroups(...parts: Array<Record<string, string[]>>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const part of parts) {
    for (const [key, values] of Object.entries(part)) {
      const merged = new Set([...(out[key] ?? []), ...values])
      if (merged.size > 0) out[key] = [...merged].sort((a, b) => b.length - a.length)
    }
  }
  return out
}

function detectedBreeds(groups: Record<string, string[]>): string[] {
  return Object.keys(groups)
    .filter((key) => key.startsWith('breed:'))
    .map((key) => key.slice('breed:'.length))
}

function titleBreedsFrom(titleBreeds: string[], title: string, settings: AutomationSettings): string[] {
  return titleBreeds
    .map((name) => {
      const aliases = settings.breeds.find((breed) => breed.name === name)?.aliases ?? [name]
      const positions = aliases
        .map((alias) => title.indexOf(alias))
        .filter((index) => index >= 0)
      return { name, position: positions.length > 0 ? Math.min(...positions) : Number.MAX_SAFE_INTEGER }
    })
    .sort((a, b) => a.position - b.position)
    .map((entry) => entry.name)
}

/** Build the article-side profile used by ranking and anchor selection. */
export function buildArticleProfile(
  input: { title: string; html: string; categories?: number[] },
  settings: AutomationSettings,
): ArticleProfile {
  const title = plainText(input.title)
  const headings = extractHeadings(input.html)
  const headingText = headings.join('\n')
  const text = plainText(input.html)
  const titleGroups = detectGroups(title, settings)
  const headingGroups = detectGroups(headingText, settings)
  const bodyGroups = detectGroups(text, settings)
  const groups = unionGroups(titleGroups, headingGroups, bodyGroups)
  const breeds = detectedBreeds(groups)
  const titleBreeds = titleBreedsFrom(detectedBreeds(titleGroups), title, settings)
  const primaryBreed = titleBreeds[0] ?? (breeds.length === 1 ? breeds[0] : undefined)

  return {
    title,
    htmlTitle: input.title,
    text,
    headingText,
    categories: input.categories ?? [],
    titleGroups,
    headingGroups,
    bodyGroups,
    groups,
    breeds,
    titleBreeds,
    ...(primaryBreed === undefined ? {} : { primaryBreed }),
    headings,
  }
}

function groupWeight(key: string, settings: AutomationSettings): number {
  if (key.startsWith('breed:')) return 2
  return settings.topicGroups.find((group) => group.id === key)?.weight ?? 1
}

function groupIdf(documentFrequency: Map<string, number>, total: number, key: string): number {
  const df = documentFrequency.get(key) ?? 1
  return Math.log(1 + total / Math.max(1, df))
}

function articleGroupStrength(profile: ArticleProfile, key: string): number {
  if (profile.titleGroups[key]) return 3
  if (profile.headingGroups[key]) return 2
  return 1
}

/** Canonical form for comparing links already present in the body. */
export function linkKey(value: string, baseUrl?: string): string {
  const raw = decodeHtmlEntities(value).trim()
  if (raw === '') return ''
  try {
    const url = new URL(raw, baseUrl)
    url.hash = ''
    url.search = ''
    url.hostname = url.hostname.toLowerCase()
    const path = url.pathname.replace(/\/+$/, '') || '/'
    return `${url.origin}${path}`
  } catch {
    return raw.replace(/\/+$/, '')
  }
}

/** Extract href values from anchors in body HTML. */
export function collectLinkHrefs(html: string): string[] {
  const hrefs: string[] = []
  const re = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(html)) !== null) {
    const href = match[1] ?? match[2] ?? match[3] ?? ''
    if (href.trim() !== '') hrefs.push(decodeHtmlEntities(href.trim()))
  }
  return hrefs
}

function isWebLink(link: string): boolean {
  try {
    const url = new URL(link)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function overlapCount(left: number[], right: number[]): number {
  if (left.length === 0 || right.length === 0) return 0
  const set = new Set(left)
  return right.filter((value) => set.has(value)).length
}

/**
 * Rank published site posts against an article. A target that is explicitly
 * about a different chicken breed is skipped instead of being linked from an
 * unrelated article. This is what keeps automated links from drifting.
 */
export function rankRelatedPosts(
  profile: ArticleProfile,
  posts: readonly AutomationPost[],
  options: {
    settings: AutomationSettings
    existingUrls?: Iterable<string>
    baseUrl?: string
    excludePostIds?: Iterable<number>
  },
): RankedPost[] {
  const { settings, existingUrls = [], baseUrl, excludePostIds = [] } = options
  const excluded = new Set(excludePostIds)
  const existingKeys = new Set([...existingUrls].map((url) => linkKey(url, baseUrl)).filter(Boolean))
  const candidates = posts.filter((post) => {
    if (!Number.isInteger(post.id) || post.id <= 0) return false
    if (excluded.has(post.id)) return false
    if (post.status !== undefined && post.status !== 'publish') return false
    if (!isWebLink(post.link)) return false
    if (plainText(post.title) === '') return false
    return !existingKeys.has(linkKey(post.link, baseUrl))
  })

  if (candidates.length === 0) return []

  const prepared = candidates.map((post) => {
    const title = plainText(post.title)
    const titleGroups = detectGroups(title, settings)
    return { post, title, titleGroups }
  })

  const documentFrequency = new Map<string, number>()
  for (const candidate of prepared) {
    for (const key of Object.keys(candidate.titleGroups)) {
      documentFrequency.set(key, (documentFrequency.get(key) ?? 0) + 1)
    }
  }

  const articleBreeds = new Set(profile.breeds)
  const total = prepared.length
  const ranked: RankedPost[] = []

  for (const { post, title, titleGroups } of prepared) {
    const targetBreeds = detectedBreeds(titleGroups)
    if (targetBreeds.length > 0 && targetBreeds.some((name) => !articleBreeds.has(name))) {
      // A title naming a different breed is a strong signal, not a tie-breaker.
      const sharesBreed = targetBreeds.some((name) => articleBreeds.has(name))
      if (!sharesBreed) continue
    }

    const contributions: Array<{ key: string; value: number }> = []
    let score = 0

    for (const [key, hits] of Object.entries(titleGroups)) {
      if (profile.groups[key] === undefined) continue
      const idf = groupIdf(documentFrequency, total, key)
      const value = groupWeight(key, settings) * articleGroupStrength(profile, key) * idf * Math.log(1 + hits.length)
      if (value > 0) {
        score += value
        contributions.push({ key, value })
      }
    }

    const sharedCategories = overlapCount(profile.categories, post.categories ?? [])
    if (sharedCategories > 0) {
      const value = 4 * Math.min(sharedCategories, 2)
      score += value
      contributions.push({ key: 'category', value })
    }

    if (score <= 0) continue

    contributions.sort((a, b) => b.value - a.value)
    const primaryGroup = contributions[0]?.key.startsWith('breed:')
      ? contributions[0].key
      : contributions.find((entry) => entry.key !== 'category')?.key ?? contributions[0]?.key ?? 'related'

    ranked.push({
      ...post,
      title,
      score,
      primaryGroup,
      contributions,
      matchedGroups: Object.keys(titleGroups).filter((key) => profile.groups[key] !== undefined),
      matchedBreeds: targetBreeds.filter((name) => articleBreeds.has(name)),
      titleGroups,
    })
  }

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (b.featuredMedia !== a.featuredMedia) return b.featuredMedia - a.featuredMedia
    const dateOrder = String(b.date ?? '').localeCompare(String(a.date ?? ''))
    if (dateOrder !== 0) return dateOrder
    return b.id - a.id
  })

  const seenTitles = new Set<string>()
  const seenLinks = new Set<string>()
  const unique: RankedPost[] = []
  for (const post of ranked) {
    const title = titleKey(post.title)
    const link = linkKey(post.link, baseUrl)
    if (title !== '' && seenTitles.has(title)) continue
    if (link !== '' && seenLinks.has(link)) continue
    if (title !== '') seenTitles.add(title)
    if (link !== '') seenLinks.add(link)
    unique.push(post)
  }
  return unique
}

function titleBigrams(value: string): Set<string> {
  const text = titleKey(value)
  const grams = new Set<string>()
  const cjk = [...text]
  for (let index = 0; index + 1 < cjk.length; index += 1) {
    grams.add(cjk.slice(index, index + 2).join(''))
  }
  for (const word of text.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    if (word.length >= 2) grams.add(word)
  }
  return grams
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0
  let intersection = 0
  for (const item of left) if (right.has(item)) intersection += 1
  return intersection / (left.size + right.size - intersection)
}

/**
 * Produce a diversity-aware order for internal links. Pure relevance alone
 * picks several near-identical hatching articles; slight penalties for
 * repeated title phrases and repeated primary topics keep the block useful.
 */
export function orderByDiversity(ranked: readonly RankedPost[]): RankedPost[] {
  const remaining = [...ranked].sort((a, b) => b.score - a.score)
  const ordered: RankedPost[] = []
  const bigramCache = new Map<number, Set<string>>()
  const bigrams = (post: RankedPost): Set<string> => {
    let cached = bigramCache.get(post.id)
    if (cached === undefined) {
      cached = titleBigrams(post.title)
      bigramCache.set(post.id, cached)
    }
    return cached
  }

  while (remaining.length > 0) {
    let bestIndex = -1
    let bestAdjusted = -Infinity
    for (let index = 0; index < remaining.length; index += 1) {
      const candidate = remaining[index]
      let penalty = 0
      const sameGroup = ordered.filter((post) => post.primaryGroup === candidate.primaryGroup).length
      if (sameGroup > 0) penalty += Math.min(0.18, 0.09 * sameGroup)
      let maxSimilarity = 0
      for (const selected of ordered) {
        maxSimilarity = Math.max(maxSimilarity, jaccard(bigrams(candidate), bigrams(selected)))
      }
      penalty += 0.45 * maxSimilarity
      const adjusted = candidate.score * (1 - Math.min(0.75, penalty))
      if (adjusted > bestAdjusted) {
        bestAdjusted = adjusted
        bestIndex = index
      }
    }
    if (bestIndex < 0) break
    ordered.push(remaining.splice(bestIndex, 1)[0])
  }
  return ordered
}

/** Cheap candidate anchors from topic-group phrases that occur in the article. */
function anchorCandidates(
  profile: ArticleProfile,
  target: RankedPost,
  settings: AutomationSettings,
): Array<{ anchor: string; score: number }> {
  const scores = new Map<string, number>()
  const articleText = normalizeForMatch(profile.text)
  const targetTitle = normalizeForMatch(target.title)

  for (const [key, targetHits] of Object.entries(target.titleGroups)) {
    const articleHits = profile.groups[key]
    if (articleHits === undefined) continue
    const weight = groupWeight(key, settings)
    const isBreed = key.startsWith('breed:')
    const minimum = isBreed ? 3 : settings.minAnchorLength

    for (const keyword of articleHits) {
      const needle = normalizeForMatch(keyword)
      if (needle.length === 0 || !articleText.includes(needle)) continue
      if (anchorLength(keyword) < minimum) continue
      if (!isBreed && /^[0-9\p{P}\s]+$/u.test(keyword)) continue
      if (!isBreed && ['观赏鸡', '观赏', '养殖', '饲养', '管理', '价格', '市场', '疾病', '孵化', '雏鸡', '小鸡', '种蛋', '鸡舍', '新手', '常见'].includes(keyword)) continue

      let score = anchorLength(keyword) * weight
      if (targetHits.some((hit) => normalizeForMatch(hit) === needle)) score += 3
      if (targetTitle.includes(needle)) score += 2
      if (profile.titleGroups[key]) score += 1.5
      else if (profile.headingGroups[key]) score += 0.75
      if (isBreed) score += 3
      scores.set(keyword, Math.max(scores.get(keyword) ?? 0, score))
    }
  }

  return [...scores.entries()]
    .map(([anchor, score]) => ({ anchor, score }))
    .sort((a, b) => b.score - a.score || b.anchor.length - a.anchor.length)
}

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
])

const BLOCKED_ANCHOR_TAGS = new Set([
  'a', 'button', 'code', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figure', 'figcaption',
  'iframe', 'noscript', 'option', 'pre', 'script', 'select', 'style', 'svg', 'table',
  'tbody', 'td', 'template', 'tfoot', 'th', 'thead', 'tr', 'textarea',
])

interface HtmlToken {
  kind: 'text' | 'tag' | 'comment'
  value: string
  tag?: string
  closing?: boolean
  selfClosing?: boolean
  safe: boolean
}

const HTML_TOKEN_RE = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE[^>]*>|<\/?[A-Za-z][^>]*>|[^<]+|<[^>]+>/gi
const TAG_NAME_RE = /^<\s*(\/?)\s*([A-Za-z][A-Za-z0-9:-]*)/

function tokenizeHtml(html: string): HtmlToken[] {
  const tokens: HtmlToken[] = []
  const stack: string[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  HTML_TOKEN_RE.lastIndex = 0

  const safeText = (): boolean => !stack.some((tag) => BLOCKED_ANCHOR_TAGS.has(tag))

  const pushText = (value: string): void => {
    if (value === '') return
    tokens.push({ kind: 'text', value, safe: safeText() })
  }

  while ((match = HTML_TOKEN_RE.exec(html)) !== null) {
    if (match.index > lastIndex) pushText(html.slice(lastIndex, match.index))
    const value = match[0]
    lastIndex = match.index + value.length

    if (value.startsWith('<!--') || value.startsWith('<![') || /^<!DOCTYPE/i.test(value)) {
      tokens.push({ kind: 'comment', value, safe: false })
      continue
    }

    const tagMatch = TAG_NAME_RE.exec(value)
    if (tagMatch === null) {
      pushText(value)
      continue
    }
    const closing = tagMatch[1] === '/'
    const tag = tagMatch[2].toLowerCase()
    const selfClosing = /\/\s*>$/.test(value) || VOID_TAGS.has(tag)

    if (closing) {
      const index = stack.lastIndexOf(tag)
      if (index >= 0) stack.splice(index)
    } else if (!selfClosing) {
      stack.push(tag)
    }
    tokens.push({ kind: 'tag', value, tag, closing, selfClosing, safe: false })
  }
  if (lastIndex < html.length) pushText(html.slice(lastIndex))
  return tokens
}

function hasAsciiWordBoundary(text: string, start: number, length: number): boolean {
  const before = start > 0 ? text[start - 1] : ''
  const after = start + length < text.length ? text[start + length] : ''
  return !/[A-Za-z0-9]/.test(before) && !/[A-Za-z0-9]/.test(after)
}

/**
 * Insert one anchor at its first safe occurrence. Returns null when the anchor
 * only appears in headings, links, code, tables or other protected markup.
 */
export function insertAnchor(html: string, anchor: string, href: string, title?: string): string | null {
  if (anchor.trim() === '') return null
  const tokens = tokenizeHtml(html)
  const needle = anchor.toLowerCase()

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.kind !== 'text' || !token.safe) continue
    const lower = token.value.toLowerCase()
    let from = 0
    while (from <= lower.length) {
      const at = lower.indexOf(needle, from)
      if (at < 0) break
      if (hasAsciiWordBoundary(token.value, at, anchor.length)) {
        const original = token.value.slice(at, at + anchor.length)
        const titleAttribute = title && title.trim() !== ''
          ? ` title="${escapeHtmlAttribute(title)}"`
          : ''
        const before = token.value.slice(0, at)
        const after = token.value.slice(at + anchor.length)
        const replacement = `${before}<a href="${escapeHtmlAttribute(href)}"${titleAttribute}>${original}</a>${after}`
        tokens[index] = { kind: 'text', value: replacement, safe: true }
        return tokens.map((item) => item.value).join('')
      }
      from = at + Math.max(1, needle.length)
    }
  }
  return null
}

/** Replace an older generated related-reading block, if present. */
export function stripAutoRelatedSection(html: string): string {
  const start = html.indexOf(RELATED_START)
  if (start < 0) return html
  const end = html.indexOf(RELATED_END, start)
  if (end < 0) return html
  return `${html.slice(0, start)}${html.slice(end + RELATED_END.length)}`.trimEnd()
}

/** Remove the generated external-image credit block, if present. */
export function stripAutoImageCredit(html: string): string {
  const start = html.indexOf(IMAGE_CREDIT_START)
  if (start < 0) return html
  const end = html.indexOf(IMAGE_CREDIT_END, start)
  if (end < 0) return html
  return `${html.slice(0, start)}${html.slice(end + IMAGE_CREDIT_END.length)}`.trimEnd()
}

/**
 * Add or replace the generated credit block for an externally sourced image.
 * The block goes immediately before the generated related-reading section when
 * one is present, otherwise at the end of the article.
 */
export function appendAutoImageCredit(html: string, creditHtml: string): string {
  const clean = stripAutoImageCredit(html)
  if (creditHtml.trim() === '') return clean
  const block = `\n\n${IMAGE_CREDIT_START}\n${creditHtml.trim()}\n${IMAGE_CREDIT_END}`
  const relatedAt = clean.indexOf(RELATED_START)
  if (relatedAt >= 0) {
    return `${clean.slice(0, relatedAt).trimEnd()}${block}\n\n${clean.slice(relatedAt)}`
  }
  return `${clean.trimEnd()}${block}`
}

function buildRelatedSection(items: InternalLink[], title: string, baseUrl?: string): string {
  if (items.length === 0) return ''
  const lis = items.map((item) => {
    return `<li><a href="${escapeHtmlAttribute(item.url)}">${escapeHtmlText(item.title)}</a></li>`
  }).join('\n')
  void baseUrl
  return `\n\n${RELATED_START}\n<h2>${escapeHtmlText(title)}</h2>\n<ul>\n${lis}\n</ul>\n${RELATED_END}`
}

/**
 * Add contextual internal links, then a related-reading block for chosen posts
 * whose anchor did not occur in a safe text position.
 */
export function applyInternalLinks(input: {
  html: string
  profile: ArticleProfile
  ranked: readonly RankedPost[]
  settings: AutomationSettings
  maxLinks: number
  baseUrl?: string
}): ApplyLinksResult {
  const { profile, ranked, settings, maxLinks, baseUrl } = input
  let html = stripAutoRelatedSection(input.html)
  const warnings: string[] = []
  const existingKeys = new Set(collectLinkHrefs(html).map((href) => linkKey(href, baseUrl)).filter(Boolean))
  const limit = Math.max(0, Math.floor(maxLinks))
  if (limit === 0) return { html, links: [], warnings }

  const ordered = orderByDiversity(ranked)
  const usedAnchors = new Set<string>()
  const links: InternalLink[] = []
  const related: InternalLink[] = []
  let total = 0

  for (const candidate of ordered) {
    if (total >= limit) break
    if (existingKeys.has(linkKey(candidate.link, baseUrl))) continue

    let inlined = false
    let chosenAnchor: string | undefined
    for (const suggestion of anchorCandidates(profile, candidate, settings)) {
      const anchorKey = suggestion.anchor.toLowerCase()
      if (usedAnchors.has(anchorKey)) continue
      const next = insertAnchor(html, suggestion.anchor, candidate.link, candidate.title)
      if (next === null) continue
      html = next
      inlined = true
      chosenAnchor = suggestion.anchor
      usedAnchors.add(anchorKey)
      break
    }

    if (!inlined && !settings.relatedLinks) continue

    const item: InternalLink = {
      postId: candidate.id,
      title: candidate.title,
      url: candidate.link,
      ...(chosenAnchor === undefined ? {} : { anchor: chosenAnchor }),
      inlined,
    }
    links.push(item)
    total += 1
    if (!inlined) related.push(item)
  }

  if (related.length > 0) html = `${html}${buildRelatedSection(related, settings.relatedSectionTitle, baseUrl)}`
  if (links.length === 0) warnings.push('No eligible related posts were found; the body was left without new internal links.')

  return { html, links, warnings }
}

interface ImageCandidate {
  media: WpMedia
  sourcePosts: AutomationPost[]
  mediaText: string
  mediaBreeds: string[]
  sourceBreeds: string[]
  sourcePostsBreeds: string[]
  directGeneric: boolean
  score: number
  matchedBreed?: string
  match: 'breed' | 'related' | 'generic'
  sourcePostId?: number
  sourcePostTitle?: string
}

function pickImageUrl(media: WpMedia): string {
  const sizes = media.media_details?.sizes ?? {}
  for (const size of ['large', 'full']) {
    const candidate = sizes[size]?.source_url
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate
  }
  return media.source_url
}

function imageDimensions(media: WpMedia): { width?: number; height?: number } {
  const width = media.media_details?.width
  const height = media.media_details?.height
  return {
    ...(Number.isFinite(width) && (width ?? 0) > 0 ? { width } : {}),
    ...(Number.isFinite(height) && (height ?? 0) > 0 ? { height } : {}),
  }
}

function imageText(media: WpMedia): string {
  return [
    media.title?.raw ?? media.title?.rendered ?? '',
    media.alt_text ?? '',
    media.caption?.raw ?? media.caption?.rendered ?? '',
    media.description?.raw ?? media.description?.rendered ?? '',
  ].join(' ')
}

/**
 * Select an image from the site's own media library. Images are disqualified
 * when their caption/alt or source post names another breed; a generic image is
 * allowed only when `imageFallback` is on.
 */
export function selectImage(input: {
  profile: ArticleProfile
  posts: readonly AutomationPost[]
  ranked: readonly RankedPost[]
  media: readonly WpMedia[]
  siteIconId?: number
  settings: AutomationSettings
  excludeMediaIds?: Iterable<number>
  articleIsAboutHatching?: boolean
}): ImageChoice | undefined {
  const { profile, posts, ranked, media, settings } = input
  const excluded = new Set(input.excludeMediaIds ?? [])
  const rankedById = new Map(ranked.map((post) => [post.id, post]))

  const articleBreeds = new Set(profile.breeds)
  const isHatching = input.articleIsAboutHatching
    ?? /(?:种蛋|孵化|照蛋|翻蛋|出雏)/u.test(`${profile.title} ${profile.headingText}`)

  const candidates: ImageCandidate[] = []
  const sourcePostsByMedia = new Map<number, AutomationPost[]>()

  for (const post of posts) {
    if (post.featuredMedia <= 0) continue
    if (plainText(post.title) === '') continue
    const list = sourcePostsByMedia.get(post.featuredMedia) ?? []
    list.push(post)
    sourcePostsByMedia.set(post.featuredMedia, list)
  }

  for (const mediaItem of media) {
    if (excluded.has(mediaItem.id)) continue
    if (String(mediaItem.mime_type ?? '').toLowerCase().startsWith('image/') === false) continue
    if (input.siteIconId !== undefined && mediaItem.id === input.siteIconId) continue
    const text = imageText(mediaItem)
    const sourcePosts = sourcePostsByMedia.get(mediaItem.id) ?? []
    const mediaBreeds = [
      ...detectedBreeds(detectGroups(
        [mediaItem.title?.raw ?? mediaItem.title?.rendered ?? '', mediaItem.alt_text ?? '', mediaItem.caption?.raw ?? mediaItem.caption?.rendered ?? '', mediaItem.description?.raw ?? mediaItem.description?.rendered ?? ''].join(' '),
        settings,
      )),
    ]
    const sourceBreeds = Array.from(new Set(sourcePosts.flatMap((post) => detectedBreeds(detectGroups(post.title, settings)))))
    const sourcePostsBreeds = sourcePosts.flatMap((post) => detectedBreeds(detectGroups(post.title, settings)))
    const mediaMatches = mediaBreeds.filter((breed) => articleBreeds.has(breed))
    const sourceMatches = sourceBreeds.filter((breed) => articleBreeds.has(breed))
    // A media caption/alt that names a different breed is trusted over its
    // source-post mapping: the same featured image is often reused on posts
    // about other birds. Only source titles can rescue media with no breed text.
    const authoritativeBreeds = mediaBreeds.length > 0 ? mediaBreeds : sourceBreeds
    const authoritativeMatches = mediaBreeds.length > 0 ? mediaMatches : sourceMatches
    const matches = authoritativeMatches
    const sourceRank = sourcePosts.reduce((best, post) => {
      return Math.max(best, rankedById.get(post.id)?.score ?? 0)
    }, 0)
    const bestCategoryOverlap = sourcePosts.reduce((best, post) => {
      return Math.max(best, overlapCount(profile.categories, post.categories ?? []))
    }, 0)
    const bestSource = sourcePosts
      .map((post) => {
        const sourceMatchesBreed = detectedBreeds(detectGroups(post.title, settings))
          .some((breed) => articleBreeds.has(breed))
        return {
          post,
          sourceMatchesBreed,
          rank: rankedById.get(post.id),
        }
      })
      .sort((a, b) => {
        if (a.sourceMatchesBreed !== b.sourceMatchesBreed) return a.sourceMatchesBreed ? -1 : 1
        return (b.rank?.score ?? 0) - (a.rank?.score ?? 0)
      })[0]

    let score = 0
    let match: ImageCandidate['match'] = 'generic'
    const matchedBreed = matches[0]

    if (authoritativeBreeds.length > 0) {
      if (matches.length === 0) continue
      score += 80
      match = 'breed'
    } else if (articleBreeds.size > 0) {
      if (!settings.imageFallback) continue
      score += 8
      match = 'generic'
    } else {
      score += 22
      match = sourcePosts.length > 0 ? 'related' : 'generic'
    }

    if (sourcePosts.length > 0) {
      score += 3 * Math.min(bestCategoryOverlap, 2)
      score += Math.min(15, sourceRank * 0.4)
      if (bestSource?.rank !== undefined) {
        score += 2
      }
    }
    if (mediaItem.alt_text.trim() !== '') score += 2
    if (/(?:观赏鸡)/u.test(text)) score += 2
    if (/(?:种蛋|孵化|照蛋|翻蛋|出雏)/u.test(text) && !isHatching) score -= 35
    if (/(?:种蛋|蛋)/u.test(text) && !isHatching) score -= 4

    const width = mediaItem.media_details?.width ?? 0
    const height = mediaItem.media_details?.height ?? 0
    if (width >= 600) score += 2
    if (width >= 1000) score += 1
    if (height > 0) {
      const ratio = width / height
      if (ratio >= 1.2 && ratio <= 2.2) score += 2
    }
    if (width > 0 && height > 0 && width <= 400 && height <= 400) score -= 8
    if (width <= 512 && height <= 512 && Math.abs(width - height) <= 16) score -= 5
    if (String(mediaItem.source_url ?? '').toLowerCase().includes('cropped-')) score -= 8
    if (sourcePosts.some((post) => plainText(post.title) === '')) score -= 5

    if (score <= 0) continue
    if (sourcePosts.length === 0 && mediaBreeds.length === 0 && !/(?:观赏鸡)/u.test(text)) continue

    candidates.push({
      media: mediaItem,
      sourcePosts,
      mediaText: plainText(text),
      mediaBreeds,
      sourceBreeds,
      sourcePostsBreeds,
      directGeneric: mediaBreeds.length === 0 && sourceBreeds.length === 0,
      score,
      ...(matchedBreed === undefined ? {} : { matchedBreed }),
      match,
      ...(bestSource === undefined ? {} : { sourcePostId: bestSource.post.id, sourcePostTitle: bestSource.post.title }),
    })
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const widthDiff = (b.media.media_details?.width ?? 0) - (a.media.media_details?.width ?? 0)
    if (widthDiff !== 0) return widthDiff
    return b.media.id - a.media.id
  })

  const winner = candidates[0]
  if (winner === undefined) return undefined
  const dimensions = imageDimensions(winner.media)
  const alt = winner.media.alt_text.trim() !== ''
    ? plainText(winner.media.alt_text)
    : winner.matchedBreed !== undefined
      ? `${winner.matchedBreed}观赏鸡图片`
      : settings.defaultImageAlt

  return {
    mediaId: winner.media.id,
    url: pickImageUrl(winner.media),
    alt,
    ...dimensions,
    ...(winner.sourcePostId === undefined ? {} : { sourcePostId: winner.sourcePostId }),
    ...(winner.sourcePostTitle === undefined ? {} : { sourcePostTitle: winner.sourcePostTitle }),
    ...(winner.matchedBreed === undefined ? {} : { matchedBreed: winner.matchedBreed }),
    match: winner.match,
    score: winner.score,
  }
}

/** Convert the selected media's URL into a stable, comparable key. */
export function imageUrlKey(value: string, baseUrl?: string): string {
  return linkKey(value, baseUrl)
}

/** Prefix a chosen image's URL for a direct comparison in tests or reports. */
export function mediaImageUrl(media: WpMedia): string {
  return pickImageUrl(media)
}

/** Extract the plain text of a post title from a REST response. */
export function postTitle(post: { title: { raw?: string; rendered?: string } }): string {
  return plainText(post.title.raw ?? post.title.rendered ?? '')
}

/** Convert REST posts into the smaller automation shape. */
export function toAutomationPosts(
  posts: ReadonlyArray<{
    id: number
    title: { raw?: string; rendered?: string }
    link: string
    categories?: number[]
    featured_media?: number
    date?: string | null
    status?: string
  }>,
): AutomationPost[] {
  return posts.map((post) => ({
    id: post.id,
    title: postTitle(post),
    htmlTitle: post.title.raw ?? post.title.rendered ?? '',
    link: post.link,
    categories: post.categories ?? [],
    featuredMedia: Number(post.featured_media ?? 0),
    ...(post.date ? { date: post.date } : {}),
    ...(post.status ? { status: post.status } : {}),
  }))
}

/** Convert a Post title or article title to the plain string used by prompts and links. */
export function plainTitle(value: unknown): string {
  return plainText(typeof value === 'string' ? value : String(value ?? ''))
}

/** A compact description used in dry runs and warnings. */
export function describeLinks(links: readonly InternalLink[]): string {
  if (links.length === 0) return 'none'
  return links.map((link) => `${link.inlined ? 'inline' : 'related'}: ${link.title}`).join('; ')
}

/** True when the body already contains an image. */
export function containsImage(html: string): boolean {
  return /<img\b/i.test(html)
}

/** Find the first `wp-image-<id>` or `data-id` image ID in an article. */
export function firstBodyImageId(html: string): number | undefined {
  const img = /<img\b[^>]*>/gi
  let match: RegExpExecArray | null
  while ((match = img.exec(html)) !== null) {
    const tag = match[0]
    const classMatch = /\bwp-image-(\d+)\b/i.exec(tag)
    const dataMatch = /\bdata-id\s*=\s*["']?(\d+)/i.exec(tag)
    const id = Number.parseInt(classMatch?.[1] ?? dataMatch?.[1] ?? '', 10)
    if (Number.isInteger(id) && id > 0) return id
  }
  return undefined
}

/** Insert an image after the first paragraph, or at the top when there is none. */
export function insertInlineImage(
  html: string,
  choice: Pick<ImageChoice, 'mediaId' | 'url' | 'alt' | 'width' | 'height'>,
): string {
  const attrs = [
    `src="${escapeHtmlAttribute(choice.url)}"`,
    `alt="${escapeHtmlAttribute(choice.alt)}"`,
    `class="wp-image-${choice.mediaId}"`,
    choice.width !== undefined ? `width="${choice.width}"` : '',
    choice.height !== undefined ? `height="${choice.height}"` : '',
    'decoding="async"',
    'loading="lazy"',
  ].filter(Boolean).join(' ')
  const figure = `<figure class="wp-block-image size-large"><img ${attrs} /></figure>`
  const paragraph = /<\/p\s*>/i.exec(html)
  if (paragraph !== null) {
    const at = paragraph.index + paragraph[0].length
    return `${html.slice(0, at)}\n${figure}${html.slice(at)}`
  }
  const heading = /<\/h[1-6]\s*>/i.exec(html)
  if (heading !== null) {
    const at = heading.index + heading[0].length
    return `${html.slice(0, at)}\n${figure}${html.slice(at)}`
  }
  return `${figure}\n${html}`
}
