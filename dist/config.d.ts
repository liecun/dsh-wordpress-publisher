/**
 * Plugin configuration normalization. This is intentionally strict: a typo in
 * a publishing option must fail at load time instead of changing behavior in a
 * scheduled job silently.
 */
import type { AutoPublishConfig } from './auto-publish.js';
import { type BreedDefinition, type TopicGroupDefinition } from './automation.js';
import { type ArticleStatus } from './article.js';
import { type SiteConfig } from './sites.js';
export type PublishStatus = ArticleStatus;
export interface IdempotencyConfig {
    /** Defaults to true. */
    enabled?: boolean;
    /** Ledger file. Defaults to $DSH_HOME/wordpress-publisher/idempotency.json. */
    file?: string;
    /** Maximum retained receipts. Defaults to 1000. */
    maxRecords?: number;
}
export interface Config {
    /** WordPress site root, such as https://example.com (subdirectory installs are supported). Falls back to the WP_BASE_URL credential ref or environment variable. */
    baseUrl?: string;
    /** WordPress username used for the application password. Falls back to the WP_USERNAME credential ref or environment variable. */
    username?: string;
    /** Environment variable holding the WordPress application password. Defaults to WP_APP_PASSWORD. */
    applicationPasswordEnv?: string;
    /** Post status used when a call omits status. Defaults to draft. */
    defaultStatus?: PublishStatus;
    /** REST request timeout in milliseconds. Defaults to 15000. */
    timeoutMs?: number;
    /** Multi-site entries. When present, legacy baseUrl/username are ignored. */
    sites?: SiteConfig[];
    /** Default site ID used when a tool call omits siteId. */
    defaultSiteId?: string;
    /** JSON site file. Defaults to $DSH_HOME/wordpress-publisher/sites.json when that file exists. */
    sitesFile?: string;
    /** Creation idempotency. Defaults to enabled with a DSH-private ledger file. */
    idempotency?: boolean | IdempotencyConfig;
    /** Automatically search the site and add internal links. Defaults to true. */
    autoInternalLinks?: boolean;
    /** Maximum number of new internal links (inline + related list). Defaults to 4. */
    maxInternalLinks?: number;
    /** Add a related-reading block for selected posts that had no safe inline anchor. Defaults to true. */
    relatedLinks?: boolean;
    /** Heading used for the related-reading block. Defaults to 相关阅读. */
    relatedSectionTitle?: string;
    /** Automatically choose an image from the site media library. Defaults to true. */
    autoImage?: boolean;
    /** Insert the chosen image into the body. Defaults to false because many themes already print the featured image. */
    insertInlineImage?: boolean;
    /** Set the chosen image as the featured image. Defaults to true. */
    setFeaturedImage?: boolean;
    /** Use a generic ornamental-chicken image when no breed-specific image exists. Defaults to true. */
    imageFallback?: boolean;
    /** Alt text used when the chosen media has none. Defaults to 观赏鸡图片. */
    defaultImageAlt?: string;
    /** Fetch and upload a licensed external ornamental-chicken image when the media library has no usable match. Defaults to true. */
    externalImages?: boolean;
    /** Minimum width in pixels for an external image. Defaults to 800. */
    externalImageMinWidth?: number;
    /** User-Agent used for Wikimedia Commons requests. Defaults to the package identifier. */
    externalImageUserAgent?: string;
    /** Minimum number of CJK characters in an ordinary inline anchor. Defaults to 2; raise it for fewer, longer anchors. */
    minAnchorLength?: number;
    /** Maximum number of published posts scanned for related links and image sources. Defaults to 300. */
    searchMaxPosts?: number;
    /** Maximum number of media-library images scanned. Defaults to 300. */
    searchMaxMedia?: number;
    /** Fill an empty alt text on a selected media item. Defaults to true. */
    updateMediaAlt?: boolean;
    /** Ornamental-chicken topic groups. Defaults to the built-in taxonomy. */
    topicGroups?: TopicGroupDefinition[];
    /** Chicken breeds, aliases and optional external-image search terms. Defaults to the built-in list. */
    breeds?: BreedDefinition[];
    /** Post IDs that must never be used as internal-link targets. */
    excludePostIds?: number[];
    /** Media IDs that must never be auto-selected. */
    excludeImageIds?: number[];
    /** Register the embedded wordpress-auto-publish skill. Defaults to true. */
    registerSkill?: boolean;
}
export interface Settings {
    baseUrl?: string;
    username?: string;
    applicationPasswordEnv: string;
    defaultStatus: PublishStatus;
    timeoutMs: number;
    sites: SiteConfig[];
    defaultSiteId?: string;
    idempotency: {
        enabled: boolean;
        file: string;
        maxRecords: number;
    };
    auto: AutoPublishConfig;
    registerSkill: boolean;
}
export declare function normalizeConfig(config: Config): Settings;
