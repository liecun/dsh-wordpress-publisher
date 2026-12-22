/**
 * Multi-site configuration.
 *
 * The site file holds routing and non-secret metadata only. Passwords and API
 * tokens are referenced by credential-store names (or environment variable
 * names) and resolved at call time by ./credentials.ts. Any plaintext secret
 * field is rejected instead of being silently accepted.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { ARTICLE_STATUSES, assertArticleStatus } from './article.js';
import { PublisherError } from './errors.js';
import { assertHttpBaseUrl, normalizeBaseUrl } from './url.js';
export const SITES_FILE_VERSION = 1;
export const DEFAULT_SITE_ID = 'default';
export function dshHome(env = process.env) {
    const configured = env.DSH_HOME?.trim();
    if (configured !== undefined && configured !== '')
        return configured;
    return join(homedir(), '.dsh');
}
export function defaultSitesFile(env = process.env) {
    return join(dshHome(env), 'wordpress-publisher', 'sites.json');
}
function configError(message, cause) {
    return new PublisherError(message, { category: 'config', code: 'SITE_CONFIG_INVALID', ...(cause === undefined ? {} : { cause }) });
}
function expandPath(value) {
    if (value === '~')
        return homedir();
    if (value.startsWith('~/') || value.startsWith('~\\'))
        return join(homedir(), value.slice(2));
    return value;
}
function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
const SECRET_KEY_NAMES = new Set([
    'password',
    'applicationpassword',
    'token',
    'apikey',
    'secret',
    'accesstoken',
    'refreshtoken',
    'authorization',
    'cookie',
]);
/**
 * Reject literal secrets in any nested config object. Suffixes `Env` and `Ref`
 * are the supported way to name a credential-store entry.
 */
