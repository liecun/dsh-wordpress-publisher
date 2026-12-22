/**
 * Content analysis for the WordPress auto publisher.
 *
 * Everything in this module is deterministic and side-effect free: it scores
 * existing site posts, chooses natural anchor text, injects internal links and
 * picks an image from the site's own media library. Network access stays in
 * `index.ts`, `auto-publish.ts` and `external-images.ts`.
 */
import type { WpMedia } from './adapters/wordpress.js';
/** A configurable topic group used both for related-post search and anchors. */
export interface TopicGroupDefinition {
    id: string;
    label?: string;
    keywords: string[];
    /** Relative importance when scoring a site post. Defaults to 1. */
    weight?: number;
}
/** A chicken breed (or other named subject) with aliases seen in titles and alt text. */
export interface BreedDefinition {
    name: string;
    aliases: string[];
    /**
     * Optional search terms for licensed external-image providers. Use
     * distinctive breed names (for example "Sebright chicken") rather than
     * generic terms such as "chicken". When omitted, the name and aliases are
     * used as a best-effort fallback.
     */
    searchTerms?: string[];
}
/** Settings that drive the automatic search, link and image pipeline. */
export interface AutomationSettings {
    topicGroups: readonly TopicGroupDefinition[];
    breeds: readonly BreedDefinition[];
    relatedLinks: boolean;
    relatedSectionTitle: string;
    imageFallback: boolean;
    defaultImageAlt: string;
    minAnchorLength: number;
}
/** A post as returned by the REST API, reduced to the fields automation needs. */
export interface AutomationPost {
    id: number;
    title: string;
    htmlTitle?: string;
    link: string;
    categories: number[];
    featuredMedia: number;
    date?: string;
    status?: string;
}
/** A published post after relevance scoring. */
export interface RankedPost extends AutomationPost {
    score: number;
    primaryGroup: string;
    contributions: Array<{
        key: string;
        value: number;
    }>;
    matchedGroups: string[];
    matchedBreeds: string[];
    titleGroups: Record<string, string[]>;
}
/** Article-side detections, grouped by where the phrase was found. */
export interface ArticleProfile {
    title: string;
    htmlTitle: string;
    text: string;
    headingText: string;
    categories: number[];
    titleGroups: Record<string, string[]>;
    headingGroups: Record<string, string[]>;
    bodyGroups: Record<string, string[]>;
    groups: Record<string, string[]>;
    breeds: string[];
    titleBreeds: string[];
    primaryBreed?: string;
    headings: string[];
}
/** An internal link chosen (or proposed) for the article. */
export interface InternalLink {
    postId: number;
    title: string;
    url: string;
    anchor?: string;
    inlined: boolean;
}
/** Result of applying internal links to a body. */
export interface ApplyLinksResult {
    html: string;
    links: InternalLink[];
    warnings: string[];
}
/** Attribution details for an image fetched from a licensed external source. */
export interface ExternalImageAttribution {
    /** Display name of the source, for example "Wikimedia Commons". */
    provider: string;
    /** Public file page used for attribution and license verification. */
    sourcePageUrl: string;
    /** Author or attribution line, when the source provides one. */
    author?: string;
    /** Short license name, for example "CC BY-SA 4.0" or "CC0". */
    licenseName: string;
    /** License deed or summary URL, when available. */
    licenseUrl?: string;
    /** Whether the license requires attribution. */
    attributionRequired: boolean;
}
/** An image selected from the site's media library or a licensed external source. */
export interface ImageChoice {
    mediaId: number;
    url: string;
    alt: string;
    width?: number;
    height?: number;
    sourcePostId?: number;
    sourcePostTitle?: string;
    matchedBreed?: string;
    match: 'breed' | 'related' | 'generic' | 'manual';
    score: number;
    external?: ExternalImageAttribution;
}
/** Default ornamental-chicken topic groups. Configure `topicGroups` to replace them. */
export declare const DEFAULT_TOPIC_GROUPS: readonly TopicGroupDefinition[];
/** Common ornamental-chicken breed names and aliases. Configure `breeds` to replace them. */
export declare const DEFAULT_BREEDS: readonly BreedDefinition[];
export declare const DEFAULT_AUTOMATION_SETTINGS: AutomationSettings;
/** Decode the HTML entities that commonly appear in WordPress titles and content. */
export declare function decodeHtmlEntities(value: string): string;
/** Strip markup and decoding entities into readable plain text. */
export declare function plainText(value: string): string;
/** Escape text for an HTML text node. */
export declare function escapeHtmlText(value: string): string;
/** Escape text for a double-quoted HTML attribute. */
export declare function escapeHtmlAttribute(value: string): string;
/**
 * Normalize a title or URL for deduplication. Unlike `plainText`, this drops
 * punctuation and spacing so near-identical Chinese titles compare equal.
 */
