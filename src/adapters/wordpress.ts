/**
 * WordPress REST client and SiteAdapter.
 *
 * This is the original WordPress publishing logic, extracted from the plugin
 * entry point. The low-level client keeps its public exports for existing
 * library consumers; WordPressAdapter adapts it to the shared SiteAdapter
 * contract used by the multi-site runtime.
 */

import {
  assertArticleStatus,
  resolveArticleStatus,
  type Article,
  type ArticleId,
  type ArticleMedia,
  type ArticleStatus,
  type TaxonomyRef,
} from '../article.js'
import { classifyHttpStatus, PublisherError, type PublisherErrorOptions } from '../errors.js'
import { normalizeBaseUrl } from '../url.js'
import type {
  AdapterArticle,
  AdapterCapabilities,
  AdapterPublishOptions,
  AdapterPublishResult,
  SiteAdapter,
  SiteConnectionInfo,
  SiteSearchOptions,
  SiteSearchResult,
} from './types.js'
import { plainText } from '../automation.js'

export { normalizeBaseUrl }

// ============================================================
// 1. 类型定义
// ============================================================

/** WordPress 支持的文章状态 */
export type WpPostStatus =
  | 'draft'
  | 'publish'
  | 'pending'
  | 'private'
  | 'future'
  | 'trash'
  | 'inherit';

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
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
  title: { rendered: string; raw?: string };
  alt_text: string;
  caption: { rendered: string; raw?: string };
  description: { rendered: string; raw?: string };
  media_type: string;
  mime_type: string;
  source_url: string;
  post: number | null;
  media_details: {
    width?: number;
    height?: number;
    sizes?: Record<string, { source_url?: string; width?: number; height?: number }>;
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
  data: Uint8Array
  /** 文件名（建议 ASCII） */
  fileName: string
  /** 图片 MIME 类型 */
  mimeType: string
  /** 可选取消信号 */
  signal?: AbortSignal
}

/** 更新媒体字段的选项。 */
export interface UpdateMediaOptions {
  altText?: string
  title?: string
  caption?: string
  description?: string
  signal?: AbortSignal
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
  title: { rendered: string; raw?: string };
  content: { rendered: string; raw?: string; protected?: boolean };
  excerpt: { rendered: string; raw?: string; protected?: boolean };
  author: number;
  featured_media: number;
  categories: number[];
  tags: number[];
  meta: Record<string, unknown>;
}

// ============================================================
// 2. 自定义错误
// ============================================================

/** 插件基础错误。继承统一错误分类，旧类名保持可用。 */
export class DshWpError extends PublisherError {
  constructor(message: string, options: PublisherErrorOptions = {}) {
    super(message, options);
    this.name = 'DshWpError';
  }
}

/** 配置错误：参数缺失或不合法 */
export class DshWpConfigError extends DshWpError {
  constructor(message: string) {
    super(message, { category: 'config', code: 'WORDPRESS_CONFIG' });
    this.name = 'DshWpConfigError';
  }
}

/** WordPress API 返回的错误 */
export class DshWpApiError extends DshWpError {
  readonly wpCode: string;
  readonly wpMessage: string;

  constructor(
    httpStatus: number,
    wpCode: string,
    wpMessage: string,
  ) {
    const classified = classifyHttpStatus(httpStatus);
    super(`WordPress API 错误（HTTP ${httpStatus}）[${wpCode}]: ${wpMessage}`, {
      category: classified.category,
      retryable: classified.retryable,
      httpStatus,
      code: wpCode,
    });
    this.name = 'DshWpApiError';
    this.wpCode = wpCode;
    this.wpMessage = wpMessage;
  }
}

/** 请求超时错误 */
export class DshWpTimeoutError extends DshWpError {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`请求超时：超过 ${timeoutMs}ms 未收到响应`, {
      category: 'timeout',
      retryable: true,
      code: 'WORDPRESS_TIMEOUT',
    });
    this.name = 'DshWpTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

async function readWpJson<T>(response: Response, context: string): Promise<T> {
  try {
    return await response.json() as T;
  } catch (error) {
    throw new DshWpError(`${context}: WordPress 返回了无法解析的 JSON`, {
      category: 'invalid_response',
      retryable: false,
      code: 'WORDPRESS_INVALID_RESPONSE',
      cause: error,
    });
  }
}

