/**
 * Reserved browser-fallback contract.
 *
 * Phase 1 ships no browser automation dependency. Playwright/Chromium are
 * intentionally absent because this server has limited memory; a future
 * opt-in adapter can implement this interface without changing the shared
 * Article model or the tool surface. Nothing in the package loads or registers
 * a browser driver by default.
 */
import type { Article, ArticleStatus } from '../article.js';
export declare const BROWSER_FALLBACK_ENABLED_BY_DEFAULT = false;
export interface BrowserFallbackRequest {
    siteId: string;
    article: Article;
    /** Optional login/publish page URL; the driver owns selector configuration. */
    entryUrl?: string;
    /** Stable key supplied by the runtime so a driver can avoid duplicate submits. */
    idempotencyKey?: string;
    signal?: AbortSignal;
}
export interface BrowserFallbackResult {
    id?: string | number;
    status?: ArticleStatus | string;
    link?: string;
}
/**
 * Implement this interface only in a separate, explicitly installed adapter.
 * It must never become a default dependency of the publisher package.
 */
export interface BrowserFallbackDriver {
    readonly name: string;
    publish(request: BrowserFallbackRequest): Promise<BrowserFallbackResult>;
}
