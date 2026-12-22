/**
 * Multi-site publishing runtime.
 *
 * The runtime owns site selection, credentials (by reference only), adapter
 * construction, draft defaults, idempotency and error context. Tool handlers
 * stay thin and expose one unified `siteId` selector.
 */
import type { Context } from '@deepseek-ai/cordis';
import { type ArticleId, type ArticleInput, type ArticleMedia, type ArticleStatus, type TaxonomyRef } from './article.js';
import { type AutoPublishResult } from './auto-publish.js';
import { type SiteConfig } from './sites.js';
import type { Settings } from './config.js';
import type { SiteAdapterKind, SiteConnectionInfo, SiteSearchResult } from './adapters/types.js';
export interface SiteDescriptorOutput {
    siteId: string;
    adapter: SiteAdapterKind;
    label?: string;
    default: boolean;
    enabled: boolean;
}
export interface RuntimeConnectionResult extends SiteConnectionInfo {
    availableSites: SiteDescriptorOutput[];
}
export interface CreateArticleResult {
    id: ArticleId;
    status: string;
    title: string;
    link?: string;
    editLink?: string;
    siteId: string;
    adapter: SiteAdapterKind;
    deduplicated?: boolean;
    warnings?: string[];
}
export interface SearchContentResult extends SiteSearchResult {
    siteId: string;
    query: string;
}
export interface AutoPublishRequest {
    title?: string;
    content?: string;
    contentFormat?: 'markdown' | 'html';
    postId?: ArticleId;
    status?: ArticleStatus;
    slug?: string;
    excerpt?: string;
    categories?: TaxonomyRef[];
    tags?: TaxonomyRef[];
    featuredMedia?: ArticleMedia | ArticleId;
    autoInternalLinks?: boolean;
    maxInternalLinks?: number;
    autoImage?: boolean;
    externalImage?: boolean;
    insertInlineImage?: boolean;
    setFeaturedImage?: boolean;
    dryRun?: boolean;
}
export interface AutoPublishRuntimeResult extends Omit<AutoPublishResult, 'id'> {
    id?: ArticleId;
    siteId: string;
    adapter: SiteAdapterKind;
    deduplicated?: boolean;
}
export declare class PublisherRuntime {
    private readonly ctx;
    private readonly settings;
    private readonly resolver;
    private readonly store?;
    private readonly inflight;
    constructor(ctx: Context, settings: Settings);
    siteDescriptors(): SiteDescriptorOutput[];
    resolveSite(siteId?: string): SiteConfig;
    private siteDefaultStatus;
    private withSiteContext;
    private buildAdapter;
    private buildWordPressAdapter;
    private buildRestAdapter;
    testConnection(siteId?: string, signal?: AbortSignal): Promise<RuntimeConnectionResult>;
    publish(siteId: string | undefined, input: ArticleInput, signal?: AbortSignal): Promise<CreateArticleResult>;
    private publishInternal;
    private createWithAdapter;
    private assertRecordKind;
    private replayPublish;
    private markBasicDeduplicated;
    private remember;
    search(siteId: string | undefined, query: string, limit: number, signal?: AbortSignal): Promise<SearchContentResult>;
    autoPublish(siteId: string | undefined, request: AutoPublishRequest, signal?: AbortSignal): Promise<AutoPublishRuntimeResult>;
    private autoPublishWithSite;
    private runAutoCreate;
    private runWordPressAuto;
    private toWordPressAutoArgs;
    private runGenericAutoCreate;
    private runAutoUpdate;
    private runGenericAutoUpdate;
    private replayAuto;
    private markAutoDeduplicated;
}
