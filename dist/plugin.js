/**
 * DeepSeek Harness Host entry for @liehong/dsh-wordpress-publisher.
 *
 * Registers WordPress tools that use the REST client in ./index.ts. The
 * application password is never stored in configuration: it is read from the
 * environment variable named by config.applicationPasswordEnv at call time.
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { renderMarkdownToHtml } from '../lib/markdown.js';
import { autoPublishPost, } from './auto-publish.js';
import { DEFAULT_BREEDS, DEFAULT_TOPIC_GROUPS, plainText, } from './automation.js';
import { DEFAULT_EXTERNAL_IMAGE_USER_AGENT } from './external-images.js';
import { DshWpPublisher, normalizeBaseUrl } from './index.js';
import { AUTO_PUBLISH_SKILL } from './skill.js';
export const name = 'wordpress-publisher';
export const inject = ['tools'];
const TOOL_TIMEOUT_MS = 120_000;
const AUTO_TOOL_TIMEOUT_MS = 180_000;
const PUBLISH_STATUSES = ['draft', 'publish', 'pending', 'private'];
function normalizeBoolean(value, fallback, field) {
    if (value === undefined)
        return fallback;
    if (typeof value !== 'boolean')
        throw new Error(`wordpress-publisher: config.${field} must be a boolean`);
    return value;
}
function normalizeInteger(value, fallback, minimum, maximum, field) {
    if (value === undefined)
        return fallback;
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
        throw new Error(`wordpress-publisher: config.${field} must be an integer between ${minimum} and ${maximum}`);
    }
    return value;
}
function normalizeNonEmptyString(value, fallback, field) {
    if (value === undefined)
        return fallback;
    if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`wordpress-publisher: config.${field} must be a non-empty string`);
    }
    return value.trim();
}
function normalizeUserAgent(value, fallback, field) {
    if (value === undefined)
        return fallback;
    if (typeof value !== 'string') {
        throw new Error(`wordpress-publisher: config.${field} must be a string`);
    }
    const normalized = value.replace(/[\r\n]+/g, ' ').trim();
    if (normalized === '' || normalized.length > 256) {
        throw new Error(`wordpress-publisher: config.${field} must be a non-empty single-line string of at most 256 characters`);
    }
    return normalized;
}
function normalizeIdList(value, field) {
    if (value === undefined)
        return [];
    if (!Array.isArray(value))
        throw new Error(`wordpress-publisher: config.${field} must be an array of positive integers`);
    const ids = value.map((entry) => {
        if (!Number.isSafeInteger(entry) || entry <= 0) {
            throw new Error(`wordpress-publisher: config.${field} must contain only positive integers`);
        }
        return entry;
    });
    return Array.from(new Set(ids));
}
function defaultTopicGroups() {
    return DEFAULT_TOPIC_GROUPS.map((group) => ({
        id: group.id,
        ...(group.label === undefined ? {} : { label: group.label }),
        keywords: [...group.keywords],
        weight: group.weight ?? 1,
    }));
}
function defaultBreeds() {
    return DEFAULT_BREEDS.map((breed) => ({
        name: breed.name,
        aliases: [...breed.aliases],
        ...(breed.searchTerms === undefined ? {} : { searchTerms: [...breed.searchTerms] }),
    }));
}
function normalizeTopicGroups(value) {
    if (value === undefined)
        return defaultTopicGroups();
    if (!Array.isArray(value))
        throw new Error('wordpress-publisher: config.topicGroups must be an array');
    const seen = new Set();
    return value.map((entry, index) => {
        if (entry === null || typeof entry !== 'object') {
            throw new Error(`wordpress-publisher: config.topicGroups[${index}] must be an object`);
        }
        const item = entry;
        const id = typeof item.id === 'string' ? item.id.trim() : '';
        if (id === '' || id.startsWith('breed:')) {
            throw new Error(`wordpress-publisher: config.topicGroups[${index}].id must be non-empty and must not start with "breed:"`);
        }
        if (seen.has(id))
            throw new Error(`wordpress-publisher: config.topicGroups contains duplicate id "${id}"`);
        seen.add(id);
        if (!Array.isArray(item.keywords) || item.keywords.some((keyword) => typeof keyword !== 'string' || keyword.trim() === '')) {
            throw new Error(`wordpress-publisher: config.topicGroups[${index}].keywords must be an array of non-empty strings`);
        }
        const keywords = Array.from(new Set(item.keywords.map((keyword) => keyword.trim())));
        if (keywords.length === 0)
            throw new Error(`wordpress-publisher: config.topicGroups[${index}].keywords must not be empty`);
        const weight = item.weight === undefined ? 1 : item.weight;
        if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 10) {
            throw new Error(`wordpress-publisher: config.topicGroups[${index}].weight must be a number between 0 and 10`);
        }
        if (item.label !== undefined && typeof item.label !== 'string') {
            throw new Error(`wordpress-publisher: config.topicGroups[${index}].label must be a string`);
        }
        return {
            id,
            ...(typeof item.label === 'string' && item.label.trim() !== '' ? { label: item.label.trim() } : {}),
            keywords,
            weight,
        };
    });
}
function normalizeBreeds(value) {
    if (value === undefined)
        return defaultBreeds();
    if (!Array.isArray(value))
        throw new Error('wordpress-publisher: config.breeds must be an array');
    const seen = new Set();
    return value.map((entry, index) => {
        if (entry === null || typeof entry !== 'object') {
            throw new Error(`wordpress-publisher: config.breeds[${index}] must be an object`);
        }
        const item = entry;
        const name = typeof item.name === 'string' ? item.name.trim() : '';
        if (name === '')
            throw new Error(`wordpress-publisher: config.breeds[${index}].name must be a non-empty string`);
        if (seen.has(name))
            throw new Error(`wordpress-publisher: config.breeds contains duplicate name "${name}"`);
        seen.add(name);
        const rawAliases = item.aliases === undefined ? [name] : item.aliases;
        if (!Array.isArray(rawAliases) || rawAliases.some((alias) => typeof alias !== 'string' || alias.trim() === '')) {
            throw new Error(`wordpress-publisher: config.breeds[${index}].aliases must be an array of non-empty strings`);
        }
        const aliases = Array.from(new Set(rawAliases.map((alias) => alias.trim())));
        if (aliases.length === 0)
            throw new Error(`wordpress-publisher: config.breeds[${index}].aliases must not be empty`);
        let searchTerms;
        if (item.searchTerms !== undefined) {
            if (!Array.isArray(item.searchTerms) || item.searchTerms.some((term) => typeof term !== 'string' || term.trim() === '')) {
                throw new Error(`wordpress-publisher: config.breeds[${index}].searchTerms must be an array of non-empty strings`);
            }
            searchTerms = Array.from(new Set(item.searchTerms.map((term) => term.trim())));
        }
        return { name, aliases, ...(searchTerms === undefined ? {} : { searchTerms }) };
    });
}
function normalizeConfig(config) {
    const baseUrl = typeof config.baseUrl === 'string' ? config.baseUrl.trim() : '';
    const username = typeof config.username === 'string' ? config.username.trim() : '';
    const applicationPasswordEnv = typeof config.applicationPasswordEnv === 'string' && config.applicationPasswordEnv.trim() !== ''
        ? config.applicationPasswordEnv.trim()
        : 'WP_APP_PASSWORD';
    const defaultStatus = config.defaultStatus ?? 'draft';
    if (!PUBLISH_STATUSES.includes(defaultStatus)) {
        throw new Error(`wordpress-publisher: config.defaultStatus must be one of ${PUBLISH_STATUSES.join(', ')}`);
    }
    const timeoutMs = config.timeoutMs ?? 15_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error('wordpress-publisher: config.timeoutMs must be a positive number');
    }
    const normalizedBaseUrl = baseUrl === '' ? undefined : normalizeBaseUrl(baseUrl);
    const auto = {
        baseUrl: normalizedBaseUrl ?? '',
        defaultStatus,
        autoInternalLinks: normalizeBoolean(config.autoInternalLinks, true, 'autoInternalLinks'),
        maxInternalLinks: normalizeInteger(config.maxInternalLinks, 4, 0, 10, 'maxInternalLinks'),
        relatedLinks: normalizeBoolean(config.relatedLinks, true, 'relatedLinks'),
        relatedSectionTitle: normalizeNonEmptyString(config.relatedSectionTitle, '相关阅读', 'relatedSectionTitle'),
        autoImage: normalizeBoolean(config.autoImage, true, 'autoImage'),
        insertInlineImage: normalizeBoolean(config.insertInlineImage, false, 'insertInlineImage'),
        setFeaturedImage: normalizeBoolean(config.setFeaturedImage, true, 'setFeaturedImage'),
        imageFallback: normalizeBoolean(config.imageFallback, true, 'imageFallback'),
        defaultImageAlt: normalizeNonEmptyString(config.defaultImageAlt, '观赏鸡图片', 'defaultImageAlt'),
        externalImages: normalizeBoolean(config.externalImages, true, 'externalImages'),
        externalImageMinWidth: normalizeInteger(config.externalImageMinWidth, 800, 400, 4000, 'externalImageMinWidth'),
        externalImageUserAgent: normalizeUserAgent(config.externalImageUserAgent, DEFAULT_EXTERNAL_IMAGE_USER_AGENT, 'externalImageUserAgent'),
        minAnchorLength: normalizeInteger(config.minAnchorLength, 2, 2, 30, 'minAnchorLength'),
        searchMaxPosts: normalizeInteger(config.searchMaxPosts, 300, 1, 2000, 'searchMaxPosts'),
        searchMaxMedia: normalizeInteger(config.searchMaxMedia, 300, 1, 2000, 'searchMaxMedia'),
        updateMediaAlt: normalizeBoolean(config.updateMediaAlt, true, 'updateMediaAlt'),
        topicGroups: normalizeTopicGroups(config.topicGroups),
        breeds: normalizeBreeds(config.breeds),
        excludePostIds: normalizeIdList(config.excludePostIds, 'excludePostIds'),
        excludeMediaIds: normalizeIdList(config.excludeImageIds, 'excludeImageIds'),
    };
    return {
        ...(normalizedBaseUrl === undefined ? {} : { baseUrl: normalizedBaseUrl }),
        ...(username === '' ? {} : { username }),
        applicationPasswordEnv,
        defaultStatus,
        timeoutMs,
        auto,
        registerSkill: normalizeBoolean(config.registerSkill, true, 'registerSkill'),
    };
}
function assertPositiveIds(value, name) {
    if (value === undefined)
        return;
    for (const id of value) {
        if (!Number.isSafeInteger(id) || id <= 0) {
            throw new Error(`${name} must contain positive integer IDs.`);
        }
    }
}
async function resolveCredential(ctx, ref) {
    const provider = ctx.get('credentials');
    if (provider !== undefined && provider !== null) {
        try {
            const hit = await provider.resolve(ref);
            if (typeof hit?.value === 'string' && hit.value.trim() !== '')
                return hit.value;
        }
        catch {
            // A missing or failing credential store falls back to the process environment.
        }
    }
    const fallback = process.env[ref];
    return typeof fallback === 'string' && fallback.trim() !== '' ? fallback : undefined;
}
async function resolveApplicationPassword(ctx, envName) {
    return resolveCredential(ctx, envName);
}
async function createPublisher(ctx, settings) {
    const baseUrlRaw = settings.baseUrl ?? await resolveCredential(ctx, 'WP_BASE_URL');
    const usernameRaw = settings.username ?? await resolveCredential(ctx, 'WP_USERNAME');
    if (baseUrlRaw === undefined || baseUrlRaw.trim() === '' || usernameRaw === undefined || usernameRaw.trim() === '') {
        throw new Error('wordpress-publisher: WordPress site is not configured. Set config.baseUrl and config.username, '
            + 'or save credential refs WP_BASE_URL and WP_USERNAME (environment variables with the same names also work).');
    }
    const baseUrl = normalizeBaseUrl(baseUrlRaw);
    try {
        const parsed = new URL(baseUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
            throw new Error('protocol');
    }
    catch {
        throw new Error(`wordpress-publisher: WordPress base URL is invalid: ${baseUrl}`);
    }
    const username = usernameRaw.trim();
    const password = await resolveApplicationPassword(ctx, settings.applicationPasswordEnv);
    return {
        publisher: new DshWpPublisher({
            baseUrl,
            username,
            applicationPasswordEnv: settings.applicationPasswordEnv,
            defaultStatus: settings.defaultStatus,
            timeoutMs: settings.timeoutMs,
            ...(password === undefined ? {} : { applicationPassword: password }),
        }),
        baseUrl,
        username,
    };
}
function registerAutomationSkill(ctx) {
    const skills = ctx.get('skills');
    if (typeof skills?.register !== 'function')
        return;
    const register = () => skills.register({
        ...AUTO_PUBLISH_SKILL,
        source: 'runtime',
    });
    try {
        if (typeof ctx.effect === 'function') {
            ;
            ctx.effect(register);
        }
        else {
            register();
        }
    }
    catch {
        // The skill is an optional convenience; tool registration must not fail because of it.
    }
}
export function apply(ctx, config = {}) {
    const settings = normalizeConfig(config);
    ctx.tools.register(defineTool({
        name: 'wordpress_test_connection',
        description: 'Verify the configured WordPress site and application password by reading the authenticated user. Does not change the site.',
        parameters: {},
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    connected: { type: 'boolean', required: true },
                    siteUrl: { type: 'string', required: true },
                    username: { type: 'string', required: true },
                    userId: { type: 'integer', required: true },
                    displayName: { type: 'string', required: true },
                    userSlug: { type: 'string', required: true },
                },
            },
            render(_args, value) {
                return [{
                        type: 'text',
                        text: 'WordPress connection OK\n'
                            + `Site: ${value.siteUrl}\n`
                            + `User: ${value.displayName || value.username} (@${value.username}, id ${value.userId})\n`,
                    }];
            },
        },
        timeoutMs: TOOL_TIMEOUT_MS,
        isConcurrencySafe: () => true,
        presentCall: () => ({ card: 'generic', title: 'Test WordPress connection', kind: 'read' }),
        async execute(_args, exec) {
            const { publisher, baseUrl, username } = await createPublisher(ctx, settings);
            const user = await publisher.verifyAuth(exec.signal);
            return {
                connected: true,
                siteUrl: baseUrl,
                username,
                userId: user.id,
                displayName: user.name,
                userSlug: user.slug,
            };
        },
    }));
    ctx.tools.register(defineTool({
        name: 'wordpress_publish_post',
        description: 'Create a WordPress post through the REST API with no automatic links or image search. Use wordpress_auto_publish_post when the article should receive automatic internal links and a matching ornamental-chicken image. Markdown content is converted to HTML by default. New posts default to draft; pass status publish only when the post should be public. Categories and tags are IDs from the WordPress site.',
        parameters: {
            title: { type: 'string', required: true, description: 'Post title.' },
            content: {
                type: 'string',
                required: true,
                description: 'Post body. Markdown is converted to HTML by default; use content_format "html" to send HTML unchanged.',
            },
            content_format: {
                type: 'string',
                enum: ['markdown', 'html'],
                description: 'Format of content. Defaults to markdown.',
            },
            status: {
                type: 'string',
                enum: PUBLISH_STATUSES,
                description: 'Post status. Defaults to the plugin defaultStatus (draft). Use publish only when the post should be public.',
            },
            slug: { type: 'string', description: 'Optional URL slug for the post.' },
            excerpt: { type: 'string', description: 'Optional short excerpt.' },
            categories: {
                type: 'array',
                items: { type: 'integer' },
                description: 'Category IDs. Omit to use the site default.',
            },
            tags: {
                type: 'array',
                items: { type: 'integer' },
                description: 'Tag IDs. Omit for no tags.',
            },
            featured_media: {
                type: 'integer',
                description: 'Existing WordPress media ID for the featured image. This tool does not upload media.',
            },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    id: { type: 'integer', required: true },
                    status: { type: 'string', required: true },
                    title: { type: 'string', required: true },
                    link: { type: 'string', required: true },
                    editLink: { type: 'string', required: true },
                },
            },
            render(_args, value) {
                return [{
                        type: 'text',
                        text: `Created WordPress post #${value.id}\n`
                            + `Title: ${value.title}\n`
                            + `Status: ${value.status}\n`
                            + `Link: ${value.link}\n`
                            + `Edit: ${value.editLink}`,
                    }];
            },
        },
        timeoutMs: TOOL_TIMEOUT_MS,
        presentCall(args) {
            const title = typeof args.title === 'string' && args.title.trim() !== ''
                ? args.title.trim().slice(0, 80)
                : undefined;
            return {
                card: 'generic',
                title: 'Publish WordPress post',
                kind: 'execute',
                ...(title === undefined ? {} : { rawInput: title }),
            };
        },
        async execute(args, exec) {
            if (args.title.trim() === '')
                throw new Error('title must not be empty.');
            if (args.content.trim() === '')
                throw new Error('content must not be empty.');
            assertPositiveIds(args.categories, 'categories');
            assertPositiveIds(args.tags, 'tags');
            if (args.featured_media !== undefined && args.featured_media < 0) {
                throw new Error('featured_media must be zero or a positive integer.');
            }
            const content = args.content_format === 'html'
                ? args.content
                : renderMarkdownToHtml(args.content);
            const { publisher, baseUrl } = await createPublisher(ctx, settings);
            const post = await publisher.createPost({
                title: args.title,
                content,
                ...(args.status === undefined ? {} : { status: args.status }),
                ...(args.slug === undefined ? {} : { slug: args.slug }),
                ...(args.excerpt === undefined ? {} : { excerpt: args.excerpt }),
                ...(args.categories === undefined ? {} : { categories: args.categories }),
                ...(args.tags === undefined ? {} : { tags: args.tags }),
                ...(args.featured_media === undefined ? {} : { featuredMedia: args.featured_media }),
                context: 'edit',
                signal: exec.signal,
            });
            return {
                id: post.id,
                status: post.status,
                title: post.title?.raw ?? args.title,
                link: post.link,
                editLink: `${baseUrl}/wp-admin/post.php?post=${post.id}&action=edit`,
            };
        },
    }));
    ctx.tools.register(defineTool({
        name: 'wordpress_auto_publish_post',
        description: 'Create or update a WordPress post and automatically optimize it: search published posts on the site, add up to max_internal_links internal links (inline where a safe anchor exists, otherwise a related-reading block), select a matching ornamental-chicken image, set it as the featured image, and optionally insert it into the body. Site media is preferred; when none matches, a clearly licensed CC BY, CC BY-SA, CC0 or public-domain Wikimedia Commons image can be found, uploaded with attribution and used. Markdown is converted to HTML by default. New posts default to draft. The application password stays in the DSH credential store or environment and is never stored in the post. Use dry_run to preview without writing.',
        parameters: {
            title: {
                type: 'string',
                description: 'Post title. Required for a new post; omit when updating to keep the current title.',
            },
            content: {
                type: 'string',
                description: 'Post body. Required for a new post; omit when updating to enhance the current body. Markdown by default.',
            },
            content_format: {
                type: 'string',
                enum: ['markdown', 'html'],
                description: 'Format of content. Defaults to markdown when content is supplied.',
            },
            post_id: {
                type: 'integer',
                description: 'Existing WordPress post ID to update. Omit to create a new post.',
            },
            status: {
                type: 'string',
                enum: PUBLISH_STATUSES,
                description: 'Post status. New posts default to the plugin defaultStatus (draft). Omit on update to keep the current status.',
            },
            slug: { type: 'string', description: 'Optional URL slug for the post.' },
            excerpt: { type: 'string', description: 'Optional short excerpt.' },
            categories: {
                type: 'array',
                items: { type: 'integer' },
                description: 'Category IDs. They also improve related-post search. Use wordpress_search_content to see category IDs.',
            },
            tags: {
                type: 'array',
                items: { type: 'integer' },
                description: 'Tag IDs. Omit on update to keep current tags.',
            },
            featured_media: {
                type: 'integer',
                description: 'Existing media ID to force as the featured image. 0 removes the featured image on update. Omit to preserve an existing image or let automatic image search choose one.',
            },
            auto_internal_links: {
                type: 'boolean',
                description: 'Search published posts and add internal links. Defaults to the plugin config (true).',
            },
            max_internal_links: {
                type: 'integer',
                description: 'Maximum new internal links (inline plus related-reading items), from 0 to 10. Defaults to the plugin config (4).',
            },
            auto_image: {
                type: 'boolean',
                description: 'Choose a matching ornamental-chicken image when the post has no featured image. Site media is preferred; external images may be used when configured. Defaults to the plugin config (true).',
            },
            external_image: {
                type: 'boolean',
                description: 'Allow a licensed external ornamental-chicken image to be uploaded when the site media library has no matching image. Defaults to the plugin config (true).',
            },
            insert_inline_image: {
                type: 'boolean',
                description: 'Also insert the selected image into the body when the body has no image. Defaults to the plugin config (false).',
            },
            set_featured_image: {
                type: 'boolean',
                description: 'Set the selected image as the featured image. Defaults to the plugin config (true).',
            },
            dry_run: {
                type: 'boolean',
                description: 'Preview the search, links and image choice without creating or updating posts and without uploading media. Defaults to false.',
            },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    applied: { type: 'boolean', required: true },
                    dryRun: { type: 'boolean', required: true },
                    operation: { type: 'string', enum: ['create', 'update'], required: true },
                    id: { type: 'integer' },
                    status: { type: 'string', required: true },
                    title: { type: 'string', required: true },
                    link: { type: 'string' },
                    editLink: { type: 'string' },
                    internalLinks: {
                        type: 'array',
                        required: true,
                        items: {
                            type: 'object',
                            additionalProperties: false,
                            properties: {
                                postId: { type: 'integer', required: true },
                                title: { type: 'string', required: true },
                                url: { type: 'string', required: true },
                                anchor: { type: 'string' },
                                inlined: { type: 'boolean', required: true },
                            },
                        },
                    },
                    image: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            mediaId: { type: 'integer', required: true },
                            url: { type: 'string', required: true },
                            alt: { type: 'string', required: true },
                            width: { type: 'integer' },
                            height: { type: 'integer' },
                            sourcePostId: { type: 'integer' },
                            sourcePostTitle: { type: 'string' },
                            matchedBreed: { type: 'string' },
                            match: { type: 'string', enum: ['breed', 'related', 'generic', 'manual'], required: true },
                            score: { type: 'number', required: true },
                            inlineInserted: { type: 'boolean', required: true },
                            featuredSet: { type: 'boolean', required: true },
                            altUpdated: { type: 'boolean', required: true },
                            external: {
                                type: 'object',
                                additionalProperties: false,
                                properties: {
                                    provider: { type: 'string', required: true },
                                    sourcePageUrl: { type: 'string', required: true },
                                    author: { type: 'string' },
                                    licenseName: { type: 'string', required: true },
                                    licenseUrl: { type: 'string' },
                                    attributionRequired: { type: 'boolean', required: true },
                                },
                            },
                        },
                    },
                    search: {
                        type: 'object',
                        required: true,
                        additionalProperties: false,
                        properties: {
                            postsScanned: { type: 'integer', required: true },
                            mediaScanned: { type: 'integer', required: true },
                            relatedPosts: { type: 'integer', required: true },
                            topics: { type: 'array', required: true, items: { type: 'string' } },
                            breeds: { type: 'array', required: true, items: { type: 'string' } },
                        },
                    },
                    warnings: { type: 'array', required: true, items: { type: 'string' } },
                },
            },
            render(_args, value) {
                const verb = value.dryRun ? 'Preview' : value.operation === 'create' ? 'Created' : 'Updated';
                const identity = value.id === undefined ? '' : ` #${value.id}`;
                const lines = [
                    `${verb} WordPress post${identity}`,
                    `Title: ${value.title}`,
                    `Status: ${value.status}`,
                ];
                if (value.dryRun)
                    lines.push('Dry run: no post or media was written.');
                if (value.link !== undefined)
                    lines.push(`Link: ${value.link}`);
                if (value.editLink !== undefined)
                    lines.push(`Edit: ${value.editLink}`);
                lines.push(`Search: ${value.search.postsScanned} posts, ${value.search.mediaScanned} media, ${value.search.relatedPosts} related candidates`);
                if (value.search.topics.length > 0)
                    lines.push(`Topics: ${value.search.topics.join('、')}`);
                if (value.search.breeds.length > 0)
                    lines.push(`Breeds: ${value.search.breeds.join('、')}`);
                if (value.internalLinks.length === 0) {
                    lines.push('Internal links: none added.');
                }
                else {
                    lines.push(`Internal links (${value.internalLinks.length}):`);
                    for (const link of value.internalLinks) {
                        lines.push(`- ${link.inlined ? 'inline' : 'related'}: ${link.anchor ?? link.title} → ${link.title} (#${link.postId})`);
                    }
                }
                if (value.image !== undefined) {
                    const labels = [
                        value.image.inlineInserted ? 'inline' : '',
                        value.image.featuredSet ? 'featured' : '',
                        value.image.altUpdated ? 'alt updated' : '',
                        value.image.external !== undefined ? 'external' : '',
                    ].filter(Boolean).join(', ');
                    const identity = value.image.mediaId > 0 ? `#${value.image.mediaId}` : 'external candidate';
                    lines.push(`Image: ${identity} ${value.image.alt} (${value.image.match}${labels === '' ? '' : `, ${labels}`})`);
                    if (value.image.external !== undefined) {
                        const source = [
                            value.image.external.provider,
                            value.image.external.licenseName,
                            ...(value.image.external.author === undefined ? [] : [value.image.external.author]),
                        ].join(' · ');
                        lines.push(`Image source: ${source}`);
                        if (value.image.external.sourcePageUrl !== undefined)
                            lines.push(`Source page: ${value.image.external.sourcePageUrl}`);
                        if (value.image.mediaId < 1)
                            lines.push('The external image was not uploaded because this was a preview.');
                    }
                }
                else {
                    lines.push('Image: none selected.');
                }
                if (value.warnings.length > 0) {
                    lines.push(`Warnings (${value.warnings.length}):`);
                    for (const warning of value.warnings)
                        lines.push(`- ${warning}`);
                }
                return [{ type: 'text', text: lines.join('\n') }];
            },
        },
        timeoutMs: AUTO_TOOL_TIMEOUT_MS,
        presentCall(args) {
            const title = typeof args.title === 'string' && args.title.trim() !== ''
                ? args.title.trim().slice(0, 80)
                : 'current post';
            return {
                card: 'generic',
                title: args.dry_run === true ? 'Preview WordPress auto publish' : 'Publish WordPress post with auto links and image',
                kind: args.dry_run === true ? 'read' : 'execute',
                rawInput: title,
            };
        },
        async execute(args, exec) {
            const isUpdate = args.post_id !== undefined;
            if (args.post_id !== undefined && (!Number.isSafeInteger(args.post_id) || args.post_id <= 0)) {
                throw new Error('post_id must be a positive integer.');
            }
            if (!isUpdate) {
                if (args.title === undefined || args.title.trim() === '')
                    throw new Error('A new post needs a non-empty title.');
                if (args.content === undefined || args.content.trim() === '')
                    throw new Error('A new post needs non-empty content.');
            }
            else if (args.title !== undefined && args.title.trim() === '') {
                throw new Error('title must not be empty when provided.');
            }
            assertPositiveIds(args.categories, 'categories');
            assertPositiveIds(args.tags, 'tags');
            if (args.featured_media !== undefined && args.featured_media < 0) {
                throw new Error('featured_media must be zero or a positive integer.');
            }
            if (args.max_internal_links !== undefined && (args.max_internal_links < 0 || args.max_internal_links > 10)) {
                throw new Error('max_internal_links must be between 0 and 10.');
            }
            const { publisher, baseUrl } = await createPublisher(ctx, settings);
            const autoArgs = {
                ...(args.title === undefined ? {} : { title: args.title }),
                ...(args.content === undefined ? {} : { content: args.content }),
                ...(args.content_format === undefined ? {} : { contentFormat: args.content_format }),
                ...(args.post_id === undefined ? {} : { postId: args.post_id }),
                ...(args.status === undefined ? {} : { status: args.status }),
                ...(args.slug === undefined ? {} : { slug: args.slug }),
                ...(args.excerpt === undefined ? {} : { excerpt: args.excerpt }),
                ...(args.categories === undefined ? {} : { categories: args.categories }),
                ...(args.tags === undefined ? {} : { tags: args.tags }),
                ...(args.featured_media === undefined ? {} : { featuredMedia: args.featured_media }),
                ...(args.auto_internal_links === undefined ? {} : { autoInternalLinks: args.auto_internal_links }),
                ...(args.max_internal_links === undefined ? {} : { maxInternalLinks: args.max_internal_links }),
                ...(args.auto_image === undefined ? {} : { autoImage: args.auto_image }),
                ...(args.external_image === undefined ? {} : { externalImage: args.external_image }),
                ...(args.insert_inline_image === undefined ? {} : { insertInlineImage: args.insert_inline_image }),
                ...(args.set_featured_image === undefined ? {} : { setFeaturedImage: args.set_featured_image }),
                ...(args.dry_run === undefined ? {} : { dryRun: args.dry_run }),
            };
            return autoPublishPost(publisher, { ...settings.auto, baseUrl }, autoArgs, exec.signal);
        },
    }));
    ctx.tools.register(defineTool({
        name: 'wordpress_search_content',
        description: 'Read-only search of the configured WordPress site. Finds published posts and media by keyword, plus category IDs. Use it to inspect the site before choosing categories or to review what the automatic publisher can link to.',
        parameters: {
            query: {
                type: 'string',
                description: 'Keywords to search. An empty query lists recent posts and media.',
            },
            max_results: {
                type: 'integer',
                description: 'Maximum posts and media to return, from 1 to 20. Defaults to 8.',
            },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    query: { type: 'string', required: true },
                    posts: {
                        type: 'array',
                        required: true,
                        items: {
                            type: 'object',
                            additionalProperties: false,
                            properties: {
                                id: { type: 'integer', required: true },
                                title: { type: 'string', required: true },
                                link: { type: 'string', required: true },
                                categories: { type: 'array', required: true, items: { type: 'integer' } },
                                featuredMedia: { type: 'integer', required: true },
                                date: { type: 'string', required: true },
                            },
                        },
                    },
                    media: {
                        type: 'array',
                        required: true,
                        items: {
                            type: 'object',
                            additionalProperties: false,
                            properties: {
                                id: { type: 'integer', required: true },
                                title: { type: 'string', required: true },
                                url: { type: 'string', required: true },
                                alt: { type: 'string', required: true },
                            },
                        },
                    },
                    categories: {
                        type: 'array',
                        required: true,
                        items: {
                            type: 'object',
                            additionalProperties: false,
                            properties: {
                                id: { type: 'integer', required: true },
                                name: { type: 'string', required: true },
                                count: { type: 'integer', required: true },
                            },
                        },
                    },
                },
            },
            render(_args, value) {
                const lines = [`WordPress site search${value.query === '' ? '' : ` for “${value.query}”`}:`];
                lines.push(`Posts (${value.posts.length}):`);
                for (const post of value.posts) {
                    lines.push(`- #${post.id} ${post.title} — ${post.link} — categories ${post.categories.join(',') || 'none'}`);
                }
                if (value.posts.length === 0)
                    lines.push('- none');
                lines.push(`Media (${value.media.length}):`);
                for (const image of value.media) {
                    lines.push(`- #${image.id} ${image.alt || image.title || '(no alt)'} — ${image.url}`);
                }
                if (value.media.length === 0)
                    lines.push('- none');
                lines.push(`Categories (${value.categories.length}):`);
                if (value.categories.length === 0)
                    lines.push('- none');
                for (const category of value.categories) {
                    lines.push(`- ${category.id} ${category.name} (${category.count})`);
                }
                return [{ type: 'text', text: lines.join('\n') }];
            },
        },
        timeoutMs: TOOL_TIMEOUT_MS,
        isConcurrencySafe: () => true,
        presentCall(args) {
            const query = typeof args.query === 'string' && args.query.trim() !== ''
                ? args.query.trim().slice(0, 60)
                : 'recent site content';
            return { card: 'generic', title: 'Search WordPress content', kind: 'read', rawInput: query };
        },
        async execute(args, exec) {
            const query = (args.query ?? '').trim();
            const limit = args.max_results ?? 8;
            if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
                throw new Error('max_results must be an integer between 1 and 20.');
            }
            const { publisher } = await createPublisher(ctx, settings);
            const [postResult, mediaResult, rawCategories] = await Promise.all([
                publisher.listPosts({
                    perPage: limit,
                    status: 'publish',
                    ...(query === '' ? {} : { search: query }),
                    ...(query === '' ? { orderby: 'date' } : { orderby: 'relevance' }),
                    order: 'desc',
                    fields: ['id', 'title', 'link', 'categories', 'featured_media', 'date'],
                    signal: exec.signal,
                }),
                publisher.listMedia({
                    perPage: limit,
                    ...(query === '' ? {} : { search: query }),
                    mediaType: 'image',
                    orderby: 'date',
                    order: 'desc',
                    fields: ['id', 'title', 'alt_text', 'source_url'],
                    signal: exec.signal,
                }),
                publisher.listCategories({ perPage: 100, signal: exec.signal }),
            ]);
            return {
                query,
                posts: postResult.posts.map((post) => ({
                    id: post.id,
                    title: plainText(post.title.rendered),
                    link: post.link,
                    categories: post.categories ?? [],
                    featuredMedia: post.featured_media ?? 0,
                    date: post.date ?? '',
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
        },
    }));
    if (settings.registerSkill)
        registerAutomationSkill(ctx);
}
