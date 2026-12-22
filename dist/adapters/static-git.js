/**
 * Static-site Git adapter skeleton (phase 1).
 *
 * The adapter can validate a repository and produce a deterministic file plan,
 * but it deliberately does not write files, commit or push. Wiring the plan to
 * git is a separate phase. No git process is spawned by this module.
 */
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { resolveArticleStatus, } from '../article.js';
import { PublisherError } from '../errors.js';
function skeletonError(action) {
    return new PublisherError(`Static Git adapter cannot ${action} in phase 1: the adapter is a read-only skeleton. No file or git operation was performed.`, { category: 'unsupported', code: 'STATIC_GIT_SKELETON' });
}
function slugify(value) {
    const slug = value
        .normalize('NFKC')
        .trim()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .toLowerCase()
        .slice(0, 80);
    return slug === '' ? 'article' : slug;
}
function yamlString(value) {
    return JSON.stringify(value);
}
function yamlList(values) {
    return `[${values.map((value) => typeof value === 'number' ? String(value) : yamlString(value)).join(', ')}]`;
}
function frontMatter(article, status) {
    const lines = [
        '---',
        `title: ${yamlString(article.title)}`,
        `status: ${yamlString(status)}`,
        `slug: ${yamlString(article.slug ?? slugify(article.title))}`,
    ];
    if (article.excerpt !== undefined)
        lines.push(`excerpt: ${yamlString(article.excerpt)}`);
    if (article.categories !== undefined && article.categories.length > 0)
        lines.push(`categories: ${yamlList(article.categories)}`);
    if (article.tags !== undefined && article.tags.length > 0)
        lines.push(`tags: ${yamlList(article.tags)}`);
    lines.push('---', '');
    return lines.join('\n');
}
/** Deterministically plan where an article would land. No filesystem write. */
export function planStaticGitArticle(article, options) {
    const status = resolveArticleStatus(article.status, options.defaultStatus);
    const directory = status === 'publish'
        ? (options.contentDir ?? 'content')
        : (options.draftsDir ?? 'drafts');
    const extension = options.fileExtension ?? 'md';
    const slug = article.slug === undefined || article.slug.trim() === ''
        ? slugify(article.title)
        : slugify(article.slug);
    const relativePath = join(directory, `${slug}.${extension}`).replace(/\\/g, '/');
    return {
        repositoryPath: options.repositoryPath,
        relativePath,
        absolutePath: join(options.repositoryPath, relativePath),
        status,
        content: `${frontMatter(article, status)}${article.content}`,
    };
}
export class StaticGitAdapter {
    siteId;
    kind = 'static-git';
    label;
    defaultStatus;
    capabilities = {
        publish: false,
        update: false,
        search: false,
        mediaLibrary: false,
        automaticInternalLinks: false,
        draftStatus: true,
    };
    options;
    constructor(options) {
        this.siteId = options.siteId;
        this.label = options.label;
        this.defaultStatus = options.defaultStatus ?? 'draft';
        this.options = { ...options };
    }
    /** Validate the configured repository without spawning git. */
    async testConnection(_signal) {
        const repositoryPath = this.options.repositoryPath;
        if (!existsSync(repositoryPath)) {
            throw new PublisherError(`Static Git repositoryPath does not exist: ${repositoryPath}`, {
                category: 'not_found',
                code: 'STATIC_GIT_REPOSITORY_MISSING',
            });
        }
        if (!statSync(repositoryPath).isDirectory()) {
            throw new PublisherError(`Static Git repositoryPath is not a directory: ${repositoryPath}`, {
                category: 'config',
                code: 'STATIC_GIT_REPOSITORY_INVALID',
            });
        }
        const gitMarker = join(repositoryPath, '.git');
        if (!existsSync(gitMarker)) {
            throw new PublisherError(`Static Git repositoryPath has no .git entry: ${repositoryPath}`, {
                category: 'config',
                code: 'STATIC_GIT_NOT_A_REPOSITORY',
            });
        }
        return {
            connected: true,
            siteId: this.siteId,
            adapter: 'static-git',
            ...(this.label === undefined ? {} : { label: this.label }),
            siteUrl: repositoryPath,
            writable: false,
            message: 'Static Git adapter is a phase-1 skeleton: publishing is disabled; no git operation was performed.',
        };
    }
    async publish(_article, _options) {
        throw skeletonError('publish');
    }
    async update(_id, _article, _options) {
        throw skeletonError('update');
    }
    async get(_id, _signal) {
        throw skeletonError('read');
    }
    plan(article) {
        return planStaticGitArticle(article, this.options);
    }
}
