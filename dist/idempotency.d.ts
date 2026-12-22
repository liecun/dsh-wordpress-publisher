/**
 * Local idempotency ledger.
 *
 * WordPress has no native idempotency key for post creation, so the runtime
 * keeps a small DSH-private ledger of successful creates. The ledger stores
 * references and results, never article bodies or credentials. It is written
 * with a temp-file + rename so a crash cannot leave a partially written JSON
 * document behind.
 */
import type { ArticleId } from './article.js';
export type IdempotencyKind = 'publish' | 'auto';
export interface IdempotencyRecord {
    siteId: string;
    key: string;
    kind: IdempotencyKind;
    adapter: string;
    articleId: ArticleId;
    status: string;
    title: string;
    link?: string;
    editLink?: string;
    createdAt: string;
    /** Full AutoPublishResult for exact replay of the automatic tool. */
    result?: unknown;
}
export interface IdempotencyStore {
    get(siteId: string, key: string): IdempotencyRecord | undefined;
    set(record: IdempotencyRecord): void;
    delete(siteId: string, key: string): void;
}
export declare class MemoryIdempotencyStore implements IdempotencyStore {
    private readonly records;
    private mapKey;
    get(siteId: string, key: string): IdempotencyRecord | undefined;
    set(record: IdempotencyRecord): void;
    delete(siteId: string, key: string): void;
}
export declare class FileIdempotencyStore implements IdempotencyStore {
    readonly file: string;
    private readonly maxRecords;
    constructor(file: string, options?: {
        maxRecords?: number;
    });
    private read;
    private write;
    /**
     * Serialize read-modify-write operations across DSH processes so two
     * different keys cannot overwrite each other's receipt. This does not make
     * the remote create itself atomic; see the documented multi-process note.
     */
    private withWriteLock;
    get(siteId: string, key: string): IdempotencyRecord | undefined;
    set(record: IdempotencyRecord): void;
    delete(siteId: string, key: string): void;
}
/** Stable identity for an article create operation. Updates are never deduped. */
export declare function deriveIdempotencyKey(siteId: string, kind: IdempotencyKind, parts: Record<string, unknown>): string;