function assertNoLiteralSecrets(value, path) {
    if (Array.isArray(value)) {
        value.forEach((entry, index) => assertNoLiteralSecrets(entry, `${path}[${index}]`));
        return;
    }
    if (!isPlainObject(value))
        return;
    for (const [key, entry] of Object.entries(value)) {
        const normalized = key.replace(/[-_]/g, '').toLowerCase();
        const isReference = normalized.endsWith('env') || normalized.endsWith('ref');
        if (!isReference && SECRET_KEY_NAMES.has(normalized)) {
            throw configError(`${path}.${key} looks like a plaintext credential. Use a credential reference such as ...Env or ...Ref; secrets belong in the DSH credential store.`);
        }
        assertNoLiteralSecrets(entry, `${path}.${key}`);
    }
}
function assertAllowedKeys(value, allowed, path) {
    for (const key of Object.keys(value)) {
        if (!allowed.includes(key))
            throw configError(`${path}.${key} is not a supported field.`);
    }
}
function parseSiteId(value, path) {
    if (typeof value !== 'string' || value.trim() === '')
        throw configError(`${path}.id must be a non-empty string.`);
    const id = value.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) {
        throw configError(`${path}.id must start with a letter or digit and contain only letters, digits, dot, underscore or hyphen (maximum 64 characters).`);
    }
    return id;
}
function parseOptionalText(value, path) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string' || value.trim() === '')
        throw configError(`${path} must be a non-empty string.`);
    return value.trim();
}
function parseOptionalBoolean(value, path) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'boolean')
        throw configError(`${path} must be a boolean.`);
    return value;
}
function parseOptionalStatus(value, path) {
    if (value === undefined)
        return undefined;
    try {
        return assertArticleStatus(value, path);
    }
    catch (error) {
        throw configError(error instanceof Error ? error.message : String(error), error);
    }
}
function parseOptionalTimeout(value, path) {
    if (value === undefined)
        return undefined;
    if (!Number.isSafeInteger(value) || value < 1 || value > 300_000) {
        throw configError(`${path} must be an integer between 1 and 300000 milliseconds.`);
    }
    return value;
}
function parseOptionalBaseUrl(value, path) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string' || value.trim() === '')
        throw configError(`${path} must be a non-empty string.`);
    try {
        return assertHttpBaseUrl(value, path);
    }
    catch (error) {
        throw configError(error instanceof Error ? error.message : String(error), error);
    }
}
function parseCredentialRef(value, path) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string' || value.trim() === '')
        throw configError(`${path} must be a non-empty credential reference name.`);
    if (/[\s\u0000]/.test(value.trim()))
        throw configError(`${path} must be a single credential reference name (no whitespace).`);
    return value.trim();
}
function parseRelativePath(value, path, allowTrailingSlash = false) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string' || value.trim() === '')
        throw configError(`${path} must be a non-empty relative path.`);
    const normalized = value.trim().replace(/\\/g, '/');
    if (normalized.startsWith('//') || normalized.includes('://') || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(normalized)) {
        throw configError(`${path} must be relative to the site base URL.`);
    }
    if (normalized.includes('?') || normalized.includes('#')) {
        throw configError(`${path} must not contain a query string or fragment.`);
    }
    if (normalized.split('/').some((part) => part === '..')) {
        throw configError(`${path} must not contain "..".`);
    }
    return allowTrailingSlash ? normalized : normalized.replace(/\/+$/, '');
}
function parseRelativeDirectory(value, path) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string' || value.trim() === '')
        throw configError(`${path} must be a non-empty relative directory.`);
    const normalized = value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (isAbsolute(normalized) || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
        throw configError(`${path} must be relative to repositoryPath.`);
    }
    if (normalized.split('/').some((part) => part === '..')) {
        throw configError(`${path} must not contain "..".`);
    }
    return normalized === '' ? '.' : normalized;
}
function parseWordPressSite(value, path) {
    assertAllowedKeys(value, [
        'id', 'adapter', 'label', 'enabled', 'baseUrl', 'baseUrlRef', 'username', 'usernameRef',
        'applicationPasswordEnv', 'defaultStatus', 'timeoutMs',
    ], path);
    const baseUrl = parseOptionalBaseUrl(value.baseUrl, `${path}.baseUrl`);
    const baseUrlRef = parseCredentialRef(value.baseUrlRef, `${path}.baseUrlRef`);
    if (baseUrl === undefined && baseUrlRef === undefined) {
        throw configError(`${path} needs baseUrl or baseUrlRef.`);
    }
    const username = parseOptionalText(value.username, `${path}.username`);
    const usernameRef = parseCredentialRef(value.usernameRef, `${path}.usernameRef`);
    if (username === undefined && usernameRef === undefined) {
        throw configError(`${path} needs username or usernameRef.`);
    }
    return {
        id: parseSiteId(value.id, path),
        adapter: 'wordpress',
        ...(parseOptionalText(value.label, `${path}.label`) === undefined ? {} : { label: parseOptionalText(value.label, `${path}.label`) }),
        ...(parseOptionalBoolean(value.enabled, `${path}.enabled`) === undefined ? {} : { enabled: parseOptionalBoolean(value.enabled, `${path}.enabled`) }),
        ...(baseUrl === undefined ? {} : { baseUrl }),
        ...(baseUrlRef === undefined ? {} : { baseUrlRef }),
        ...(username === undefined ? {} : { username }),
        ...(usernameRef === undefined ? {} : { usernameRef }),
        ...(parseCredentialRef(value.applicationPasswordEnv, `${path}.applicationPasswordEnv`) === undefined
            ? {}
            : { applicationPasswordEnv: parseCredentialRef(value.applicationPasswordEnv, `${path}.applicationPasswordEnv`) }),
        ...(parseOptionalStatus(value.defaultStatus, `${path}.defaultStatus`) === undefined
            ? {}
            : { defaultStatus: parseOptionalStatus(value.defaultStatus, `${path}.defaultStatus`) }),
        ...(parseOptionalTimeout(value.timeoutMs, `${path}.timeoutMs`) === undefined
            ? {}
            : { timeoutMs: parseOptionalTimeout(value.timeoutMs, `${path}.timeoutMs`) }),
    };
}
function parseRestAuth(value, path) {
    if (value === undefined)
        return undefined;
    if (!isPlainObject(value))
        throw configError(`${path} must be an object.`);
    assertAllowedKeys(value, ['type', 'tokenEnv', 'username', 'usernameEnv', 'passwordEnv', 'headerName', 'prefix'], path);
    const type = value.type === undefined ? 'none' : value.type;
    if (type !== 'none' && type !== 'bearer' && type !== 'basic' && type !== 'header') {
        throw configError(`${path}.type must be none, bearer, basic or header.`);
    }
    const tokenEnv = parseCredentialRef(value.tokenEnv, `${path}.tokenEnv`);
    const username = parseOptionalText(value.username, `${path}.username`);
    const usernameEnv = parseCredentialRef(value.usernameEnv, `${path}.usernameEnv`);
    const passwordEnv = parseCredentialRef(value.passwordEnv, `${path}.passwordEnv`);
    const headerName = parseOptionalText(value.headerName, `${path}.headerName`);
    if (headerName !== undefined && !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(headerName)) {
        throw configError(`${path}.headerName must be a valid HTTP header name.`);
    }
    const prefix = value.prefix;
    if (prefix !== undefined && typeof prefix !== 'string') {
        throw configError(`${path}.prefix must be a string.`);
    }
    if (type === 'none') {
        if (tokenEnv !== undefined || username !== undefined || usernameEnv !== undefined || passwordEnv !== undefined || headerName !== undefined || prefix !== undefined) {
            throw configError(`${path} uses type "none" but also sets authentication fields.`);
        }
        return { type };
    }
    if (type === 'bearer') {
        if (tokenEnv === undefined)
            throw configError(`${path}.tokenEnv is required for bearer auth.`);
        if (username !== undefined || usernameEnv !== undefined || passwordEnv !== undefined || headerName !== undefined || prefix !== undefined) {
            throw configError(`${path} has fields that do not apply to bearer auth.`);
        }
        return { type, tokenEnv };
    }
    if (type === 'basic') {
        if (passwordEnv === undefined)
            throw configError(`${path}.passwordEnv is required for basic auth.`);
        if (username === undefined && usernameEnv === undefined) {
            throw configError(`${path} needs username or usernameEnv for basic auth.`);
        }
        if (tokenEnv !== undefined || headerName !== undefined || prefix !== undefined) {
            throw configError(`${path} has fields that do not apply to basic auth.`);
        }
        return {
            type,
            passwordEnv,
            ...(username === undefined ? {} : { username }),
            ...(usernameEnv === undefined ? {} : { usernameEnv }),
        };
    }
    if (tokenEnv === undefined)
        throw configError(`${path}.tokenEnv is required for header auth.`);
    if (headerName === undefined)
        throw configError(`${path}.headerName is required for header auth.`);
    if (username !== undefined || usernameEnv !== undefined || passwordEnv !== undefined) {
        throw configError(`${path} has fields that do not apply to header auth.`);
    }
    return {
        type,
        tokenEnv,
        headerName,
        ...(prefix === undefined ? {} : { prefix }),
    };
}
function parseRestPaths(value, path) {
    if (value === undefined)
        return undefined;
    if (!isPlainObject(value))
        throw configError(`${path} must be an object.`);
    assertAllowedKeys(value, ['create', 'update', 'get', 'search', 'health'], path);
    const paths = {};
    for (const key of ['create', 'update', 'get', 'search', 'health']) {
        const parsed = parseRelativePath(value[key], `${path}.${key}`);
        if (parsed !== undefined)
            paths[key] = parsed;
    }
    return paths;
}
function parseRestSite(value, path) {
    assertAllowedKeys(value, [
        'id', 'adapter', 'label', 'enabled', 'baseUrl', 'auth', 'paths', 'updateMethod',
        'queryParam', 'limitParam', 'defaultStatus', 'timeoutMs',
    ], path);
    if (value.baseUrl === undefined)
        throw configError(`${path}.baseUrl is required.`);
    const baseUrl = parseOptionalBaseUrl(value.baseUrl, `${path}.baseUrl`);
    const updateMethod = value.updateMethod;
    if (updateMethod !== undefined && updateMethod !== 'PUT' && updateMethod !== 'PATCH' && updateMethod !== 'POST') {
        throw configError(`${path}.updateMethod must be PUT, PATCH or POST.`);
    }
    const queryParam = parseOptionalText(value.queryParam, `${path}.queryParam`);
    const limitParam = parseOptionalText(value.limitParam, `${path}.limitParam`);
    for (const [key, entry] of [['queryParam', queryParam], ['limitParam', limitParam]]) {
        if (entry !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry)) {
            throw configError(`${path}.${key} must be a simple query parameter name.`);
        }
    }
    const auth = parseRestAuth(value.auth, `${path}.auth`);
    const paths = parseRestPaths(value.paths, `${path}.paths`);
    return {
        id: parseSiteId(value.id, path),
        adapter: 'rest',
        ...(parseOptionalText(value.label, `${path}.label`) === undefined ? {} : { label: parseOptionalText(value.label, `${path}.label`) }),
        ...(parseOptionalBoolean(value.enabled, `${path}.enabled`) === undefined ? {} : { enabled: parseOptionalBoolean(value.enabled, `${path}.enabled`) }),
        baseUrl: baseUrl,
        ...(auth === undefined ? {} : { auth }),
        ...(paths === undefined ? {} : { paths }),
        ...(updateMethod === undefined ? {} : { updateMethod }),
        ...(queryParam === undefined ? {} : { queryParam }),
        ...(limitParam === undefined ? {} : { limitParam }),
        ...(parseOptionalStatus(value.defaultStatus, `${path}.defaultStatus`) === undefined
            ? {}
            : { defaultStatus: parseOptionalStatus(value.defaultStatus, `${path}.defaultStatus`) }),
        ...(parseOptionalTimeout(value.timeoutMs, `${path}.timeoutMs`) === undefined
            ? {}
            : { timeoutMs: parseOptionalTimeout(value.timeoutMs, `${path}.timeoutMs`) }),
    };
}
function parseStaticGitSite(value, path) {
    assertAllowedKeys(value, [
        'id', 'adapter', 'label', 'enabled', 'repositoryPath', 'contentDir', 'draftsDir',
        'fileExtension', 'branch', 'pushTokenEnv', 'defaultStatus', 'timeoutMs',
    ], path);
    const repositoryPath = parseOptionalText(value.repositoryPath, `${path}.repositoryPath`);
    if (repositoryPath === undefined)
        throw configError(`${path}.repositoryPath is required.`);
    if (!isAbsolute(expandPath(repositoryPath))) {
        throw configError(`${path}.repositoryPath must be an absolute path.`);
    }
    const fileExtension = value.fileExtension;
    if (fileExtension !== undefined && fileExtension !== 'md' && fileExtension !== 'mdx') {
        throw configError(`${path}.fileExtension must be md or mdx.`);
    }
    return {
        id: parseSiteId(value.id, path),
        adapter: 'static-git',
        ...(parseOptionalText(value.label, `${path}.label`) === undefined ? {} : { label: parseOptionalText(value.label, `${path}.label`) }),
        ...(parseOptionalBoolean(value.enabled, `${path}.enabled`) === undefined ? {} : { enabled: parseOptionalBoolean(value.enabled, `${path}.enabled`) }),
        repositoryPath: expandPath(repositoryPath),
        ...(parseRelativeDirectory(value.contentDir, `${path}.contentDir`) === undefined
            ? {}
            : { contentDir: parseRelativeDirectory(value.contentDir, `${path}.contentDir`) }),
        ...(parseRelativeDirectory(value.draftsDir, `${path}.draftsDir`) === undefined
            ? {}
            : { draftsDir: parseRelativeDirectory(value.draftsDir, `${path}.draftsDir`) }),
        ...(fileExtension === undefined ? {} : { fileExtension }),
        ...(parseOptionalText(value.branch, `${path}.branch`) === undefined ? {} : { branch: parseOptionalText(value.branch, `${path}.branch`) }),
        ...(parseCredentialRef(value.pushTokenEnv, `${path}.pushTokenEnv`) === undefined
            ? {}
            : { pushTokenEnv: parseCredentialRef(value.pushTokenEnv, `${path}.pushTokenEnv`) }),
        ...(parseOptionalStatus(value.defaultStatus, `${path}.defaultStatus`) === undefined
            ? {}
            : { defaultStatus: parseOptionalStatus(value.defaultStatus, `${path}.defaultStatus`) }),
        ...(parseOptionalTimeout(value.timeoutMs, `${path}.timeoutMs`) === undefined
            ? {}
            : { timeoutMs: parseOptionalTimeout(value.timeoutMs, `${path}.timeoutMs`) }),
    };
}
function parseSite(value, path) {
    if (!isPlainObject(value))
        throw configError(`${path} must be an object.`);
    assertNoLiteralSecrets(value, path);
    const adapter = value.adapter;
    if (adapter !== 'wordpress' && adapter !== 'rest' && adapter !== 'static-git') {
        throw configError(`${path}.adapter must be wordpress, rest or static-git.`);
    }
    if (adapter === 'wordpress')
        return parseWordPressSite(value, path);
    if (adapter === 'rest')
        return parseRestSite(value, path);
    return parseStaticGitSite(value, path);
}
function parseSiteList(value, path) {
    if (!Array.isArray(value))
        throw configError(`${path} must be an array.`);
    const sites = [];
    const seen = new Set();
    value.forEach((entry, index) => {
        const site = parseSite(entry, `${path}[${index}]`);
        if (seen.has(site.id))
            throw configError(`${path} contains duplicate site id "${site.id}".`);
        seen.add(site.id);
        sites.push(site);
    });
    return sites;
}
export function parseSitesFileValue(value, path) {
    if (!isPlainObject(value))
        throw configError(`${path} must contain a JSON object.`);
    assertNoLiteralSecrets(value, path);
    assertAllowedKeys(value, ['version', 'defaultSiteId', 'sites'], path);
    if (value.version !== SITES_FILE_VERSION) {
        throw configError(`${path}.version must be ${SITES_FILE_VERSION}.`);
    }
    const sites = value.sites === undefined ? [] : parseSiteList(value.sites, `${path}.sites`);
    const defaultSiteId = value.defaultSiteId === undefined ? undefined : parseSiteId(value.defaultSiteId, path);
    if (defaultSiteId !== undefined && !sites.some((site) => site.id === defaultSiteId)) {
        throw configError(`${path}.defaultSiteId "${defaultSiteId}" does not match any configured site.`);
    }
    return {
        version: SITES_FILE_VERSION,
        ...(defaultSiteId === undefined ? {} : { defaultSiteId }),
        sites,
    };
}
export function readSitesFile(filePath) {
    const expanded = expandPath(filePath);
    if (!existsSync(expanded)) {
        throw configError(`Sites file not found: ${expanded}. Remove sitesFile or create the file.`);
    }
    let parsed;
    try {
        parsed = JSON.parse(readFileSync(expanded, 'utf8'));
    }
    catch (error) {
        throw configError(`Sites file is not valid JSON: ${expanded}`, error);
    }
    return parseSitesFileValue(parsed, `sitesFile(${expanded})`);
}
/**
 * Resolve inline sites, an optional site file, and legacy single-site config
 * into one validated list and a default selection.
 */
