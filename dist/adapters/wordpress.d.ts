/**
 * WordPress REST client and SiteAdapter.
 *
 * This is the original WordPress publishing logic, extracted from the plugin
 * entry point. The low-level client keeps its public exports for existing
 * library consumers; WordPressAdapter adapts it to the shared SiteAdapter
 * contract used by the multi-site runtime.
 */
import { type Article, type ArticleId, type ArticleStatus, type TaxonomyRef } from '../article.js';
import { PublisherError, type PublisherErrorOptions } from '../errors.js';
import { normalizeBaseUrl } from '../url.js';
import type { AdapterArticle, AdapterCapabilities, AdapterPublishOptions, AdapterPublishResult, SiteAdapter, SiteConnectionInfo, SiteSearchOptions, SiteSearchResult } from './types.js';
export { normalizeBaseUrl };
/** WordPress 支持的文章状态 */
export type WpPostStatus = 'draft' | 'publish' | 'pending' | 'private' | 'future' | 'trash' | 'inherit';
type QueryParams = Record<string, string | number | boolean | undefined>;
/** 插件配置 */
export interface DshWpPublisherConfig {
    /** WordPress 站点地址，例如 https://example.com（支持子目录安装） */
    baseUrl: string;
    /** WordPress 用户名 */
    username: string;
    /** 存放 Application Password 的环境变量名，例如 WP_APP_PASSWORD */
    applicationPasswordEnv: string;
    /** 直接提供的 Application Password；由宿主解析凭据后传入，优先于环境变量 */
    applicationPassword?: string;
    /** 默认文章状态，缺省 draft */
    defaultStatus?: WpPostStatus;
    /** 请求超时时间（毫秒），缺省 15000 */
    timeoutMs?: number;
}
/** 创建草稿 / 文章的选项 */
export interface CreateDraftOptions {
    /** 文章标题 */
    title: string;
    /** 文章内容（HTML），缺省为空字符串 */
    content?: string;
    /** 摘要 / 导语 */
    excerpt?: string;
    /** 文章别名（slug），缺省由 WordPress 根据标题自动生成 */
    slug?: string;
    /** 分类 ID 列表 */
    categories?: number[];
    /** 标签 ID 列表 */
    tags?: number[];
    /** 文章状态，createDraft 缺省为 draft */
    status?: WpPostStatus;
    /** 自定义字段 */
    meta?: Record<string, unknown>;
    /** 特色图片（媒体库附件 ID） */
    featuredMedia?: number;
    /** 响应上下文：view 只读字段，edit 额外返回 raw 字段 */
    context?: 'view' | 'edit';
    /** 可选取消信号；由宿主工具转发，用于及时结束请求 */
    signal?: AbortSignal;
}
/** 更新文章的选项 */
export interface UpdatePostOptions {
    title?: string;
    content?: string;
    excerpt?: string;
    slug?: string;
    categories?: number[];
    tags?: number[];
    status?: WpPostStatus;
    meta?: Record<string, unknown>;
    featuredMedia?: number;
    /** 可选取消信号；由宿主工具转发，用于及时结束请求 */
    signal?: AbortSignal;
}
/** 分页查询文章的选项 */
export interface ListPostsOptions {
    perPage?: number;
    page?: number;
    status?: WpPostStatus | 'any';
    search?: string;
    categories?: number[];
    orderby?: 'date' | 'id' | 'title' | 'modified' | 'relevance';
    order?: 'asc' | 'desc';
    /** 只请求这些字段，适合扫描大量文章标题时减小响应体。 */
    fields?: string[];
    /** 可选取消信号；由宿主工具转发，用于及时结束请求 */
    signal?: AbortSignal;
}
/** 分页查询结果 */
export interface ListPostsResult {
    posts: WpPost[];
    total: number;
    totalPages: number;
}
/** WordPress 媒体对象（常用字段） */
export interface WpMedia {
    id: number;
    title: {
        rendered: string;
        raw?: string;
    };
    alt_text: string;
    caption: {
        rendered: string;
        raw?: string;
    };
    description: {
        rendered: string;
        raw?: string;
    };
    media_type: string;
    mime_type: string;
    source_url: string;
    post: number | null;
    media_details: {
        width?: number;
        height?: number;
        sizes?: Record<string, {
            source_url?: string;
            width?: number;
            height?: number;
        }>;
    };
}
/** 分页查询媒体的选项 */
export interface ListMediaOptions {
    perPage?: number;
    page?: number;
    search?: string;
    mediaType?: 'image' | 'video' | 'audio' | 'file' | 'application';
    orderby?: 'date' | 'id' | 'title' | 'modified';
    order?: 'asc' | 'desc';
    fields?: string[];
    signal?: AbortSignal;
}
/** 分页查询媒体的结果 */
export interface ListMediaResult {
    media: WpMedia[];
    total: number;
    totalPages: number;
}
/** 上传新媒体的选项（仅用于自动配图下载后的媒体入库）。 */
export interface UploadMediaOptions {
    /** 图片二进制数据 */
    data: Uint8Array;
    /** 文件名（建议 ASCII） */
    fileName: string;
    /** 图片 MIME 类型 */
    mimeType: string;
    /** 可选取消信号 */
    signal?: AbortSignal;
}
/** 更新媒体字段的选项。 */
export interface UpdateMediaOptions {
    altText?: string;
    title?: string;
    caption?: string;
    description?: string;
    signal?: AbortSignal;
}
/** 站点级只读信息（来自 /wp-json/） */
export interface WpSiteInfo {
    name?: string;
    description?: string;
    url?: string;
    siteIcon?: number;
}
/** WordPress 分类对象 */
export interface WpCategory {
    id: number;
    count: number;
    description?: string;
    link?: string;
    name: string;
    parent: number;
}
/** WordPress 返回的文章对象（常用字段） */
export interface WpPost {
    id: number;
    date: string | null;
    date_gmt: string | null;
    modified: string | null;
    slug: string;
    status: WpPostStatus;
    type: string;
    link: string;
    title: {
        rendered: string;
        raw?: string;
    };
    content: {
        rendered: string;
        raw?: string;
        protected?: boolean;
    };
    excerpt: {
        rendered: string;
        raw?: string;
        protected?: boolean;
    };
    author: number;
    featured_media: number;
    categories: number[];
    tags: number[];
    meta: Record<string, unknown>;
}
/** 插件基础错误。继承统一错误分类，旧类名保持可用。 */
export declare class DshWpError extends PublisherError {
    constructor(message: string, options?: PublisherErrorOptions);
}
/** 配置错误：参数缺失或不合法 */
export declare class DshWpConfigError extends DshWpError {
    constructor(message: string);
}
/** WordPress API 返回的错误 */
export declare class DshWpApiError extends DshWpError {
    readonly wpCode: string;
    readonly wpMessage: string;
    constructor(httpStatus: number, wpCode: string, wpMessage: string);
}
/** 请求超时错误 */
export declare class DshWpTimeoutError extends DshWpError {
    readonly timeoutMs: number;
    constructor(timeoutMs: number);
}
/** 从环境变量读取 Application Password，未设置时抛出配置错误 */
export declare function readApplicationPassword(envVar: string): string;
/** 生成 Basic Auth 的 Authorization 头 */
export declare function buildBasicAuthHeader(username: string, password: string): string;
/** 拼接 REST API 地址（自动去掉 path 前导斜杠） */
export declare function buildRestUrl(baseUrl: string, path: string): string;
/** 构造带查询参数的 URL，值为 undefined 的参数被跳过 */
export declare function buildUrlWithParams(baseUrl: string, path: string, params: QueryParams): string;
/** 解析 WordPress 错误响应体；无法识别时返回通用错误 */
export declare function parseWpErrorResponse(body: unknown): {
    code: string;
    message: string;
};
/** WordPress 发帖客户端：创建草稿、发布、更新与查询文章。 */
export declare class DshWpPublisher {
    private readonly baseUrl;
    private readonly username;
    private readonly applicationPasswordEnv;
    private readonly applicationPassword?;
    private readonly defaultStatus;
    private readonly timeoutMs;
    private cachedPassword?;
    constructor(config: DshWpPublisherConfig);
    /** 获取 Application Password（带缓存，避免重复读环境变量） */
    private getPassword;
    /**
     * 底层 REST 请求：自动附加 Basic Auth，通过 AbortController 超时控制，
     * 非 2xx 时解析 WordPress 错误并抛出 DshWpApiError。
     */
    private requestInternal;
    /** 简化的请求入口：只返回数据 */
    private request;
    /** 创建文章，状态取 options.status ?? 插件默认状态 */
    createPost(options: CreateDraftOptions): Promise<WpPost>;
    /** 创建草稿（状态缺省为 draft） */
    createDraft(options: CreateDraftOptions): Promise<WpPost>;
    /** 发布文章：将指定文章的 status 改为 publish */
    publish(postId: number, options?: {
        date?: string;
        signal?: AbortSignal;
    }): Promise<WpPost>;
    /** 更新文章 */
    updatePost(postId: number, changes: UpdatePostOptions): Promise<WpPost>;
    /** 查询单篇文章 */
    getPost(postId: number, context?: 'view' | 'edit', signal?: AbortSignal): Promise<WpPost>;
    /** 分页查询文章列表，同时返回总数与总页数 */
    listPosts(options?: ListPostsOptions): Promise<ListPostsResult>;
    /** 查询单篇媒体 */
    getMedia(mediaId: number, signal?: AbortSignal): Promise<WpMedia>;
    /** 更新媒体字段（alt、标题、说明、描述等）。 */
    updateMedia(mediaId: number, changes: UpdateMediaOptions, signal?: AbortSignal): Promise<WpMedia>;
    /**
     * 上传一张图片到媒体库。上传后调用 updateMedia 写入 alt、说明和来源信息。
     * 只接受 JPEG/PNG/WebP；文件名必须是单行 ASCII。
     */
    uploadMedia(options: UploadMediaOptions): Promise<WpMedia>;
    /** 分页查询媒体库 */
    listMedia(options?: ListMediaOptions): Promise<ListMediaResult>;
    /** 读取站点根信息；siteIcon 是 WordPress 站点图标媒体 ID，可用于避免把 logo 当文章配图。 */
    getSiteInfo(signal?: AbortSignal): Promise<WpSiteInfo>;
    /** 列出站点分类（包含空分类，便于创建文章时选择分类 ID）。 */
    listCategories(options?: {
        perPage?: number;
        page?: number;
        signal?: AbortSignal;
    }): Promise<WpCategory[]>;
    /** 验证凭据是否有效（对应 GET /wp/v2/users/me） */
    verifyAuth(signal?: AbortSignal): Promise<{
        id: number;
        name: string;
        slug: string;
    }>;
}
export declare function toWordPressId(value: TaxonomyRef | ArticleId, field: string, allowZero?: boolean): number;
export declare function toWordPressTaxonomyIds(values: TaxonomyRef[] | undefined, field: string): number[] | undefined;
export interface WordPressAdapterOptions {
    siteId: string;
    label?: string;
    publisher: DshWpPublisher;
    baseUrl: string;
    username: string;
    defaultStatus?: ArticleStatus;
}
/** Adapts the existing WordPress REST client to the shared SiteAdapter contract. */
export declare class WordPressAdapter implements SiteAdapter {
    readonly siteId: string;
    readonly kind: "wordpress";
    readonly label?: string;
    readonly defaultStatus: ArticleStatus;
    readonly capabilities: AdapterCapabilities;
    readonly publisher: DshWpPublisher;
    readonly baseUrl: string;
    readonly username: string;
    constructor(options: WordPressAdapterOptions);
    testConnection(signal?: AbortSignal): Promise<SiteConnectionInfo>;
    publish(article: Article, options?: AdapterPublishOptions): Promise<AdapterPublishResult>;
    update(id: ArticleId, article: Article, options?: AdapterPublishOptions): Promise<AdapterPublishResult>;
    get(id: ArticleId, signal?: AbortSignal): Promise<AdapterArticle>;
    search(options?: SiteSearchOptions): Promise<SiteSearchResult>;
}
/** 根据配置创建 DshWpPublisher 实例，推荐使用本函数而不是直接 new。 */
export declare function createPublisher(config: DshWpPublisherConfig): DshWpPublisher;
export default createPublisher;
