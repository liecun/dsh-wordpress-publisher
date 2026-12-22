/**
 * Multi-site configuration.
 *
 * The site file holds routing and non-secret metadata only. Passwords and API
 * tokens are referenced by credential-store names (or environment variable
 * names) and resolved at call time by ./credentials.ts. Any plaintext secret
 * field is rejected instead of being silently accepted.
 */
import { ARTICLE_STATUSES, type ArticleStatus } from './article.js';
import type { SiteAdapterKind } from './adapters/types.js';
export declare const SITES_FILE_VERSION = 1;
export declare const DEFAULT_SITE_ID = "default";
export interface SiteBaseConfig {
    id: string;
    adapter: SiteAdapterKind;
    label?: string;
    enabled?: boolean;
}
export interface WordPressSiteConfig extends SiteBaseConfig {
    adapter: 'wordpress';
    baseUrl?: string;
    /** Credential ref (or env name) for the base URL; used when baseUrl is absent. */
    baseUrlRef?: string;
    username?: string;
    /** Credential ref (or env name) for the username; used when username is absent. */
    usernameRef?: string;
    /** Credential ref / environment variable name holding the application password. */
    applicationPasswordEnv?: string;
    defaultStatus?: ArticleStatus;
    timeoutMs?: number;
    /** Internal marker: synthesized from the legacy top-level config. Never accepted from a file. */
    legacy?: boolean;
}
export interface RestAuthConfig {
    type?: 'none' | 'bearer' | 'basic' | 'header';
    tokenEnv?: string;
    username?: string;
    usernameEnv?: string;
    passwordEnv?: string;
    headerName?: string;
    prefix?: string;
}
export interface RestPathsConfig {
    create?: string;
    update?: string;
    get?: string;
    search?: string;
    health?: string;
}
export interface RestSiteConfig extends SiteBaseConfig {
    adapter: 'rest';
    baseUrl: string;
    auth?: RestAuthConfig;
    paths?: RestPathsConfig;
    updateMethod?: 'PUT' | 'PATCH' | 'POST';
    queryParam?: string;
    limitParam?: string;
    defaultStatus?: ArticleStatus;
    timeoutMs?: number;
}
export interface StaticGitSiteConfig extends SiteBaseConfig {
    adapter: 'static-git';
    repositoryPath: string;
    contentDir?: string;
    draftsDir?: string;
    fileExtension?: 'md' | 'mdx';
    branch?: string;
    /** Credential ref reserved for a future push implementation. */
    pushTokenEnv?: string;
    defaultStatus?: ArticleStatus;
    timeoutMs?: number;
}
export type SiteConfig = WordPressSiteConfig | RestSiteConfig | StaticGitSiteConfig;
export interface SitesFile {
    version: 1;
    defaultSiteId?: string;
    sites: SiteConfig[];
}
export interface LegacySiteDefaults {
    baseUrl?: string;
    username?: string;
    applicationPasswordEnv: string;
    defaultStatus: ArticleStatus;
    timeoutMs: number;
}
export interface ResolveSitesOptions {
    /** Inline `sites` from plugin config. */
    sites?: unknown;
    /** Explicit site file path. A missing explicit file is an error. */
    sitesFile?: string;
    /** Default site id from plugin config (highest precedence). */
    defaultSiteId?: string;
    legacy: LegacySiteDefaults;
    /** DSH home; defaults to DSH_HOME or ~/.dsh. */
    dshHome?: string;
}
export interface ResolvedSites {
    sites: SiteConfig[];
    defaultSiteId?: string;
    /** True when the only site is synthesized from legacy top-level config. */
    legacyOnly: boolean;
}
export declare function dshHome(env?: NodeJS.ProcessEnv): string;
export declare function defaultSitesFile(env?: NodeJS.ProcessEnv): string;
export declare function parseSitesFileValue(value: unknown, path: string): SitesFile;
export declare function readSitesFile(filePath: string): SitesFile;
/**
 * Resolve inline sites, an optional site file, and legacy single-site config
 * into one validated list and a default selection.
 */
export declare function resolveSites(options: ResolveSitesOptions): ResolvedSites;
export declare function siteDescriptors(sites: readonly SiteConfig[], defaultSiteId?: string): Array<{
    siteId: string;
    adapter: SiteAdapterKind;
    label?: string;
    default: boolean;
    enabled: boolean;
}>;
export { ARTICLE_STATUSES };
