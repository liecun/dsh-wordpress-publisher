/** Contracts shared by all site adapters. */
import type { Article, ArticleId, ArticleMedia, ArticleStatus, TaxonomyRef } from '../article.js';
export type SiteAdapterKind = 'wordpress' | 'rest' | 'static-git';
export interface AdapterCapabilities {
    publish: boolean;
    update: boolean;
    search: boolean;
    mediaLibrary: boolean;
    automaticInternalLinks: boolean;
    draftStatus: boolean;
}
export interface AdapterPublishOptions {
    idempotencyKey?: string;
    signal?: AbortSignal;
}
export interface AdapterPublishResult {
    id: ArticleId;
    status: string;
    title: string;
    link?: string;
    editLink?: string;
}
export interface AdapterArticle {
    id: ArticleId;
    title: string;
    /** Missing when the target does not return a readable body. */
    content?: string;
    excerpt?: string;
    slug?: string;
    status: string;
    link?: string;
    editLink?: string;
    categories?: TaxonomyRef[];
    tags?: TaxonomyRef[];
    featuredMedia?: ArticleMedia;
}
export interface SiteConnectionInfo {
    connected: boolean;
    siteId: string;
    adapter: SiteAdapterKind;
    label?: string;
    siteUrl?: string;
    writable: boolean;
    message?: string;
    user?: {
        id: ArticleId;
        username?: string;
        displayName?: string;
        slug?: string;
    };
}
export interface SiteSearchPost {
    id: ArticleId;
    title: string;
    link: string;
    categories: TaxonomyRef[];
    featuredMedia?: ArticleId;
    date?: string;
    status?: string;
}
export interface SiteSearchMedia {
    id: ArticleId;
    title: string;
    url: string;
    alt: string;
}
export interface SiteSearchCategory {
    id: TaxonomyRef;
    name: string;
    count: number;
}
export interface SiteSearchResult {
    posts: SiteSearchPost[];
    media: SiteSearchMedia[];
    categories: SiteSearchCategory[];
}
export interface SiteSearchOptions {
    query?: string;
    limit?: number;
    signal?: AbortSignal;
}
export interface SiteAdapter {
    readonly siteId: string;
    readonly kind: SiteAdapterKind;
    readonly label?: string;
    readonly defaultStatus: ArticleStatus;
    readonly capabilities: AdapterCapabilities;
    testConnection(signal?: AbortSignal): Promise<SiteConnectionInfo>;
    publish(article: Article, options?: AdapterPublishOptions): Promise<AdapterPublishResult>;
    update(id: ArticleId, article: Article, options?: AdapterPublishOptions): Promise<AdapterPublishResult>;
    get(id: ArticleId, signal?: AbortSignal): Promise<AdapterArticle>;
    search?(options: SiteSearchOptions): Promise<SiteSearchResult>;
}
