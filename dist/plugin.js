/**
 * DeepSeek Harness Host entry for @liehong/dsh-wordpress-publisher.
 *
 * The four public tools keep their historical names and now share one optional
 * `siteId` selector. Tool handlers delegate site selection, credential refs,
 * draft defaults, idempotency and adapter dispatch to PublisherRuntime.
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { ARTICLE_STATUSES } from './article.js';
import { normalizeConfig } from './config.js';
import { PublisherRuntime } from './runtime.js';
import { AUTO_PUBLISH_SKILL } from './skill.js';
export const name = 'wordpress-publisher';
export const inject = ['tools'];
const TOOL_TIMEOUT_MS = 120_000;
const AUTO_TOOL_TIMEOUT_MS = 180_000;
const PUBLISH_STATUSES = ARTICLE_STATUSES;
function assertTaxonomyRefs(values, name) {
    if (values === undefined)
        return;
    for (const value of values) {
        if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) {
            throw new Error(`${name} must contain only non-negative integer IDs or non-empty strings.`);
        }
        if (typeof value === 'string' && value.trim() === '') {
            throw new Error(`${name} must contain only non-negative integer IDs or non-empty strings.`);
        }
    }
}
function assertFeaturedMedia(value, name) {
    if (value === undefined)
        return;
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) {
        throw new Error(`${name} must be zero or a positive integer, or a non-empty string.`);
    }
    if (typeof value === 'string' && value.trim() === '') {
        throw new Error(`${name} must be zero or a positive integer, or a non-empty string.`);
    }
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
    const runtime = new PublisherRuntime(ctx, settings);
    ctx.tools.register(defineTool({
        name: 'wordpress_test_connection',
        description: 'Verify the selected site adapter and its credential refs. Omit siteId to use the default site. Returns the available site IDs and whether the site is writable; does not change content.',
        parameters: {
            siteId: {
                type: 'string',
                description: 'Configured site ID. Omit to use the default site. The result lists all available sites.',
            },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    connected: { type: 'boolean', required: true },
                    siteId: { type: 'string', required: true },
                    adapter: { type: 'string', enum: ['wordpress', 'rest', 'static-git'], required: true },
                    label: { type: 'string' },
                    siteUrl: { type: 'string' },
                    writable: { type: 'boolean', required: true },
                    message: { type: 'string' },
                    username: { type: 'string' },
                    userId: { oneOf: [{ type: 'integer' }, { type: 'string' }] },
                    displayName: { type: 'string' },
                    userSlug: { type: 'string' },
                    availableSites: {
                        type: 'array',
                        required: true,
                        items: {
                            type: 'object',
                            additionalProperties: false,
                            properties: {
                                siteId: { type: 'string', required: true },
                                adapter: { type: 'string', enum: ['wordpress', 'rest', 'static-git'], required: true },
                                label: { type: 'string' },
                                default: { type: 'boolean', required: true },
                                enabled: { type: 'boolean', required: true },
                            },
                        },
                    },
                },
            },
            render(_args, value) {
                const lines = [
                    `Site connection OK: ${value.siteId} (${value.adapter})`,
                    ...(value.siteUrl === undefined ? [] : [`Site: ${value.siteUrl}`]),
                    `Writable: ${value.writable ? 'yes' : 'no'}`,
                ];
                if (value.userId !== undefined) {
                    lines.push(`User: ${value.displayName || value.username || value.userId}${value.username === undefined ? '' : ` (@${value.username}, id ${value.userId})`}`);
                }
                if (value.message !== undefined)
                    lines.push(`Message: ${value.message}`);
                lines.push(`Available sites: ${value.availableSites.map((site) => `${site.siteId}${site.default ? '*' : ''} (${site.adapter}${site.enabled ? '' : ', disabled'})`).join(', ')}`);
                return [{ type: 'text', text: `${lines.join('\n')}\n` }];
            },
        },
        timeoutMs: TOOL_TIMEOUT_MS,
        isConcurrencySafe: () => true,
        presentCall(args) {
            return {
                card: 'generic',
                title: 'Test site connection',
                kind: 'read',
                rawInput: args.siteId ?? 'default site',
            };
        },
        async execute(args, exec) {
            const connection = await runtime.testConnection(args.siteId, exec.signal);
            const user = connection.user;
            return {
                connected: connection.connected,
                siteId: connection.siteId,
                adapter: connection.adapter,
                ...(connection.label === undefined ? {} : { label: connection.label }),
                ...(connection.siteUrl === undefined ? {} : { siteUrl: connection.siteUrl }),
                writable: connection.writable,
                ...(connection.message === undefined ? {} : { message: connection.message }),
                ...(user?.username === undefined ? {} : { username: user.username }),
                ...(user === undefined ? {} : { userId: user.id }),
                ...(user?.displayName === undefined ? {} : { displayName: user.displayName }),
                ...(user?.slug === undefined ? {} : { userSlug: user.slug }),
                availableSites: connection.availableSites,
            };
        },
    }));
    ctx.tools.register(defineTool({
        name: 'wordpress_publish_post',
        description: 'Create a post through the selected site adapter with no automatic links or image search. Use wordpress_auto_publish_post when automatic optimization is wanted. Markdown is converted to HTML by default. New posts default to draft. WordPress categories and tags are numeric IDs; other adapters may accept strings. The site is selected with siteId.',
        parameters: {
            siteId: {
                type: 'string',
                description: 'Configured site ID. Omit to use the default site. Use wordpress_test_connection to list available sites.',
            },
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
                description: 'Post status. Defaults to the site default (draft). Use publish only when the post should be public.',
            },
            slug: { type: 'string', description: 'Optional URL slug for the post.' },
            excerpt: { type: 'string', description: 'Optional short excerpt.' },
            categories: {
                type: 'array',
                items: { oneOf: [{ type: 'integer' }, { type: 'string' }] },
                description: 'Category IDs or names. WordPress accepts numeric category IDs; other adapters may accept strings. Omit to use the site default.',
            },
            tags: {
                type: 'array',
                items: { oneOf: [{ type: 'integer' }, { type: 'string' }] },
                description: 'Tag IDs or names. WordPress accepts numeric tag IDs. Omit for no tags.',
            },
            featured_media: {
                oneOf: [{ type: 'integer' }, { type: 'string' }],
                description: 'Existing media ID for the featured image. This tool does not upload media.',
            },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    id: { oneOf: [{ type: 'integer' }, { type: 'string' }], required: true },
                    status: { type: 'string', required: true },
                    title: { type: 'string', required: true },
                    link: { type: 'string' },
                    editLink: { type: 'string' },
                    siteId: { type: 'string', required: true },
                    adapter: { type: 'string', enum: ['wordpress', 'rest', 'static-git'], required: true },
                    deduplicated: { type: 'boolean' },
                    warnings: { type: 'array', items: { type: 'string' } },
                },
            },
            render(_args, value) {
                const kind = value.adapter === 'wordpress' ? 'WordPress post' : 'post';
                const lines = [
                    `${value.deduplicated === true ? 'Reused' : 'Created'} ${kind} #${value.id} on site ${value.siteId} (${value.adapter})`,
                    `Title: ${value.title}`,
                    `Status: ${value.status}`,
                ];
                if (value.deduplicated === true)
                    lines.push('Idempotent replay: no new post was created.');
                if (value.link !== undefined)
                    lines.push(`Link: ${value.link}`);
                if (value.editLink !== undefined)
                    lines.push(`Edit: ${value.editLink}`);
                for (const warning of value.warnings ?? [])
                    lines.push(`Warning: ${warning}`);
                return [{ type: 'text', text: lines.join('\n') }];
            },
        },
        timeoutMs: TOOL_TIMEOUT_MS,
        presentCall(args) {
            const title = typeof args.title === 'string' && args.title.trim() !== ''
                ? args.title.trim().slice(0, 80)
                : undefined;
            return {
                card: 'generic',
                title: 'Publish post',
                kind: 'execute',
                ...(title === undefined
                    ? (args.siteId === undefined ? {} : { rawInput: args.siteId })
                    : { rawInput: args.siteId === undefined ? title : `${args.siteId}: ${title}` }),
            };
        },
        async execute(args, exec) {
            if (args.title.trim() === '')
                throw new Error('title must not be empty.');
            if (args.content.trim() === '')
                throw new Error('content must not be empty.');
            assertTaxonomyRefs(args.categories, 'categories');
            assertTaxonomyRefs(args.tags, 'tags');
            assertFeaturedMedia(args.featured_media, 'featured_media');
            const result = await runtime.publish(args.siteId, {
                title: args.title,
                content: args.content,
                ...(args.content_format === undefined ? {} : { contentFormat: args.content_format }),
                ...(args.status === undefined ? {} : { status: args.status }),
                ...(args.slug === undefined ? {} : { slug: args.slug }),
                ...(args.excerpt === undefined ? {} : { excerpt: args.excerpt }),
                ...(args.categories === undefined ? {} : { categories: args.categories }),
                ...(args.tags === undefined ? {} : { tags: args.tags }),
                ...(args.featured_media === undefined ? {} : { featuredMedia: args.featured_media }),
            }, exec.signal);
            return {
                id: result.id,
                status: result.status,
                title: result.title,
                ...(result.link === undefined ? {} : { link: result.link }),
                ...(result.editLink === undefined ? {} : { editLink: result.editLink }),
                siteId: result.siteId,
                adapter: result.adapter,
                ...(result.deduplicated === true ? { deduplicated: true } : {}),
                ...(result.warnings === undefined ? {} : { warnings: result.warnings }),
            };
        },
    }));
    ctx.tools.register(defineTool({
        name: 'wordpress_auto_publish_post',
        description: 'Create or update a post and automatically optimize it when the adapter supports it: search published posts, add up to max_internal_links internal links (inline or a related-reading block), select a matching ornamental-chicken image, set it as the featured image, and optionally insert it into the body. Site media is preferred; a clearly licensed CC BY, CC BY-SA, CC0 or public-domain Wikimedia Commons image can be found, uploaded with attribution and used. Automatic links and images are implemented for WordPress adapters; other adapters publish without them and report a warning. Markdown is converted to HTML by default. New posts default to draft. Select a site with siteId. The application password stays in the DSH credential store or environment. Use dry_run to preview without writing.',
        parameters: {
            siteId: {
                type: 'string',
                description: 'Configured site ID. Omit to use the default site. Use wordpress_test_connection to list available sites.',
            },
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
                oneOf: [{ type: 'integer' }, { type: 'string' }],
                description: 'Existing post ID to update. Omit to create a new post.',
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
                items: { oneOf: [{ type: 'integer' }, { type: 'string' }] },
                description: 'Category IDs or names. They also improve related-post search for WordPress. Use wordpress_search_content to see category IDs.',
            },
            tags: {
                type: 'array',
                items: { oneOf: [{ type: 'integer' }, { type: 'string' }] },
                description: 'Tag IDs or names. Omit on update to keep current tags.',
            },
            featured_media: {
                oneOf: [{ type: 'integer' }, { type: 'string' }],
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
                    id: { oneOf: [{ type: 'integer' }, { type: 'string' }] },
                    status: { type: 'string', required: true },
                    title: { type: 'string', required: true },
                    siteId: { type: 'string', required: true },
                    adapter: { type: 'string', enum: ['wordpress', 'rest', 'static-git'], required: true },
                    deduplicated: { type: 'boolean' },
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
                const kind = value.adapter === 'wordpress' ? 'WordPress post' : 'post';
                const lines = [
                    `${verb} ${kind}${identity} on site ${value.siteId} (${value.adapter})`,
                    `Title: ${value.title}`,
                    `Status: ${value.status}`,
                ];
                if (value.deduplicated === true)
                    lines.push('Idempotent replay: no new post was written.');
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
                title: args.dry_run === true ? 'Preview auto publish' : 'Publish post with auto links and image',
                kind: args.dry_run === true ? 'read' : 'execute',
                rawInput: title,
            };
        },
        async execute(args, exec) {
            const isUpdate = args.post_id !== undefined;
            if (args.post_id !== undefined) {
                const invalidNumber = typeof args.post_id === 'number' && (!Number.isSafeInteger(args.post_id) || args.post_id <= 0);
                const invalidString = typeof args.post_id === 'string' && args.post_id.trim() === '';
                if (invalidNumber || invalidString)
                    throw new Error('post_id must be a positive integer or a non-empty string.');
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
            assertTaxonomyRefs(args.categories, 'categories');
            assertTaxonomyRefs(args.tags, 'tags');
            assertFeaturedMedia(args.featured_media, 'featured_media');
            if (args.max_internal_links !== undefined && (args.max_internal_links < 0 || args.max_internal_links > 10)) {
                throw new Error('max_internal_links must be between 0 and 10.');
            }
            const request = {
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
            return runtime.autoPublish(args.siteId, request, exec.signal);
        },
    }));
    ctx.tools.register(defineTool({
        name: 'wordpress_search_content',
        description: 'Read-only search of the selected site. Finds published posts and media by keyword, plus category references where the adapter supports them. Use it to inspect a site before choosing categories or reviewing link targets. WordPress implements full search; other adapters may return fewer fields or report that search is unsupported.',
        parameters: {
            siteId: {
                type: 'string',
                description: 'Configured site ID. Omit to use the default site. Use wordpress_test_connection to list available sites.',
            },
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
                    siteId: { type: 'string', required: true },
                    query: { type: 'string', required: true },
                    posts: {
                        type: 'array',
                        required: true,
                        items: {
                            type: 'object',
                            additionalProperties: false,
                            properties: {
                                id: { oneOf: [{ type: 'integer' }, { type: 'string' }], required: true },
                                title: { type: 'string', required: true },
                                link: { type: 'string', required: true },
                                categories: { type: 'array', required: true, items: { oneOf: [{ type: 'integer' }, { type: 'string' }] } },
                                featuredMedia: { oneOf: [{ type: 'integer' }, { type: 'string' }] },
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
                                id: { oneOf: [{ type: 'integer' }, { type: 'string' }], required: true },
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
                                id: { oneOf: [{ type: 'integer' }, { type: 'string' }], required: true },
                                name: { type: 'string', required: true },
                                count: { type: 'integer', required: true },
                            },
                        },
                    },
                },
            },
            render(_args, value) {
                const lines = [`Site ${value.siteId} search${value.query === '' ? '' : ` for “${value.query}”`}:`];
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
            return { card: 'generic', title: 'Search site content', kind: 'read', rawInput: args.siteId === undefined ? query : `${args.siteId}: ${query}` };
        },
        async execute(args, exec) {
            const query = (args.query ?? '').trim();
            const limit = args.max_results ?? 8;
            if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
                throw new Error('max_results must be an integer between 1 and 20.');
            }
            const result = await runtime.search(args.siteId, query, limit, exec.signal);
            return {
                siteId: result.siteId,
                query: result.query,
                posts: result.posts.map((post) => ({
                    id: post.id,
                    title: post.title,
                    link: post.link,
                    categories: post.categories,
                    ...(post.featuredMedia === undefined ? {} : { featuredMedia: post.featuredMedia }),
                    date: post.date ?? '',
                })),
                media: result.media.map((item) => ({
                    id: item.id,
                    title: item.title,
                    url: item.url,
                    alt: item.alt,
                })),
                categories: result.categories.map((category) => ({
                    id: category.id,
                    name: category.name,
                    count: category.count,
                })),
            };
        },
    }));
    if (settings.registerSkill)
        registerAutomationSkill(ctx);
}
