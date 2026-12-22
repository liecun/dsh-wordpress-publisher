/**
 * High-level WordPress auto publishing: scan the site, rank related posts,
 * inject internal links and choose a matching ornamental-chicken image.
 */
import { collectLinkHrefs, titleKey, type ArticleProfile, type AutomationPost, type AutomationSettings, type BreedDefinition, type ImageChoice, type InternalLink, type RankedPost, type TopicGroupDefinition } from './automation.js';
import { DshWpPublisher, type WpMedia } from './adapters/wordpress.js';
/** Post statuses exposed by the auto publisher. */
export type AutoPublishStatus = 'draft' | 'publish' | 'pending' | 'private';
/** Resolved plugin settings used by the auto publisher. */
export interface AutoPublishConfig {
    baseUrl: string;
    defaultStatus: AutoPublishStatus;
    autoInternalLinks: boolean;
    maxInternalLinks: number;
    relatedLinks: boolean;
    relatedSectionTitle: string;
    autoImage: boolean;
    insertInlineImage: boolean;
    setFeaturedImage: boolean;
    imageFallback: boolean;
    defaultImageAlt: string;
    externalImages: boolean;
    externalImageMinWidth: number;
    externalImageUserAgent: string;
    minAnchorLength: number;
    searchMaxPosts: number;
    searchMaxMedia: number;
    updateMediaAlt: boolean;
    topicGroups?: readonly TopicGroupDefinition[];
    breeds?: readonly BreedDefinition[];
    excludePostIds?: readonly number[];
    excludeMediaIds?: readonly number[];
}
/** Arguments accepted by the `wordpress_auto_publish_post` tool. */
export interface AutoPublishArgs {
    title?: string;
    content?: string;
    contentFormat?: 'markdown' | 'html';
    postId?: number;
    status?: AutoPublishStatus;
    slug?: string;
    excerpt?: string;
    categories?: number[];
    tags?: number[];
    featuredMedia?: number;
    autoInternalLinks?: boolean;
    maxInternalLinks?: number;
    autoImage?: boolean;
    externalImage?: boolean;
    insertInlineImage?: boolean;
    setFeaturedImage?: boolean;
    dryRun?: boolean;
}
/** Image details returned by the auto publisher. */
export interface AutoImageResult extends ImageChoice {
    inlineInserted: boolean;
    featuredSet: boolean;
    altUpdated: boolean;
}
/** Search diagnostics returned alongside the publish result. */
export interface AutoSearchResult {
    postsScanned: number;
    mediaScanned: number;
    relatedPosts: number;
    topics: string[];
    breeds: string[];
}
/** Canonical output of the auto publisher. */
export interface AutoPublishResult {
    applied: boolean;
    dryRun: boolean;
    operation: 'create' | 'update';
    id?: number;
    status: string;
    title: string;
    link?: string;
    editLink?: string;
    internalLinks: InternalLink[];
    image?: AutoImageResult;
    search: AutoSearchResult;
    warnings: string[];
}
declare function imageTitle(media: WpMedia): string;
/**
 * Create or update a post, automatically adding internal links and an image.
 * Site media is preferred; licensed Wikimedia Commons images can be fetched
 * and uploaded as a fallback when external images are enabled.
 */
export declare function autoPublishPost(publisher: DshWpPublisher, config: AutoPublishConfig, args: AutoPublishArgs, signal?: AbortSignal): Promise<AutoPublishResult>;
/** Exposed for tests and library consumers that want to inspect ranking without publishing. */
export interface RankInput {
    title: string;
    html: string;
    categories?: number[];
    posts: readonly AutomationPost[];
    settings: AutomationSettings;
    existingUrls?: Iterable<string>;
    baseUrl?: string;
    excludePostIds?: Iterable<number>;
}
/** Build a profile and rank posts without touching WordPress. */
export declare function rankForArticle(input: RankInput): {
    profile: ArticleProfile;
    ranked: RankedPost[];
};
/** Images can be selected without attaching them to a post. */
export declare function chooseImageForArticle(input: {
    profile: ArticleProfile;
    posts: readonly AutomationPost[];
    ranked: readonly RankedPost[];
    media: readonly WpMedia[];
    settings: AutomationSettings;
    siteIconId?: number;
    excludeMediaIds?: Iterable<number>;
}): ImageChoice | undefined;
/** Keep a couple of pure helpers reachable for callers importing this module. */
export declare const automationInternals: {
    collectLinkHrefs: typeof collectLinkHrefs;
    imageTitle: typeof imageTitle;
    titleKey: typeof titleKey;
};
export {};
