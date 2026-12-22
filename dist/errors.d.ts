/**
 * Error taxonomy for multi-site publishing.
 *
 * Every adapter failure is normalized to one PublisherError with a stable
 * category and a retryable flag. Callers (tools and scheduled jobs) can decide
 * whether to surface, retry or fix configuration without parsing messages.
 */
export declare const PUBLISHER_ERROR_CATEGORIES: readonly ["config", "auth", "validation", "not_found", "conflict", "rate_limit", "timeout", "network", "server", "unsupported", "cancelled", "invalid_response", "internal", "unknown"];
export type PublisherErrorCategory = (typeof PUBLISHER_ERROR_CATEGORIES)[number];
export interface PublisherErrorOptions {
    category?: PublisherErrorCategory;
    retryable?: boolean;
    httpStatus?: number;
    code?: string;
    adapter?: string;
    siteId?: string;
    cause?: unknown;
}
export declare function isRetryableCategory(category: PublisherErrorCategory): boolean;
/** Map an HTTP status to the shared category. 308 is deliberately not retried here. */
export declare function classifyHttpStatus(status: number): {
    category: PublisherErrorCategory;
    retryable: boolean;
};
export declare class PublisherError extends Error {
    category: PublisherErrorCategory;
    retryable: boolean;
    httpStatus?: number;
    code?: string;
    adapter?: string;
    siteId?: string;
    constructor(message: string, options?: PublisherErrorOptions);
}
/** Convert any thrown value into the shared error type. */
export declare function toPublisherError(error: unknown): PublisherError;
/**
 * Attach site context once and expose the classification in the message.
 * Tool errors only carry a message, so the category and site are appended
 * there as well as kept as machine-readable properties. A WeakSet keeps
 * nested wrappers from appending the same tags twice.
 */
export declare function attachErrorContext(input: unknown, context: {
    siteId?: string;
    adapter?: string;
}): PublisherError;
export declare function isPublisherError(value: unknown): value is PublisherError;
