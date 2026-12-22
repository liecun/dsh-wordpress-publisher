/**
 * Library entry point.
 *
 * The WordPress client now lives in ./adapters/wordpress.ts. This module keeps
 * the historical exports available and adds the shared Article, error and
 * adapter types used by the multi-site runtime.
 */

import { createPublisher } from './adapters/wordpress.js'

export * from './adapters/wordpress.js'
export * from './article.js'
export * from './errors.js'
export { BROWSER_FALLBACK_ENABLED_BY_DEFAULT } from './adapters/browser-fallback.js'
export type {
  BrowserFallbackDriver,
  BrowserFallbackRequest,
  BrowserFallbackResult,
} from './adapters/browser-fallback.js'
export type {
  AdapterArticle,
  AdapterCapabilities,
  AdapterPublishOptions,
  AdapterPublishResult,
  SiteAdapter,
  SiteAdapterKind,
  SiteConnectionInfo,
  SiteSearchCategory,
  SiteSearchMedia,
  SiteSearchOptions,
  SiteSearchPost,
  SiteSearchResult,
} from './adapters/types.js'
export type {
  LegacySiteDefaults,
  RestAuthConfig,
  RestPathsConfig,
  RestSiteConfig,
  SiteBaseConfig,
  SiteConfig,
  StaticGitSiteConfig,
  WordPressSiteConfig,
} from './sites.js'

export default createPublisher
