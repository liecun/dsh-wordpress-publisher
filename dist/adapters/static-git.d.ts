/**
 * Static-site Git adapter skeleton (phase 1).
 *
 * The adapter can validate a repository and produce a deterministic file plan,
 * but it deliberately does not write files, commit or push. Wiring the plan to
 * git is a separate phase. No git process is spawned by this module.
 */
import { type Article, type ArticleId, type ArticleStatus } from '../article.js';
import type { AdapterArticle, AdapterCapabilities, AdapterPublishOptions, AdapterPublishResult, SiteAdapter, SiteConnectionInfo } from './types.js';
export interface StaticGitAdapterOptions {
    siteId: string;
    label?: string;
    repositoryPath: string;
    contentDir?: string;
    draftsDir?: string;
    fileExtension?: 'md' | 'mdx';
    branch?: string;
    defaultStatus?: ArticleStatus;
    timeoutMs?: number;
}
export interface StaticGitPlan {
    repositoryPath: string;
    relativePath: string;
    absolutePath: string;
    status: ArticleStatus;
    content: string;
}
/** Deterministically plan where an article would land. No filesystem write. */
export declare function planStaticGitArticle(article: Article, options: Pick<StaticGitAdapterOptions, 'repositoryPath' | 'contentDir' | 'draftsDir' | 'fileExtension' | 'defaultStatus'>): StaticGitPlan;
export declare class StaticGitAdapter implements SiteAdapter {
    readonly siteId: string;
    readonly kind: "static-git";
    readonly label?: string;
    readonly defaultStatus: ArticleStatus;
    readonly capabilities: AdapterCapabilities;
    readonly options: StaticGitAdapterOptions;
    constructor(options: StaticGitAdapterOptions);
    /** Validate the configured repository without spawning git. */
    testConnection(_signal?: AbortSignal): Promise<SiteConnectionInfo>;
    publish(_article: Article, _options?: AdapterPublishOptions): Promise<AdapterPublishResult>;
    update(_id: ArticleId, _article: Article, _options?: AdapterPublishOptions): Promise<AdapterPublishResult>;
    get(_id: ArticleId, _signal?: AbortSignal): Promise<AdapterArticle>;
    plan(article: Article): StaticGitPlan;
}
