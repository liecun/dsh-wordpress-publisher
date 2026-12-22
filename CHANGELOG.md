# Changelog

## 2.2.0 — 2026-12-22

### Added

- Multi-site publishing: all four existing tools accept one optional `siteId` selector; no per-site tool definitions are registered. Omit it to use `defaultSiteId`; `wordpress_test_connection` returns `availableSites`.
- `docs/MULTISITE.md`, `docs/sites.example.json` and a default site file at `$DSH_HOME/wordpress-publisher/sites.json` (override with `config.sitesFile`; inline `sites` also supported).
- A shared Article model (`src/article.ts`) and `SiteAdapter` contract (`src/adapters/types.ts`). WordPress logic now lives in `src/adapters/wordpress.ts`; `src/index.ts` remains a compatibility export.
- Generic REST adapter (`src/adapters/rest.ts`) with configurable paths, bearer/basic/header credential refs, search/update support and `Idempotency-Key` on create.
- Read-only static Git adapter skeleton (`src/adapters/static-git.ts`): validates the repository and plans draft/content paths without writing files or running git.
- Idempotent creates through a DSH-private ledger (`$DSH_HOME/wordpress-publisher/idempotency.json` by default, configurable or disableable with `config.idempotency`). The key covers the target configuration and full request identity (status, taxonomy, featured media, auto options), replays return `deduplicated: true`, concurrent identical calls share one in-flight result, and ledger writes are serialized with a lock file.
- Unified `PublisherError` classification with `category`, `retryable`, `httpStatus`, `code`, `siteId` and adapter context.
- Browser-fallback interface only (`src/adapters/browser-fallback.ts`), disabled by default. No Playwright, Puppeteer or Chromium dependency is shipped.

### Changed

- Legacy single-site configuration is unchanged when no `sites` or site file is configured: `WP_BASE_URL` / `WP_USERNAME` / `WP_APP_PASSWORD` still resolve, default site ID is `default`, tool names are unchanged, and new posts still default to draft.
- `baseUrl` / `username` at the top level no longer synthesize a site once explicit `sites` or a site file is present; include the existing site in the explicit list and set `defaultSiteId` to keep scheduled jobs on the same target.
- WordPress auto links/images remain WordPress-only. REST/static adapters publish or preview without them and return a warning.
- Adapter errors now expose classification in the message suffix and as machine-readable properties.
- Site files reject plaintext secret-like fields; passwords and tokens must be credential references. Base URLs reject embedded userinfo, query strings and fragments, and REST paths reject query strings/fragments.

### Tests

- Added mock tests for two WordPress sites with per-site credentials, site-file loading, plaintext-secret rejection, URL-credential rejection, REST create/search/update/idempotency, scoped idempotency identity and target changes, raw/missing article content, idempotency disablement, classified REST/WordPress errors including malformed responses, static-Git skeleton behavior, the shipped site example, and absence of browser dependencies.

### Not changed

- No production schedule, profile config, cron entry or credential store entry was modified. No npm release or GitHub push is part of this change.

## 2.1.0 — 2026-12-19

### Added

- Licensed external ornamental-chicken image fallback from Wikimedia Commons. The publisher still prefers the site media library, then searches Commons when no usable image exists (or when the local match is only generic and the article names a breed).
- New config fields `externalImages` (default `true`), `externalImageMinWidth` (default 800), `externalImageUserAgent`, and per-call `external_image`.
- External images are uploaded to the WordPress media library as new attachments. The plugin fills alt text, title, caption and description with the author, license and source page, and appends a marked image-credit block to the article. `dry_run` can preview an external candidate without downloading or uploading it.
- Built-in English `searchTerms` for the default breeds, plus optional `breeds[].searchTerms` for custom breed lists.
- New `src/external-images.ts` module and `./external-images` package export.
- New tests cover query planning, license filtering, Commons API fallbacks, download validation, external upload/credit behavior, generic-image replacement, and binary media uploads.

### Changed

- External image search is enabled by default. Set `externalImages: false` (or pass `external_image: false` on a call) to use only the site media library.
- Only clearly identified CC BY, CC BY-SA, CC0 and public-domain images are accepted. NonCommercial, NoDerivatives, GFDL and unknown licenses are rejected.
- External lookups use Wikimedia Commons metadata and a strict host allow-list for downloads. Download size, MIME type and file signature are validated before upload.
- The WordPress client now supports binary media upload and media title, caption and description updates.
- Tool descriptions, locale metadata, the embedded skill, and README files now describe the external-image fallback and attribution workflow.

### Security

- WordPress credentials are never sent to Wikimedia Commons. Only article-derived search terms and metadata are sent there.
- External candidates are filtered for license, author, dimensions, image type, obvious false breed claims, food/meat images and violent or irrelevant descriptions. This is a best-effort heuristic, not a guarantee of visual accuracy.
- Uploaded external images receive visible attribution and media-library provenance. If article creation fails after a successful upload, the new attachment can remain in the media library; the plugin does not delete media.

## 2.0.0 — 2026-12-19

### Added

- `wordpress_auto_publish_post`: searches published site posts, injects contextual internal links, adds a related-reading block for links that cannot be safely anchored, selects an ornamental-chicken image from the site media library, sets the featured image, optionally inserts the image into the body, and supports dry-run previews.
- `wordpress_search_content`: read-only keyword search across published posts and media, plus category IDs.
- Embedded `wordpress-auto-publish` skill for web research → drafting → automatic publishing.
- Built-in ornamental-chicken topic groups and breed aliases, both configurable via `topicGroups` and `breeds`.
- Site-icon exclusion, source-post image matching, breed-conflict filtering, generic-image fallback, optional alt-text filling, and idempotent related-reading markers.
- `dry_run`, per-call automation switches, and update support (`post_id`).
- Automatic configuration resolution from DSH credential refs (`WP_BASE_URL`, `WP_USERNAME`), environment variables, or plugin config, so the public bundle carries no site-specific URL or username.

### Changed

- The package now ships as version 2.0.0 with an MIT license, a generic bundle config, and an English README.
- `wordpress_publish_post` remains the manual publisher and is explicitly distinguished from the automatic tool.
- The REST client now supports media listing/read/update, category listing, site information, field-limited post lists, and timeouts for site-info requests.
- Minimum ordinary anchor length is now 2 by default (configurable). Raise it for fewer, longer anchors.

### Security

- Credentials stay in the DSH credential store or the process environment; the plugin never includes them in configuration, logs, errors or tool output.
- Automatic image handling uses only the existing media library. It does not download external images, generate images, upload media, or replace files.

## 1.0.1 — 2026-12-17

- Fixed the DSH Host plugin entry point and exported `apply(ctx, config)`.
- Added credential-store lookup, icons, localized metadata, detail image and tests.

## 1.0.0 — 2026-12-17

- Initial npm release.