// ============================================================
// 3. 工具函数
// ============================================================

/** 从环境变量读取 Application Password，未设置时抛出配置错误 */
export function readApplicationPassword(envVar: string): string {
  const password = process.env[envVar];
  if (!password || password.trim() === '') {
    throw new DshWpConfigError(
      `环境变量 ${envVar} 未设置或为空，无法获取 Application Password`,
    );
  }
  return password;
}

/** 生成 Basic Auth 的 Authorization 头 */
export function buildBasicAuthHeader(username: string, password: string): string {
  const token = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
  return `Basic ${token}`;
}

/** 拼接 REST API 地址（自动去掉 path 前导斜杠） */
export function buildRestUrl(baseUrl: string, path: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  return `${normalized}/wp-json/wp/v2/${path.replace(/^\/+/, '')}`;
}

/** 构造带查询参数的 URL，值为 undefined 的参数被跳过 */
export function buildUrlWithParams(
  baseUrl: string,
  path: string,
  params: QueryParams,
): string {
  const url = new URL(buildRestUrl(baseUrl, path));
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

/** 解析 WordPress 错误响应体；无法识别时返回通用错误 */
export function parseWpErrorResponse(body: unknown): { code: string; message: string } {
  if (body && typeof body === 'object') {
    const err = body as { code?: unknown; message?: unknown };
    if (typeof err.code === 'string' && typeof err.message === 'string') {
      return { code: err.code, message: err.message };
    }
  }
  return { code: 'unknown_error', message: 'WordPress 返回了无法识别的错误' };
}

// ============================================================
// 4. 主类 DshWpPublisher
// ============================================================

/** WordPress 发帖客户端：创建草稿、发布、更新与查询文章。 */
export class DshWpPublisher {
  private readonly baseUrl: string;
  private readonly username: string;
  private readonly applicationPasswordEnv: string;
  private readonly applicationPassword?: string;
  private readonly defaultStatus: WpPostStatus;
  private readonly timeoutMs: number;
  private cachedPassword?: string;

  constructor(config: DshWpPublisherConfig) {
    if (!config || typeof config !== 'object') {
      throw new DshWpConfigError('缺少插件配置');
    }
    if (!config.baseUrl || typeof config.baseUrl !== 'string') {
      throw new DshWpConfigError('配置项 baseUrl 不能为空');
    }
    if (!config.username || typeof config.username !== 'string') {
      throw new DshWpConfigError('配置项 username 不能为空');
    }
    if (!config.applicationPasswordEnv || typeof config.applicationPasswordEnv !== 'string') {
      throw new DshWpConfigError('配置项 applicationPasswordEnv 不能为空');
    }
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.username = config.username;
    this.applicationPasswordEnv = config.applicationPasswordEnv;
    this.applicationPassword = config.applicationPassword;
    this.defaultStatus = config.defaultStatus ?? 'draft';
    this.timeoutMs = config.timeoutMs ?? 15_000;
  }

  /** 获取 Application Password（带缓存，避免重复读环境变量） */
  private getPassword(): string {
    if (!this.cachedPassword) {
      if (typeof this.applicationPassword === 'string' && this.applicationPassword.trim() !== '') {
        this.cachedPassword = this.applicationPassword;
      } else {
        this.cachedPassword = readApplicationPassword(this.applicationPasswordEnv);
      }
    }
    return this.cachedPassword;
  }

  /**
   * 底层 REST 请求：自动附加 Basic Auth，通过 AbortController 超时控制，
   * 非 2xx 时解析 WordPress 错误并抛出 DshWpApiError。
   */
  private async requestInternal(
    method: HttpMethod,
    path: string,
    body?: unknown,
    query?: QueryParams,
    signal?: AbortSignal,
  ): Promise<{ data: unknown; response: Response }> {
    const url = query
      ? buildUrlWithParams(this.baseUrl, path, query)
      : buildRestUrl(this.baseUrl, path);

    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    if (signal?.aborted) {
      controller.abort();
    } else {
      signal?.addEventListener('abort', abortFromCaller, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Authorization: buildBasicAuthHeader(this.username, this.getPassword()),
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if (signal?.aborted) {
        const aborted = new DshWpError('WordPress 请求已取消', {
          category: 'cancelled',
          retryable: false,
          code: 'WORDPRESS_CANCELLED',
        });
        aborted.name = 'AbortError';
        throw aborted;
      }
      if (err instanceof Error && err.name === 'AbortError') {
        throw new DshWpTimeoutError(this.timeoutMs);
      }
      throw new DshWpError(
        `网络请求失败: ${err instanceof Error ? err.message : String(err)}`,
        { category: 'network', retryable: true, code: 'WORDPRESS_NETWORK' },
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abortFromCaller);
    }

    if (!response.ok) {
      let wpError: { code: string; message: string } = {
        code: 'http_error',
        message: `HTTP ${response.status} ${response.statusText}`,
      };
      try {
        const data: unknown = await response.json();
        wpError = parseWpErrorResponse(data);
      } catch {
        // 响应体不是合法 JSON 时保留默认错误
      }
      throw new DshWpApiError(response.status, wpError.code, wpError.message);
    }

    if (response.status === 204) {
      return { data: undefined, response };
    }
    return { data: await readWpJson<unknown>(response, 'request'), response };
  }

  /** 简化的请求入口：只返回数据 */
  private async request<T>(
    method: HttpMethod,
    path: string,
    body?: unknown,
    query?: QueryParams,
    signal?: AbortSignal,
  ): Promise<T> {
    const { data } = await this.requestInternal(method, path, body, query, signal);
    return data as T;
  }

  /** 创建文章，状态取 options.status ?? 插件默认状态 */
  async createPost(options: CreateDraftOptions): Promise<WpPost> {
    if (!options.title || options.title.trim() === '') {
      throw new DshWpError('创建文章必须提供标题 title', { category: 'validation' });
    }
    const payload: Record<string, unknown> = {
      title: options.title,
      content: options.content ?? '',
      excerpt: options.excerpt ?? '',
      status: options.status ?? this.defaultStatus,
    };
    if (options.slug !== undefined) payload.slug = options.slug;
    if (options.categories !== undefined) payload.categories = options.categories;
    if (options.tags !== undefined) payload.tags = options.tags;
    if (options.meta !== undefined) payload.meta = options.meta;
    if (options.featuredMedia !== undefined) payload.featured_media = options.featuredMedia;

    return this.request<WpPost>('POST', 'posts', payload, {
      context: options.context ?? 'view',
    }, options.signal);
  }

  /** 创建草稿（状态缺省为 draft） */
  async createDraft(options: CreateDraftOptions): Promise<WpPost> {
    return this.createPost({ ...options, status: options.status ?? 'draft' });
  }

  /** 发布文章：将指定文章的 status 改为 publish */
  async publish(postId: number, options?: { date?: string; signal?: AbortSignal }): Promise<WpPost> {
    if (!Number.isInteger(postId) || postId <= 0) {
      throw new DshWpError('发布文章需要合法的文章 ID', { category: 'validation' });
    }
    return this.updatePost(postId, {
      status: 'publish',
      ...(options?.date ? { date: options.date } : {}),
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  /** 更新文章 */
  async updatePost(postId: number, changes: UpdatePostOptions): Promise<WpPost> {
    if (!Number.isInteger(postId) || postId <= 0) {
      throw new DshWpError('更新文章需要合法的文章 ID', { category: 'validation' });
    }
    const payload: Record<string, unknown> = {};
    if (changes.title !== undefined) payload.title = changes.title;
    if (changes.content !== undefined) payload.content = changes.content;
    if (changes.excerpt !== undefined) payload.excerpt = changes.excerpt;
    if (changes.slug !== undefined) payload.slug = changes.slug;
    if (changes.status !== undefined) payload.status = changes.status;
    if (changes.categories !== undefined) payload.categories = changes.categories;
    if (changes.tags !== undefined) payload.tags = changes.tags;
    if (changes.meta !== undefined) payload.meta = changes.meta;
    if (changes.featuredMedia !== undefined) payload.featured_media = changes.featuredMedia;

    return this.request<WpPost>('POST', `posts/${postId}`, payload, undefined, changes.signal);
  }

  /** 查询单篇文章 */
  async getPost(postId: number, context: 'view' | 'edit' = 'view', signal?: AbortSignal): Promise<WpPost> {
    if (!Number.isInteger(postId) || postId <= 0) {
      throw new DshWpError('查询文章需要合法的文章 ID', { category: 'validation' });
    }
    return this.request<WpPost>('GET', `posts/${postId}`, undefined, { context }, signal);
  }

  /** 分页查询文章列表，同时返回总数与总页数 */
  async listPosts(options: ListPostsOptions = {}): Promise<ListPostsResult> {
    const { perPage = 10, page = 1, status, search, categories, orderby, order, fields, signal } = options;
    const { data, response } = await this.requestInternal('GET', 'posts', undefined, {
      per_page: perPage,
      page,
      status,
      search,
      categories: categories ? categories.join(',') : undefined,
      orderby,
      order,
      _fields: fields ? fields.join(',') : undefined,
    }, signal);
    const total = Number(response.headers.get('X-WP-Total') ?? '0');
    const totalPages = Number(response.headers.get('X-WP-TotalPages') ?? '0');
    return { posts: data as WpPost[], total, totalPages };
  }

  /** 查询单篇媒体 */
  async getMedia(mediaId: number, signal?: AbortSignal): Promise<WpMedia> {
    if (!Number.isInteger(mediaId) || mediaId <= 0) {
      throw new DshWpError('查询媒体需要合法的媒体 ID', { category: 'validation' });
    }
    return this.request<WpMedia>('GET', `media/${mediaId}`, undefined, { context: 'edit' }, signal);
  }

  /** 更新媒体字段（alt、标题、说明、描述等）。 */
  async updateMedia(
    mediaId: number,
    changes: UpdateMediaOptions,
    signal?: AbortSignal,
  ): Promise<WpMedia> {
    if (!Number.isInteger(mediaId) || mediaId <= 0) {
      throw new DshWpError('更新媒体需要合法的媒体 ID', { category: 'validation' });
    }
    const payload: Record<string, unknown> = {};
    if (changes.altText !== undefined) payload.alt_text = changes.altText;
    if (changes.title !== undefined) payload.title = changes.title;
    if (changes.caption !== undefined) payload.caption = changes.caption;
    if (changes.description !== undefined) payload.description = changes.description;
    return this.request<WpMedia>('POST', `media/${mediaId}`, payload, undefined, changes.signal ?? signal);
  }

  /**
   * 上传一张图片到媒体库。上传后调用 updateMedia 写入 alt、说明和来源信息。
   * 只接受 JPEG/PNG/WebP；文件名必须是单行 ASCII。
   */
  async uploadMedia(options: UploadMediaOptions): Promise<WpMedia> {
    if (!options || typeof options !== 'object') throw new DshWpError('上传媒体需要提供图片数据', { category: 'validation' });
    if (!(options.data instanceof Uint8Array) || options.data.byteLength === 0) {
      throw new DshWpError('上传媒体需要提供非空的图片数据', { category: 'validation' });
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(options.mimeType)) {
      throw new DshWpError('上传媒体只支持 JPEG、PNG 或 WebP 图片', { category: 'validation' });
    }
    const fileName = options.fileName.trim();
    if (fileName === '' || !/^[A-Za-z0-9._-]+$/.test(fileName)) {
      throw new DshWpError('媒体文件名只能包含 ASCII 字母、数字、点、下划线和连字符', { category: 'validation' });
    }

    const url = buildRestUrl(this.baseUrl, 'media');
    const body = new ArrayBuffer(options.data.byteLength);
    new Uint8Array(body).set(options.data);
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    if (options.signal?.aborted) {
      controller.abort();
    } else {
      options.signal?.addEventListener('abort', abortFromCaller, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: buildBasicAuthHeader(this.username, this.getPassword()),
          'Content-Disposition': `attachment; filename="${fileName}"`,
          'Content-Type': options.mimeType,
          Accept: 'application/json',
        },
        body,
        signal: controller.signal,
      });
    } catch (err) {
      if (options.signal?.aborted) {
        const aborted = new DshWpError('WordPress 请求已取消', {
          category: 'cancelled',
          retryable: false,
          code: 'WORDPRESS_CANCELLED',
        });
        aborted.name = 'AbortError';
        throw aborted;
      }
      if (err instanceof Error && err.name === 'AbortError') {
        throw new DshWpTimeoutError(this.timeoutMs);
      }
      throw new DshWpError(`网络请求失败: ${err instanceof Error ? err.message : String(err)}`, {
        category: 'network',
        retryable: true,
        code: 'WORDPRESS_NETWORK',
      });
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abortFromCaller);
    }

    if (!response.ok) {
      let wpError: { code: string; message: string } = {
        code: 'http_error',
        message: `HTTP ${response.status} ${response.statusText}`,
      };
      try {
        const data: unknown = await response.json();
        wpError = parseWpErrorResponse(data);
      } catch {
        // 响应体不是合法 JSON 时保留默认错误
      }
      throw new DshWpApiError(response.status, wpError.code, wpError.message);
    }
    return await readWpJson<WpMedia>(response, 'uploadMedia');
  }

  /** 分页查询媒体库 */
  async listMedia(options: ListMediaOptions = {}): Promise<ListMediaResult> {
    const {
      perPage = 20, page = 1, search, mediaType, orderby, order, fields, signal,
    } = options;
    const { data, response } = await this.requestInternal('GET', 'media', undefined, {
      per_page: perPage,
      page,
      search,
      media_type: mediaType,
      orderby,
      order,
      context: 'edit',
      _fields: fields ? fields.join(',') : undefined,
    }, signal);
    const total = Number(response.headers.get('X-WP-Total') ?? '0');
    const totalPages = Number(response.headers.get('X-WP-TotalPages') ?? '0');
    return { media: data as WpMedia[], total, totalPages };
  }

  /** 读取站点根信息；siteIcon 是 WordPress 站点图标媒体 ID，可用于避免把 logo 当文章配图。 */
  async getSiteInfo(signal?: AbortSignal): Promise<WpSiteInfo> {
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    if (signal?.aborted) {
      controller.abort();
    } else {
      signal?.addEventListener('abort', abortFromCaller, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/wp-json/`, {
        headers: {
          Authorization: buildBasicAuthHeader(this.username, this.getPassword()),
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
    } catch (err) {
      if (signal?.aborted) {
        const aborted = new DshWpError('WordPress 请求已取消', {
          category: 'cancelled',
          retryable: false,
          code: 'WORDPRESS_CANCELLED',
        });
        aborted.name = 'AbortError';
        throw aborted;
      }
      if (err instanceof Error && err.name === 'AbortError') {
        throw new DshWpTimeoutError(this.timeoutMs);
      }
      throw new DshWpError(`网络请求失败: ${err instanceof Error ? err.message : String(err)}`, {
        category: 'network',
        retryable: true,
        code: 'WORDPRESS_NETWORK',
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abortFromCaller);
    }
    if (!response.ok) {
      throw new DshWpApiError(
        response.status,
        'site_info_http_error',
        `HTTP ${response.status} ${response.statusText}`,
      );
    }
    const data = await readWpJson<Record<string, unknown>>(response, 'siteInfo');
    const siteIcon = Number(data.site_icon);
    return {
      ...(typeof data.name === 'string' ? { name: data.name } : {}),
      ...(typeof data.description === 'string' ? { description: data.description } : {}),
      ...(typeof data.url === 'string' ? { url: data.url } : {}),
      ...(Number.isInteger(siteIcon) && siteIcon > 0 ? { siteIcon } : {}),
    };
  }

  /** 列出站点分类（包含空分类，便于创建文章时选择分类 ID）。 */
  async listCategories(options: { perPage?: number; page?: number; signal?: AbortSignal } = {}): Promise<WpCategory[]> {
    const { perPage = 100, page = 1, signal } = options;
    return this.request<WpCategory[]>('GET', 'categories', undefined, {
      per_page: perPage,
      page,
      hide_empty: false,
      orderby: 'count',
      order: 'desc',
    }, signal);
  }

  /** 验证凭据是否有效（对应 GET /wp/v2/users/me） */
  async verifyAuth(signal?: AbortSignal): Promise<{ id: number; name: string; slug: string }> {
    return this.request<{ id: number; name: string; slug: string }>('GET', 'users/me', undefined, undefined, signal);
  }
}

// ============================================================
// 5. SiteAdapter implementation
// ============================================================

export function toWordPressId(value: TaxonomyRef | ArticleId, field: string, allowZero = false): number {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1)) {
      throw new DshWpError(`${field} must be a ${allowZero ? 'non-negative' : 'positive'} WordPress numeric ID`, { category: 'validation' });
    }
    return value;
  }
  if (typeof value === 'string' && /^[0-9]+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed >= (allowZero ? 0 : 1)) return parsed;
  }
  throw new DshWpError(
    `${field} must be a ${allowZero ? 'non-negative' : 'positive'} WordPress numeric ID; use wordpress_search_content to find IDs.`,
    { category: 'validation' },
  );
}

export function toWordPressTaxonomyIds(values: TaxonomyRef[] | undefined, field: string): number[] | undefined {
  if (values === undefined) return undefined;
  return values.map((value) => toWordPressId(value, field));
}

function toWordPressFeaturedMedia(value: ArticleMedia | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (value.id === undefined) {
    throw new DshWpError('WordPress featuredMedia requires a numeric media id; a URL cannot be used by the REST API.', { category: 'validation' });
  }
  return toWordPressId(value.id, 'featuredMedia.id', true);
}

function postEditLink(baseUrl: string, postId: number): string {
  return `${baseUrl}/wp-admin/post.php?post=${postId}&action=edit`;
}

function postResult(post: WpPost, baseUrl: string): AdapterPublishResult {
  const title = plainText(post.title?.raw ?? post.title?.rendered ?? '');
  return {
    id: post.id,
    status: post.status,
    title,
    ...(post.link === undefined || post.link === null ? {} : { link: post.link }),
    editLink: postEditLink(baseUrl, post.id),
  };
}

export interface WordPressAdapterOptions {
  siteId: string
  label?: string
  publisher: DshWpPublisher
  baseUrl: string
  username: string
  defaultStatus?: ArticleStatus
}

/** Adapts the existing WordPress REST client to the shared SiteAdapter contract. */
export class WordPressAdapter implements SiteAdapter {
  readonly siteId: string;
  readonly kind = 'wordpress' as const;
  readonly label?: string;
  readonly defaultStatus: ArticleStatus;
  readonly capabilities: AdapterCapabilities = {
    publish: true,
    update: true,
    search: true,
    mediaLibrary: true,
    automaticInternalLinks: true,
    draftStatus: true,
  };
  readonly publisher: DshWpPublisher;
  readonly baseUrl: string;
  readonly username: string;

  constructor(options: WordPressAdapterOptions) {
    this.siteId = options.siteId;
    this.label = options.label;
    this.publisher = options.publisher;
    this.baseUrl = options.baseUrl;
    this.username = options.username;
    this.defaultStatus = options.defaultStatus ?? 'draft';
  }

  async testConnection(signal?: AbortSignal): Promise<SiteConnectionInfo> {
    const user = await this.publisher.verifyAuth(signal);
    return {
      connected: true,
      siteId: this.siteId,
      adapter: 'wordpress',
      ...(this.label === undefined ? {} : { label: this.label }),
      siteUrl: this.baseUrl,
      writable: true,
      user: {
        id: user.id,
        username: this.username,
        displayName: user.name,
        slug: user.slug,
      },
    };
  }

  async publish(article: Article, options: AdapterPublishOptions = {}): Promise<AdapterPublishResult> {
    const status = resolveArticleStatus(article.status, this.defaultStatus);
    const post = await this.publisher.createPost({
      title: article.title,
      content: article.content,
      ...(article.excerpt === undefined ? {} : { excerpt: article.excerpt }),
      ...(article.slug === undefined ? {} : { slug: article.slug }),
      ...(article.categories === undefined ? {} : { categories: toWordPressTaxonomyIds(article.categories, 'categories') }),
      ...(article.tags === undefined ? {} : { tags: toWordPressTaxonomyIds(article.tags, 'tags') }),
      ...(article.meta === undefined ? {} : { meta: article.meta }),
      ...(article.featuredMedia === undefined ? {} : { featuredMedia: toWordPressFeaturedMedia(article.featuredMedia) }),
      status,
      context: 'edit',
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    return postResult(post, this.baseUrl);
  }

  async update(id: ArticleId, article: Article, options: AdapterPublishOptions = {}): Promise<AdapterPublishResult> {
    const postId = toWordPressId(id, 'postId');
    const status = article.status === undefined ? undefined : assertArticleStatus(article.status);
    const post = await this.publisher.updatePost(postId, {
      title: article.title,
      content: article.content,
      ...(article.excerpt === undefined ? {} : { excerpt: article.excerpt }),
      ...(article.slug === undefined ? {} : { slug: article.slug }),
      ...(status === undefined ? {} : { status }),
      ...(article.categories === undefined ? {} : { categories: toWordPressTaxonomyIds(article.categories, 'categories') }),
      ...(article.tags === undefined ? {} : { tags: toWordPressTaxonomyIds(article.tags, 'tags') }),
      ...(article.meta === undefined ? {} : { meta: article.meta }),
      ...(article.featuredMedia === undefined ? {} : { featuredMedia: toWordPressFeaturedMedia(article.featuredMedia) }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    return postResult(post, this.baseUrl);
  }

  async get(id: ArticleId, signal?: AbortSignal): Promise<AdapterArticle> {
    const postId = toWordPressId(id, 'postId');
    const post = await this.publisher.getPost(postId, 'edit', signal);
    return {
      id: post.id,
      title: plainText(post.title?.raw ?? post.title?.rendered ?? ''),
      content: post.content?.raw ?? post.content?.rendered ?? '',
      ...(post.excerpt === undefined ? {} : { excerpt: post.excerpt.raw ?? post.excerpt.rendered ?? '' }),
      slug: post.slug,
      status: post.status,
      ...(post.link === undefined || post.link === null ? {} : { link: post.link }),
      editLink: postEditLink(this.baseUrl, post.id),
      categories: post.categories ?? [],
      tags: post.tags ?? [],
      featuredMedia: { id: post.featured_media ?? 0 },
    };
  }

  async search(options: SiteSearchOptions = {}): Promise<SiteSearchResult> {
    const query = (options.query ?? '').trim();
    const limit = options.limit ?? 8;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
      throw new DshWpError('search limit must be an integer between 1 and 20', { category: 'validation' });
    }
    const [postResult, mediaResult, rawCategories] = await Promise.all([
      this.publisher.listPosts({
        perPage: limit,
        status: 'publish',
        ...(query === '' ? {} : { search: query }),
        ...(query === '' ? { orderby: 'date' as const } : { orderby: 'relevance' as const }),
        order: 'desc',
        fields: ['id', 'title', 'link', 'categories', 'featured_media', 'date', 'status'],
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      }),
      this.publisher.listMedia({
        perPage: limit,
        ...(query === '' ? {} : { search: query }),
        mediaType: 'image',
        orderby: 'date',
        order: 'desc',
        fields: ['id', 'title', 'alt_text', 'source_url'],
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      }),
      this.publisher.listCategories({ perPage: 100, ...(options.signal === undefined ? {} : { signal: options.signal }) }),
    ]);
    return {
      posts: postResult.posts.map((post) => ({
        id: post.id,
        title: plainText(post.title.rendered),
        link: post.link,
        categories: post.categories ?? [],
        featuredMedia: post.featured_media ?? 0,
        ...(post.date === undefined || post.date === null ? {} : { date: post.date }),
        ...(post.status === undefined ? {} : { status: post.status }),
      })),
      media: mediaResult.media.map((item) => ({
        id: item.id,
        title: plainText(item.title?.rendered ?? ''),
        url: item.source_url,
        alt: plainText(item.alt_text ?? ''),
      })),
      categories: rawCategories.slice(0, 30).map((category) => ({
        id: category.id,
        name: plainText(category.name),
        count: category.count ?? 0,
      })),
    };
  }
}

// ============================================================
// 6. 工厂函数与默认导出
// ============================================================

/** 根据配置创建 DshWpPublisher 实例，推荐使用本函数而不是直接 new。 */
export function createPublisher(config: DshWpPublisherConfig): DshWpPublisher {
  return new DshWpPublisher(config);
}

export default createPublisher;