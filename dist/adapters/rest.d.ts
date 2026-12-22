/**
 * Generic REST adapter.
 *
 * Contract (all paths are relative to baseUrl and configurable):
 *   POST   {create}          create, body is the unified Article payload
 *   PATCH  {update}          update, {id} is replaced with the article ID
 *   GET    {get}             read one article
 *   GET    {search}          list/search, query params default to q and limit
 *   GET    {health}          optional connection check
 *
 * Responses may be the article object directly or wrapped in `data`,
 * `article` or `post`. Search may return an array, `{ items }`, or
 * `{ posts, media, categories }`. The create request always carries an
 * `Idempotency-Key` header; adapters do not retry automatically.
 */
import { type Article, type ArticleId, type ArticleStatus } from '../article.js';
import type { RestPathsConfig } from '../sites.js';
import type { AdapterArticle, AdapterCapabilities, AdapterPublishOptions, AdapterPublishResult, SiteAdapter, SiteConnectionInfo, SiteSearchOptions, SiteSearchResult } from './types.js';
export interface RestAdapterOptions {
    siteId: string;
    label?: string;
    baseUrl: string;
    defaultStatus?: ArticleStatus;
    timeoutMs?: number;
    paths?: RestPathsConfig;
    updateMethod?: 'PUT' | 'PATCH' | 'POST';
    queryParam?: string;
    limitParam?: string;
    authHeaders?: Record<string, string>;
}
export declare class RestAdapter implements SiteAdapter {
    readonly siteId: string;
    readonly kind: "rest";
    readonly label?: string;
    readonly defaultStatus: ArticleStatus;
    readonly capabilities: AdapterCapabilities;
    readonly baseUrl: string;
    private readonly timeoutMs;
    private readonly paths;
    private readonly updateMethod;
    private readonly queryParam;
    private readonly limitParam;
    private readonly authHeaders;
    constructor(options: RestAdapterOptions);
    private endpoint;
    private request;
    testConnection(signal?: AbortSignal): Promise<SiteConnectionInfo>;
    publish(article: Article, options?: AdapterPublishOptions): Promise<AdapterPublishResult>;
    update(id: ArticleId, article: Article, options?: AdapterPublishOptions): Promise<AdapterPublishResult>;
    get(id: ArticleId, signal?: AbortSignal): Promise<AdapterArticle>;
    search(options?: SiteSearchOptions): Promise<SiteSearchResult>;
}
export declare function buildBasicAuthHeader(username: string, password: string): string;
export declare function restAuthHeadersFromSite(auth: {
    type?: 'none' | 'bearer' | 'basic' | 'header';
    tokenEnv?: string;
    headerName?: string;
    prefix?: string;
} | undefined, resolved: {
    token?: string;
    username?: string;
    password?: string;
}): Record<string, string>;
