/**
 * Licensed external image search for the automatic WordPress publisher.
 *
 * The provider is Wikimedia Commons. Only images with a clearly identified
 * Creative Commons Attribution / Attribution-ShareAlike or public-domain
 * license are eligible. The module downloads a bounded-size thumbnail through
 * an allow-listed image host; upload and publishing stay in auto-publish.ts.
 */
import { createHash } from 'node:crypto';
import { plainText, } from './automation.js';
export const DEFAULT_EXTERNAL_IMAGE_USER_AGENT = '@liehong/dsh-wordpress-publisher/2.1.0 (https://www.npmjs.com/package/@liehong/dsh-wordpress-publisher)';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const COMMONS_REST_SEARCH = 'https://commons.wikimedia.org/w/rest.php/v1/search/page';
const COMMONS_PROVIDER = 'Wikimedia Commons';
const FALLBACK_GENERIC_QUERIES = ['ornamental chicken', 'fancy chicken'];
const API_TIMEOUT_MS = 12_000;
const SEARCH_BUDGET_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 20_000;
const DEFAULT_REQUEST_DELAY_MS = 300;
const DEFAULT_MIN_WIDTH = 800;
const MAX_SEARCH_RESULTS = 12;
const MAX_IMAGEINFO_TITLES = 40;
const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const GENERIC_QUERY_TOKENS = new Set([
    'a',
    'an',
    'and',
    'bantam',
    'bird',
    'birds',
    'breed',
    'breeds',
    'chicken',
    'chickens',
    'cock',
    'cocks',
    'domestic',
    'fancy',
    'fowl',
    'fowls',
    'hen',
    'hens',
    'of',
    'ornamental',
    'pet',
    'poultry',
    'rooster',
    'roosters',
    'the',
    'variety',
    'varieties',
]);
const NEGATIVE_IDENTITY_PATTERNS = [
    /(?:^|[^a-z0-9])not\s+(?:a|an|the)(?=$|[^a-z0-9])/i,
    /(?:^|[^a-z0-9])(?:is|are|was|were)\s+not\s+(?:a|an|the)(?=$|[^a-z0-9])/i,
    /(?:^|[^a-z0-9])n['’]t\s+(?:a|an|the)(?=$|[^a-z0-9])/i,
    /\bn['’]est\s+pas\b/i,
    /\bkein(?:e|en|er|es)?\b/i,
    /\bno\s+es\b/i,
];
const REJECTED_TEXT_PATTERNS = [
    /\b(?:broth|soup|stew|roast(?:ed)?|grilled?|fried|recipe(?:s)?|dumplings?|curry|hot\s?pot|dish|meal|cooked|slaughter(?:ed)?|butcher(?:ed)?|carcass)\b/i,
    /\b(?:cockfight(?:ing)?|cock-fighting|arena|blood)\b/i,
];
const ILLUSTRATION_PATTERN = /\b(?:illustration|illustrated|lithograph(?:y)?|engraving|etching|drawing|painting|watercolou?r|vintage|poster|cigarette\s+card|bookplate|print)\b/i;
const EGG_PATTERN = /(?:种蛋|孵化|照蛋|翻蛋|出雏|\beggs?\b|\bincubat(?:or|ion|ing)\b|\bhatch(?:ing)?\b)/i;
const CHICK_PATTERN = /(?:雏鸡|小鸡|\bchicks?\b|\bchick\b|\bbaby\s+chick\b)/i;
const CHICK_TOPIC_PATTERN = /(?:雏鸡|育雏|小鸡|chick|brooder)/i;
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
function clamp(value, minimum, maximum) {
    if (!Number.isFinite(value))
        return minimum;
    return Math.min(maximum, Math.max(minimum, Math.trunc(value)));
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}
function uniqueStrings(values) {
    const seen = new Set();
    const unique = [];
    for (const value of values) {
        const trimmed = value.trim();
        if (trimmed === '')
            continue;
        const key = trimmed.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        unique.push(trimmed);
    }
    return unique;
}
function normalizedForMatch(value) {
    return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}
function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function tokenPattern(token) {
    const escaped = escapeRegExp(token);
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:s|es)?(?=$|[^a-z0-9])`, 'i');
}
function distinctiveTokens(term) {
    const normalized = normalizedForMatch(term);
    const latin = normalized.match(/[a-z0-9]+/g) ?? [];
    if (latin.length > 0) {
        return uniqueStrings(latin
            .filter((token) => token.length >= 2 && !GENERIC_QUERY_TOKENS.has(token))
            .map((token) => normalizedForMatch(token)));
    }
    const parts = normalized.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const cjk = [];
    for (const part of parts) {
        const stripped = part.replace(/观赏鸡/gu, '').replace(/鸡$/u, '');
        if (stripped.length >= 2)
            cjk.push(stripped);
    }
    return uniqueStrings(cjk);
}
function withChickenSuffix(term) {
    const trimmed = term.trim().replace(/\s+/g, ' ');
    if (trimmed === '')
        return trimmed;
    if (/(?:鸡|chicken|bantam|pheasant|fowl|poultry)/i.test(trimmed))
        return trimmed;
    return `${trimmed} chicken`;
}
function dedicatedBreed(profile, settings) {
    const name = profile.primaryBreed ?? (profile.breeds.length === 1 ? profile.breeds[0] : undefined);
    if (name === undefined)
        return undefined;
    return settings.breeds.find((breed) => breed.name === name);
}
/**
 * Build the deterministic query sequence for Wikimedia Commons. A title-level
 * (or sole) breed gets up to two distinctive searches; generic searches are
 * appended only when the caller allows a fallback.
 */
export function planExternalImageQueries(profile, settings, allowGeneric) {
    const queries = [];
    const keys = new Set();
    const breed = dedicatedBreed(profile, settings);
    if (breed !== undefined) {
        const rawTerms = breed.searchTerms?.filter((term) => term.trim() !== '');
        const terms = uniqueStrings(rawTerms && rawTerms.length > 0 ? rawTerms : [breed.name, ...breed.aliases]).slice(0, 2);
        for (const term of terms) {
            const requiredTokens = distinctiveTokens(term);
            if (requiredTokens.length === 0)
                continue;
            const query = withChickenSuffix(term);
            const key = query.toLowerCase();
            if (keys.has(key))
                continue;
            keys.add(key);
            queries.push({
                query,
                kind: 'breed',
                breed: breed.name,
                requiredTokens,
            });
        }
    }
    if (allowGeneric) {
        for (const query of FALLBACK_GENERIC_QUERIES) {
            const key = query.toLowerCase();
            if (keys.has(key))
                continue;
            keys.add(key);
            queries.push({ query, kind: 'generic', requiredTokens: [] });
        }
    }
    return queries;
}
function safeUrl(value, protocols = ['https:', 'http:']) {
    try {
        const url = new URL(value);
        if (!protocols.includes(url.protocol))
            return undefined;
        return url.toString();
    }
    catch {
        return undefined;
    }
}
/** A Wikimedia image host must remain on Wikimedia infrastructure. */
function isAllowedImageHost(value) {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && (url.hostname === 'wikimedia.org' || url.hostname.endsWith('.wikimedia.org'));
    }
    catch {
        return false;
    }
}
function stripUtm(url) {
    try {
        const parsed = new URL(url);
        for (const key of [...parsed.searchParams.keys()]) {
            if (key.toLowerCase().startsWith('utm_'))
                parsed.searchParams.delete(key);
        }
        return parsed.toString();
    }
    catch {
        return url;
    }
}
function classifyLicenseValue(value) {
    const normalized = value.normalize('NFKD').replace(/\s+/g, ' ').trim();
    if (normalized === '')
        return undefined;
    const canonical = normalized.replace(/[-_]+/g, ' ');
    if (/(?:^|\s)(?:nc|nd)(?=\s|$)/i.test(canonical) || /non\s*commercial|no\s*deriv/i.test(canonical)) {
        return undefined;
    }
    if (/^cc0(?:\b|$)/i.test(canonical))
        return { kind: 'cc0', attributionRequired: false };
    if (/^(?:public\s+domain|pd|pdm)(?:\b|$)/i.test(canonical)) {
        return { kind: 'public-domain', attributionRequired: false };
    }
    if (/^(?:creative\s+commons\s+)?attribution\s+sharealike\b/i.test(canonical)) {
        return { kind: 'cc-by-sa', attributionRequired: true };
    }
    if (/^(?:creative\s+commons\s+)?attribution\b/i.test(canonical)) {
        return { kind: 'cc-by', attributionRequired: true };
    }
    if (/^cc\s+by\s+sa\b/i.test(canonical)) {
        return { kind: 'cc-by-sa', attributionRequired: true };
    }
    if (/^cc\s+by\b/i.test(canonical)) {
        return { kind: 'cc-by', attributionRequired: true };
    }
    return undefined;
}
/**
 * Accept only clearly identified CC0, public-domain, CC BY and CC BY-SA
 * licenses. NonCommercial, NoDerivatives, GFDL and unknown licenses are
 * rejected rather than guessed at.
 */
export function classifyLicense(shortName, licenseUrl) {
    const name = plainText(shortName).trim();
    const classification = classifyLicenseValue(name);
    if (classification === undefined)
        return undefined;
    const cleanUrl = licenseUrl === undefined ? undefined : safeUrl(plainText(licenseUrl));
    return {
        name,
        ...(cleanUrl === undefined ? {} : { url: cleanUrl }),
        ...classification,
    };
}
function commonsPageText(title, description, author, credit) {
    return normalizedForMatch(plainText([title, description, author, credit].join(' ')));
}
function hasRejectedText(text) {
    if (NEGATIVE_IDENTITY_PATTERNS.some((pattern) => pattern.test(text)))
        return true;
    return REJECTED_TEXT_PATTERNS.some((pattern) => pattern.test(text));
}
function matchesRequiredTokens(text, tokens) {
    return tokens.length > 0 && tokens.every((token) => {
        if (/^[a-z0-9]+$/i.test(token))
            return tokenPattern(token).test(text);
        return text.includes(token);
    });
}
function fileDisplayTitle(value) {
    return plainText(value)
        .replace(/^File:/i, '')
        .replace(/\.(?:jpe?g|png|webp|gif)$/i, '')
        .replace(/_/g, ' ')
        .trim()
        .slice(0, 180);
}
function extractString(extmetadata, key, maximum = 500) {
    const raw = extmetadata?.[key]?.value;
    if (typeof raw !== 'string')
        return '';
    return plainText(raw).replace(/\s+/g, ' ').trim().slice(0, maximum);
}
function finiteDimension(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0;
}
function makeDownloadUrl(info) {
    const raw = typeof info.thumburl === 'string' && info.thumburl.trim() !== ''
        ? info.thumburl
        : typeof info.url === 'string' && info.url.trim() !== ''
            ? info.url
            : undefined;
    if (raw === undefined)
        return undefined;
    const url = stripUtm(safeUrl(raw, ['https:']) ?? '');
    if (url === '')
        return undefined;
    return isAllowedImageHost(url) ? url : undefined;
}
function scoreCandidate(input) {
    const normalizedTitle = normalizedForMatch(input.title);
    const text = commonsPageText(input.title, input.description, input.author, input.credit);
    let score = input.query.kind === 'breed' ? 100 : 40;
    if (input.query.kind === 'breed' && input.query.requiredTokens.some((token) => {
        if (/^[a-z0-9]+$/i.test(token))
            return tokenPattern(token).test(normalizedTitle);
        return normalizedTitle.includes(token);
    })) {
        score += 10;
    }
    score += Math.min(12, Math.floor(input.width / 160));
    if (input.height > 0) {
        const ratio = input.width / input.height;
        if (ratio >= 1.2 && ratio <= 2.2)
            score += 8;
        else if (ratio >= 0.9 && ratio < 1.2)
            score += 3;
        else if (ratio < 0.65)
            score -= 5;
    }
    score += Math.max(0, 4 - Math.min(4, input.rank));
    if (ILLUSTRATION_PATTERN.test(text))
        score -= 25;
    if (EGG_PATTERN.test(text) && !input.isHatching)
        score -= 15;
    if (CHICK_PATTERN.test(text) && !input.isChickTopic && !input.isHatching)
        score -= 8;
    if (/\b(?:photo|photograph)\b/i.test(text))
        score += 2;
    return score;
}
function normalizeForMatchText(value) {
    return normalizedForMatch(plainText(value));
}
function isHatchingArticle(profile) {
    return EGG_PATTERN.test(`${profile.title} ${profile.headingText}`);
}
function isChickArticle(profile) {
    return CHICK_TOPIC_PATTERN.test(`${profile.title} ${profile.headingText}`);
}
async function fetchWithTimeout(fetchImpl, url, init, timeoutMs, callerSignal) {
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    let timedOut = false;
    if (callerSignal?.aborted)
        controller.abort();
    else
        callerSignal?.addEventListener('abort', abortFromCaller, { once: true });
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, Math.max(1, timeoutMs));
    try {
        return await fetchImpl(url, { ...init, signal: controller.signal });
    }
    catch (error) {
        if (callerSignal?.aborted) {
            const aborted = new Error('External image request was aborted');
            aborted.name = 'AbortError';
            throw aborted;
        }
        if (timedOut)
            throw new Error('External image request timed out');
        throw error;
    }
    finally {
        clearTimeout(timer);
        callerSignal?.removeEventListener('abort', abortFromCaller);
    }
}
async function fetchJson(url, context) {
    const remaining = context.deadline - Date.now();
    if (remaining <= 0)
        throw new Error('External image search timed out');
    const response = await fetchWithTimeout(context.fetchImpl, url, {
        headers: {
            'User-Agent': context.userAgent,
            Accept: 'application/json',
        },
    }, Math.min(API_TIMEOUT_MS, remaining), context.signal);
    if (!response.ok) {
        throw new Error(`Wikimedia API returned HTTP ${response.status}`);
    }
    let data;
    try {
        data = await response.json();
    }
    catch {
        throw new Error('Wikimedia API returned invalid JSON');
    }
    await sleep(context.requestDelayMs);
    return data;
}
function apiError(data) {
    if (data === null || typeof data !== 'object')
        return undefined;
    const error = data.error;
    if (error === null || typeof error !== 'object')
        return undefined;
    const item = error;
    return `${typeof item.code === 'string' ? item.code : 'api-error'}: ${typeof item.info === 'string' ? item.info : 'unknown error'}`;
}
async function searchCommonsPageTitles(query, context) {
    const restUrl = new URL(COMMONS_REST_SEARCH);
    restUrl.searchParams.set('q', query);
    restUrl.searchParams.set('limit', String(MAX_SEARCH_RESULTS));
    let restError;
    try {
        const data = await fetchJson(restUrl.toString(), context);
        const pages = Array.isArray(data.pages)
            ? data.pages
            : [];
        return pages
            .map((page) => (typeof page.title === 'string' ? page.title : ''))
            .filter((title) => title.startsWith('File:'));
    }
    catch (error) {
        if (context.signal?.aborted)
            throw error;
        restError = error;
    }
    const fallbackUrl = new URL(COMMONS_API);
    fallbackUrl.searchParams.set('action', 'query');
    fallbackUrl.searchParams.set('format', 'json');
    fallbackUrl.searchParams.set('formatversion', '2');
    fallbackUrl.searchParams.set('list', 'search');
    fallbackUrl.searchParams.set('srnamespace', '6');
    fallbackUrl.searchParams.set('srsearch', query);
    fallbackUrl.searchParams.set('srlimit', String(MAX_SEARCH_RESULTS));
    fallbackUrl.searchParams.set('maxlag', '5');
    try {
        const data = await fetchJson(fallbackUrl.toString(), context);
        const apiProblem = apiError(data);
        if (apiProblem !== undefined)
            throw new Error(apiProblem);
        const search = data.query?.search;
        const pages = Array.isArray(search) ? search : [];
        return pages
            .map((page) => (page !== null && typeof page === 'object' && typeof page.title === 'string'
            ? page.title
            : ''))
            .filter((title) => title.startsWith('File:'));
    }
    catch (error) {
        if (context.signal?.aborted)
            throw error;
        throw new Error(`Wikimedia search failed for "${query}" (${errorMessage(restError)}); fallback failed (${errorMessage(error)})`);
    }
}
async function fetchCommonsImageInfo(titles, context) {
    if (titles.length === 0)
        return [];
    const url = new URL(COMMONS_API);
    url.searchParams.set('action', 'query');
    url.searchParams.set('format', 'json');
    url.searchParams.set('formatversion', '2');
    url.searchParams.set('titles', titles.slice(0, MAX_IMAGEINFO_TITLES).join('|'));
    url.searchParams.set('prop', 'imageinfo');
    url.searchParams.set('iiprop', 'url|size|mime|extmetadata|user');
    url.searchParams.set('iiurlwidth', '1600');
    url.searchParams.set('iiextmetadatafilter', 'LicenseShortName|LicenseUrl|Artist|Credit|ImageDescription|AttributionRequired|UsageTerms');
    url.searchParams.set('maxlag', '5');
    const data = await fetchJson(url.toString(), context);
    const apiProblem = apiError(data);
    if (apiProblem !== undefined)
        throw new Error(apiProblem);
    const pages = data.query?.pages;
    return Array.isArray(pages) ? pages : [];
}
function candidateFromPage(page, query, profile, minWidth) {
    const info = page.imageinfo?.[0];
    const rawTitle = typeof page.title === 'string' ? page.title : '';
    if (info === undefined || rawTitle === '')
        return undefined;
    const mimeType = typeof info.mime === 'string' ? info.mime.toLowerCase() : '';
    if (!ALLOWED_MIME_TYPES.has(mimeType))
        return undefined;
    const width = finiteDimension(info.thumbwidth) || finiteDimension(info.width);
    const height = finiteDimension(info.thumbheight) || finiteDimension(info.height);
    if (width < minWidth || height <= 0)
        return undefined;
    const downloadUrl = makeDownloadUrl(info);
    if (downloadUrl === undefined)
        return undefined;
    const extmetadata = info.extmetadata;
    const licenseName = extractString(extmetadata, 'LicenseShortName', 80);
    const licenseUrlRaw = extractString(extmetadata, 'LicenseUrl', 500);
    const license = classifyLicense(licenseName, licenseUrlRaw === '' ? undefined : licenseUrlRaw);
    if (license === undefined)
        return undefined;
    const author = extractString(extmetadata, 'Artist', 180);
    if (license.attributionRequired && author === '')
        return undefined;
    const credit = extractString(extmetadata, 'Credit', 300);
    const description = extractString(extmetadata, 'ImageDescription', 800);
    const title = fileDisplayTitle(rawTitle);
    const text = commonsPageText(title, description, author, credit);
    if (hasRejectedText(text))
        return undefined;
    if (query.kind === 'breed' && !matchesRequiredTokens(text, query.requiredTokens))
        return undefined;
    const sourcePageRaw = typeof info.descriptionurl === 'string' ? info.descriptionurl : '';
    const sourcePageUrl = sourcePageRaw !== ''
        ? safeUrl(sourcePageRaw)
        : safeUrl(`https://commons.wikimedia.org/wiki/${encodeURI(rawTitle.replace(/ /g, '_'))}`);
    if (sourcePageUrl === undefined)
        return undefined;
    const score = scoreCandidate({
        query,
        title,
        description,
        author,
        credit,
        width,
        height,
        rank: query.rank,
        isHatching: isHatchingArticle(profile),
        isChickTopic: isChickArticle(profile),
    });
    return {
        provider: COMMONS_PROVIDER,
        sourcePageUrl,
        ...(author === '' ? {} : { author }),
        licenseName: license.name,
        ...(license.url === undefined ? {} : { licenseUrl: license.url }),
        attributionRequired: license.attributionRequired,
        title,
        downloadUrl,
        width,
        height,
        mimeType,
        match: query.kind === 'breed' ? 'breed' : 'generic',
        ...(query.kind === 'breed' && query.breed !== undefined ? { matchedBreed: query.breed } : {}),
        query: query.query,
        score,
    };
}
async function searchQueriesGroup(queries, context, profile, minWidth) {
    const refs = new Map();
    const warnings = [];
    for (const planned of queries) {
        let titles = [];
        try {
            titles = await searchCommonsPageTitles(planned.query, context);
        }
        catch (error) {
            if (context.signal?.aborted)
                throw error;
            warnings.push(errorMessage(error));
            continue;
        }
        titles.slice(0, MAX_SEARCH_RESULTS).forEach((title, rank) => {
            if (!refs.has(title))
                refs.set(title, { ...planned, rank });
        });
    }
    if (refs.size === 0)
        return { candidates: [], warnings };
    let pages = [];
    try {
        pages = await fetchCommonsImageInfo([...refs.keys()], context);
    }
    catch (error) {
        if (context.signal?.aborted)
            throw error;
        warnings.push(errorMessage(error));
        return { candidates: [], warnings };
    }
    const candidates = [];
    for (const page of pages) {
        const rawTitle = typeof page.title === 'string' ? page.title : '';
        const ref = refs.get(rawTitle);
        if (ref === undefined)
            continue;
        const candidate = candidateFromPage(page, ref, profile, minWidth);
        if (candidate !== undefined)
            candidates.push(candidate);
    }
    candidates.sort((a, b) => {
        if (b.score !== a.score)
            return b.score - a.score;
        if (b.width !== a.width)
            return b.width - a.width;
        return a.title.localeCompare(b.title);
    });
    return { candidates, warnings };
}
/**
 * Search Wikimedia Commons for an ornamental-chicken image. Returns a
 * candidate plus warnings; network failures become warnings instead of
 * aborting the surrounding WordPress operation. Caller cancellation is
 * rethrown to the auto publisher.
 */
export async function findExternalImage(options) {
    const queries = planExternalImageQueries(options.profile, options.settings, options.allowGeneric);
    if (queries.length === 0)
        return { queries: [], warnings: [] };
    const context = {
        fetchImpl: options.fetchImpl ?? fetch,
        userAgent: options.userAgent ?? DEFAULT_EXTERNAL_IMAGE_USER_AGENT,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        deadline: Date.now() + clamp(options.searchBudgetMs ?? SEARCH_BUDGET_MS, 1000, 120_000),
        requestDelayMs: clamp(options.requestDelayMs ?? DEFAULT_REQUEST_DELAY_MS, 0, 2000),
    };
    const minWidth = clamp(options.minWidth ?? DEFAULT_MIN_WIDTH, 320, 8000);
    const warnings = [];
    const groups = [];
    const specific = queries.filter((query) => query.kind === 'breed');
    const generic = queries.filter((query) => query.kind === 'generic');
    if (specific.length > 0)
        groups.push(specific);
    if (generic.length > 0)
        groups.push(generic);
    for (const group of groups) {
        const result = await searchQueriesGroup(group, context, options.profile, minWidth);
        if (result.candidates.length > 0) {
            return {
                candidate: result.candidates[0],
                queries: queries.map((query) => query.query),
                warnings: [],
            };
        }
        warnings.push(...result.warnings);
    }
    return {
        queries: queries.map((query) => query.query),
        warnings,
    };
}
function imageMimeFromMagic(data) {
    if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff)
        return 'image/jpeg';
    if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
        && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a)
        return 'image/png';
    if (data.length >= 12 && String.fromCharCode(...data.slice(0, 4)) === 'RIFF'
        && String.fromCharCode(...data.slice(8, 12)) === 'WEBP')
        return 'image/webp';
    return undefined;
}
function extensionForMime(mime) {
    if (mime === 'image/png')
        return 'png';
    if (mime === 'image/webp')
        return 'webp';
    return 'jpg';
}
async function readLimitedBody(response, maxBytes) {
    if (response.body === null) {
        const buffer = new Uint8Array(await response.arrayBuffer());
        if (buffer.byteLength > maxBytes)
            throw new Error('External image is too large');
        return buffer;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel();
                throw new Error('External image is too large');
            }
            chunks.push(value);
        }
    }
    finally {
        reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}