export function resolveSites(options) {
    const explicitFile = options.sitesFile !== undefined;
    const filePath = explicitFile
        ? resolve(expandPath(options.sitesFile))
        : defaultSitesFile();
    let file;
    if (explicitFile) {
        file = readSitesFile(filePath);
    }
    else if (existsSync(filePath)) {
        file = readSitesFile(filePath);
    }
    const inline = options.sites === undefined ? [] : parseSiteList(options.sites, 'config.sites');
    const byId = new Map();
    for (const site of file?.sites ?? [])
        byId.set(site.id, site);
    for (const site of inline)
        byId.set(site.id, site);
    const merged = [...byId.values()];
    const configDefault = options.defaultSiteId === undefined ? undefined : parseSiteId(options.defaultSiteId, 'config.defaultSiteId');
    if (merged.length === 0) {
        const id = configDefault ?? file?.defaultSiteId ?? DEFAULT_SITE_ID;
        const legacySite = {
            id,
            adapter: 'wordpress',
            label: 'Legacy WordPress site',
            enabled: true,
            legacy: true,
            ...(options.legacy.baseUrl === undefined ? {} : { baseUrl: normalizeBaseUrl(options.legacy.baseUrl) }),
            ...(options.legacy.username === undefined ? {} : { username: options.legacy.username }),
            applicationPasswordEnv: options.legacy.applicationPasswordEnv,
            defaultStatus: options.legacy.defaultStatus,
            timeoutMs: options.legacy.timeoutMs,
        };
        return { sites: [legacySite], defaultSiteId: id, legacyOnly: true };
    }
    const defaultSiteId = configDefault ?? file?.defaultSiteId ?? (merged.length === 1 ? merged[0].id : undefined);
    if (defaultSiteId !== undefined) {
        const selected = merged.find((site) => site.id === defaultSiteId);
        if (selected === undefined) {
            throw configError(`defaultSiteId "${defaultSiteId}" does not match any configured site. Available sites: ${merged.map((site) => site.id).join(', ')}.`);
        }
        if (selected.enabled === false) {
            throw configError(`defaultSiteId "${defaultSiteId}" points to a disabled site.`);
        }
    }
    return { sites: merged, defaultSiteId, legacyOnly: false };
}
export function siteDescriptors(sites, defaultSiteId) {
    return sites.map((site) => ({
        siteId: site.id,
        adapter: site.adapter,
        ...(site.label === undefined ? {} : { label: site.label }),
        default: site.id === defaultSiteId,
        enabled: site.enabled !== false,
    }));
}
export { ARTICLE_STATUSES };
