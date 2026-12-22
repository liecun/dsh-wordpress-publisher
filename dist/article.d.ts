/**
 * Canonical Article model shared by every site adapter.
 *
 * Content is HTML inside the model. Markdown input is converted once, before
 * an adapter sees it, so adapters never need to know which markup dialect the
 * caller used. Target-local identifiers (post IDs, category IDs and media IDs)
 * may be numbers or strings because WordPress uses integers while other
 * targets commonly use slugs or UUIDs.
 */
export declare const ARTICLE_STATUSES: readonly ["draft", "publish", "pending", "private"];
export type ArticleStatus = (typeof ARTICLE_STATUSES)[number];
export type ArticleId = string | number;
export type TaxonomyRef = string | number;
export interface ArticleMedia {
    id?: ArticleId;
    url?: string;
    alt?: string;
}
export interface ArticleInput {
    title: string;
    /** Markdown or HTML body, according to contentFormat (default markdown). */
    content: string;
    contentFormat?: 'markdown' | 'html';
    excerpt?: string;
    slug?: string;
    status?: ArticleStatus;
    categories?: TaxonomyRef[];
    tags?: TaxonomyRef[];
    featuredMedia?: ArticleMedia | ArticleId;
    meta?: Record<string, unknown>;
    /** Caller-supplied idempotency key. Normally derived by the runtime. */
    idempotencyKey?: string;
}
export interface Article {
    title: string;
    /** Canonical HTML body. */
    content: string;
    excerpt?: string;
    slug?: string;
    status?: ArticleStatus;
    categories?: TaxonomyRef[];
    tags?: TaxonomyRef[];
    featuredMedia?: ArticleMedia;
    meta?: Record<string, unknown>;
    idempotencyKey?: string;
}
export declare function assertArticleStatus(value: unknown, field?: string): ArticleStatus;
export declare function normalizeFeaturedMedia(value: ArticleMedia | ArticleId | undefined): ArticleMedia | undefined;
/** Validate and normalize plugin/tool input into the canonical Article shape. */
export declare function normalizeArticle(input: ArticleInput): Article;
/** Resolve a site default without ever silently upgrading a draft request. */
export declare function resolveArticleStatus(status: ArticleStatus | undefined, fallback: ArticleStatus | undefined): ArticleStatus;
/** True for the article states that are not public yet. */
export declare function isDraftStatus(status: ArticleStatus): boolean;