/**
 * Download and validate a candidate. The response must come from Wikimedia
 * infrastructure and contain a bounded-size JPEG, PNG or WebP file.
 */
export async function downloadExternalImage(candidate, options = {}) {
    if (!isAllowedImageHost(candidate.downloadUrl)) {
        throw new Error('External image host is not allowed');
    }
    const maxBytes = clamp(options.maxBytes ?? MAX_DOWNLOAD_BYTES, 100_000, 25 * 1024 * 1024);
    const fetchImpl = options.fetchImpl ?? fetch;
    const response = await fetchWithTimeout(fetchImpl, candidate.downloadUrl, { headers: { 'User-Agent': options.userAgent ?? DEFAULT_EXTERNAL_IMAGE_USER_AGENT, Accept: 'image/*' } }, options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS, options.signal);
    if (!response.ok)
        throw new Error(`External image download returned HTTP ${response.status}`);
    const finalUrl = response.url === '' ? candidate.downloadUrl : response.url;
    if (!isAllowedImageHost(finalUrl))
        throw new Error('External image redirected outside Wikimedia');
    const contentLength = Number(response.headers.get('content-length') ?? '0');
    if (Number.isFinite(contentLength) && contentLength > maxBytes)
        throw new Error('External image is too large');
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    const normalizedContentType = contentType === 'image/jpg' ? 'image/jpeg' : contentType;
    if (!ALLOWED_MIME_TYPES.has(normalizedContentType) && normalizedContentType !== '') {
        throw new Error(`External image has unsupported content type: ${contentType}`);
    }
    const data = await readLimitedBody(response, maxBytes);
    const mimeType = imageMimeFromMagic(data);
    if (mimeType === undefined)
        throw new Error('External image content is not a supported image');
    if (normalizedContentType !== '' && normalizedContentType !== mimeType) {
        throw new Error('External image content does not match its content type');
    }
    const digest = createHash('sha256').update(data).digest('hex').slice(0, 12);
    return {
        data,
        mimeType,
        fileName: `wikimedia-chicken-${digest}.${extensionForMime(mimeType)}`,
        sourceUrl: finalUrl,
    };
}
