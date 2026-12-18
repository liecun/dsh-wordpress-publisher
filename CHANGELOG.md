# Changelog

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
