/**
 * Plugin configuration normalization. This is intentionally strict: a typo in
 * a publishing option must fail at load time instead of changing behavior in a
 * scheduled job silently.
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEFAULT_BREEDS, DEFAULT_TOPIC_GROUPS, } from './automation.js';
import { ARTICLE_STATUSES } from './article.js';
import { DEFAULT_EXTERNAL_IMAGE_USER_AGENT } from './external-images.js';
import { assertHttpBaseUrl } from './url.js';
import { dshHome, resolveSites, } from './sites.js';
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
function resolveUserPath(value) {
    if (value === '~')
        return homedir();
    if (value.startsWith('~/') || value.startsWith('~\\')) {
        return join(homedir(), value.slice(2));
    }
    return resolve(value);
}
function normalizeIdempotency(value) {
    if (value === false) {
        return {
            enabled: false,
            file: join(dshHome(), 'wordpress-publisher', 'idempotency.json'),
            maxRecords: 1000,
        };
    }
    if (value === undefined || value === true) {
        return {
            enabled: true,
            file: join(dshHome(), 'wordpress-publisher', 'idempotency.json'),
            maxRecords: 1000,
        };
    }
    if (value === null || typeof value !== 'object') {
        throw new Error('wordpress-publisher: config.idempotency must be a boolean or an object');
    }
    const enabled = normalizeBoolean(value.enabled, true, 'idempotency.enabled');
    if (value.file !== undefined && (typeof value.file !== 'string' || value.file.trim() === '')) {
        throw new Error('wordpress-publisher: config.idempotency.file must be a non-empty string');
    }
    const file = value.file === undefined
        ? join(dshHome(), 'wordpress-publisher', 'idempotency.json')
        : resolveUserPath(value.file);
    const maxRecords = normalizeInteger(value.maxRecords, 1000, 1, 100_000, 'idempotency.maxRecords');
    return { enabled, file, maxRecords };
}
export function normalizeConfig(config) {
    if (config === null || typeof config !== 'object') {
        throw new Error('wordpress-publisher: config must be an object');
    }
    const baseUrl = typeof config.baseUrl === 'string' ? config.baseUrl.trim() : '';
    const username = typeof config.username === 'string' ? config.username.trim() : '';
    const applicationPasswordEnv = typeof config.applicationPasswordEnv === 'string' && config.applicationPasswordEnv.trim() !== ''
        ? config.applicationPasswordEnv.trim()
        : 'WP_APP_PASSWORD';
    const defaultStatus = config.defaultStatus ?? 'draft';
    if (!ARTICLE_STATUSES.includes(defaultStatus)) {
        throw new Error(`wordpress-publisher: config.defaultStatus must be one of ${ARTICLE_STATUSES.join(', ')}`);
    }
    const timeoutMs = config.timeoutMs ?? 15_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error('wordpress-publisher: config.timeoutMs must be a positive number');
    }
    const normalizedBaseUrl = baseUrl === '' ? undefined : assertHttpBaseUrl(baseUrl, 'wordpress-publisher: config.baseUrl');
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
    if (config.defaultStatus !== undefined && typeof config.defaultStatus !== 'string') {
        throw new Error(`wordpress-publisher: config.defaultStatus must be one of ${ARTICLE_STATUSES.join(', ')}`);
    }
    if (config.sitesFile !== undefined && (typeof config.sitesFile !== 'string' || config.sitesFile.trim() === '')) {
        throw new Error('wordpress-publisher: config.sitesFile must be a non-empty string');
    }
    if (config.defaultSiteId !== undefined && (typeof config.defaultSiteId !== 'string' || config.defaultSiteId.trim() === '')) {
        throw new Error('wordpress-publisher: config.defaultSiteId must be a non-empty string');
    }
    const resolvedSites = resolveSites({
        sites: config.sites,
        ...(config.sitesFile === undefined ? {} : { sitesFile: config.sitesFile }),
        ...(config.defaultSiteId === undefined ? {} : { defaultSiteId: config.defaultSiteId }),
        legacy: {
            ...(normalizedBaseUrl === undefined ? {} : { baseUrl: normalizedBaseUrl }),
            ...(username === '' ? {} : { username }),
            applicationPasswordEnv,
            defaultStatus,
            timeoutMs,
        },
    });
    return {
        ...(normalizedBaseUrl === undefined ? {} : { baseUrl: normalizedBaseUrl }),
        ...(username === '' ? {} : { username }),
        applicationPasswordEnv,
        defaultStatus,
        timeoutMs,
        sites: resolvedSites.sites,
        ...(resolvedSites.defaultSiteId === undefined ? {} : { defaultSiteId: resolvedSites.defaultSiteId }),
        idempotency: normalizeIdempotency(config.idempotency),
        auto,
        registerSkill: normalizeBoolean(config.registerSkill, true, 'registerSkill'),
    };
}
