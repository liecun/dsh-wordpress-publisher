/**
 * Licensed external image search for the automatic WordPress publisher.
 *
 * The provider is Wikimedia Commons. Only images with a clearly identified
 * Creative Commons Attribution / Attribution-ShareAlike or public-domain
 * license are eligible. The module downloads a bounded-size thumbnail through
 * an allow-listed image host; upload and publishing stay in auto-publish.ts.
 */
import { type ArticleProfile, type AutomationSettings, type ExternalImageAttribution } from './automation.js';
export declare const DEFAULT_EXTERNAL_IMAGE_USER_AGENT = "@liehong/dsh-wordpress-publisher/2.1.0 (https://www.npmjs.com/package/@liehong/dsh-wordpress-publisher)";
/** A query planned for an external image provider. */
export interface PlannedExternalImageQuery {
    query: string;
    kind: 'breed' | 'generic';
    breed?: string;
    requiredTokens: string[];
}
/** A single external image candidate returned by a provider. */
export interface ExternalImageCandidate extends ExternalImageAttribution {
    title: string;
    downloadUrl: string;
    width: number;
    height: number;
    mimeType: string;
    match: 'breed' | 'generic';
    matchedBreed?: string;
    query: string;
    score: number;
}
/** Result of searching licensed external images. */
export interface ExternalImageSearchResult {
    candidate?: ExternalImageCandidate;
    queries: string[];
    warnings: string[];
}
/** Options for a licensed external-image lookup. */
export interface ExternalImageSearchOptions {
    profile: ArticleProfile;
    settings: AutomationSettings;
    /**
     * Whether a generic ornamental-chicken image may be returned when the
     * article names a breed without a dedicated image. Set false when replacing
     * an existing generic site image.
     */
    allowGeneric: boolean;
    minWidth?: number;
    signal?: AbortSignal;
    userAgent?: string;
    fetchImpl?: typeof fetch;
    requestDelayMs?: number;
    searchBudgetMs?: number;
}
/** Options for downloading an external candidate. */
export interface DownloadExternalImageOptions {
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    maxBytes?: number;
    timeoutMs?: number;
    userAgent?: string;
}
/** Validated image bytes ready for upload to WordPress. */
export interface DownloadedExternalImage {
    data: Uint8Array;
    mimeType: string;
    fileName: string;
    sourceUrl: string;
}
/** License classification used before an external image is accepted. */
export interface ExternalLicense {
    name: string;
    url?: string;
    attributionRequired: boolean;
    kind: 'cc0' | 'public-domain' | 'cc-by' | 'cc-by-sa';
}
/**
 * Build the deterministic query sequence for Wikimedia Commons. A title-level
 * (or sole) breed gets up to two distinctive searches; generic searches are
 * appended only when the caller allows a fallback.
 */
export declare function planExternalImageQueries(profile: ArticleProfile, settings: AutomationSettings, allowGeneric: boolean): PlannedExternalImageQuery[];
/**
 * Accept only clearly identified CC0, public-domain, CC BY and CC BY-SA
 * licenses. NonCommercial, NoDerivatives, GFDL and unknown licenses are
 * rejected rather than guessed at.
 */
export declare function classifyLicense(shortName: string, licenseUrl?: string): ExternalLicense | undefined;
/**
 * Search Wikimedia Commons for an ornamental-chicken image. Returns a
 * candidate plus warnings; network failures become warnings instead of
 * aborting the surrounding WordPress operation. Caller cancellation is
 * rethrown to the auto publisher.
 */
export declare function findExternalImage(options: ExternalImageSearchOptions): Promise<ExternalImageSearchResult>;
/**
 * Download and validate a candidate. The response must come from Wikimedia
 * infrastructure and contain a bounded-size JPEG, PNG or WebP file.
 */
export declare function downloadExternalImage(candidate: ExternalImageCandidate, options?: DownloadExternalImageOptions): Promise<DownloadedExternalImage>;