export declare function titleKey(value: string): string;
/** Approximate the number of meaningful characters in an anchor. */
export declare function anchorLength(value: string): number;
/** Return headlines in document order. */
export declare function extractHeadings(html: string): string[];
/**
 * Match configured topic groups and breeds. Each matched phrase is returned
 * verbatim so the anchor selector can reuse the same wording as the article.
 */
export declare function detectGroups(rawText: string, settings: Pick<AutomationSettings, 'topicGroups' | 'breeds'>): Record<string, string[]>;
/** Build the article-side profile used by ranking and anchor selection. */
export declare function buildArticleProfile(input: {
    title: string;
    html: string;
    categories?: number[];
}, settings: AutomationSettings): ArticleProfile;
/** Canonical form for comparing links already present in the body. */
export declare function linkKey(value: string, baseUrl?: string): string;
/** Extract href values from anchors in body HTML. */
export declare function collectLinkHrefs(html: string): string[];
/**
 * Rank published site posts against an article. A target that is explicitly
 * about a different chicken breed is skipped instead of being linked from an
 * unrelated article. This is what keeps automated links from drifting.
 */
export declare function rankRelatedPosts(profile: ArticleProfile, posts: readonly AutomationPost[], options: {
    settings: AutomationSettings;
    existingUrls?: Iterable<string>;
    baseUrl?: string;
    excludePostIds?: Iterable<number>;
}): RankedPost[];
/**
 * Produce a diversity-aware order for internal links. Pure relevance alone
 * picks several near-identical hatching articles; slight penalties for
 * repeated title phrases and repeated primary topics keep the block useful.
 */
export declare function orderByDiversity(ranked: readonly RankedPost[]): RankedPost[];
/**
 * Insert one anchor at its first safe occurrence. Returns null when the anchor
 * only appears in headings, links, code, tables or other protected markup.
 */
export declare function insertAnchor(html: string, anchor: string, href: string, title?: string): string | null;
/** Replace an older generated related-reading block, if present. */
export declare function stripAutoRelatedSection(html: string): string;
/** Remove the generated external-image credit block, if present. */
export declare function stripAutoImageCredit(html: string): string;
/**
 * Add or replace the generated credit block for an externally sourced image.
 * The block goes immediately before the generated related-reading section when
 * one is present, otherwise at the end of the article.
 */
export declare function appendAutoImageCredit(html: string, creditHtml: string): string;
/**
 * Add contextual internal links, then a related-reading block for chosen posts
 * whose anchor did not occur in a safe text position.
 */
export declare function applyInternalLinks(input: {
    html: string;
    profile: ArticleProfile;
    ranked: readonly RankedPost[];
    settings: AutomationSettings;
    maxLinks: number;
    baseUrl?: string;
}): ApplyLinksResult;
/**
 * Select an image from the site's own media library. Images are disqualified
 * when their caption/alt or source post names another breed; a generic image is
 * allowed only when `imageFallback` is on.
 */
export declare function selectImage(input: {
    profile: ArticleProfile;
    posts: readonly AutomationPost[];
    ranked: readonly RankedPost[];
    media: readonly WpMedia[];
    siteIconId?: number;
    settings: AutomationSettings;
    excludeMediaIds?: Iterable<number>;
    articleIsAboutHatching?: boolean;
}): ImageChoice | undefined;
/** Convert the selected media's URL into a stable, comparable key. */
export declare function imageUrlKey(value: string, baseUrl?: string): string;
/** Prefix a chosen image's URL for a direct comparison in tests or reports. */
export declare function mediaImageUrl(media: WpMedia): string;
/** Extract the plain text of a post title from a REST response. */
export declare function postTitle(post: {
    title: {
        raw?: string;
        rendered?: string;
    };
}): string;
/** Convert REST posts into the smaller automation shape. */
export declare function toAutomationPosts(posts: ReadonlyArray<{
    id: number;
    title: {
        raw?: string;
        rendered?: string;
    };
    link: string;
    categories?: number[];
    featured_media?: number;
    date?: string | null;
    status?: string;
}>): AutomationPost[];
/** Convert a Post title or article title to the plain string used by prompts and links. */
export declare function plainTitle(value: unknown): string;
/** A compact description used in dry runs and warnings. */
export declare function describeLinks(links: readonly InternalLink[]): string;
/** True when the body already contains an image. */
export declare function containsImage(html: string): boolean;
/** Find the first `wp-image-<id>` or `data-id` image ID in an article. */
export declare function firstBodyImageId(html: string): number | undefined;
/** Insert an image after the first paragraph, or at the top when there is none. */
export declare function insertInlineImage(html: string, choice: Pick<ImageChoice, 'mediaId' | 'url' | 'alt' | 'width' | 'height'>): string;
