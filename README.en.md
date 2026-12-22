# @liehong/dsh-wordpress-publisher

A DeepSeek Harness (DSH) plugin that publishes Markdown articles to WordPress and automatically **searches the site, adds internal links and selects a matching ornamental-chicken image**. Since 2.2.0 it is multi-site: one optional `siteId` selector routes the same four tools to multiple WordPress sites, a generic REST API, or a read-only static-Git adapter skeleton. New posts still default to draft.

Current version: **2.2.0**. License: MIT.

> Automatic images come from the configured WordPress media library first. When external images are enabled, the plugin can query Wikimedia Commons for clearly licensed ornamental-chicken images and upload them to the site media library. It does not generate images or scrape general image search results. Pre-writing web research is handled by the bundled `wordpress-auto-publish` skill through the host's DSH web-search tools.

## Features

- **`wordpress_auto_publish_post`** — create or update a post with automatic optimization (automatic links/images are implemented for WordPress adapters; other adapters publish and report a warning):
  - Searches published posts and scores related posts by topic, breed, category and title content.
  - Adds contextual internal-link anchors where safe; posts that cannot be anchored safely go into a related-reading block.
  - Selects a matching ornamental-chicken image from the site media library; when no breed-specific local image is available, it can fetch a licensed Wikimedia Commons image, upload it, preserve its source and attribution, and set it as the featured image by default.
  - Supports `dry_run`: previews search, links and image choices without changing posts or uploading media; external images remain preview candidates only.
  - New posts default to `draft`; pass `status: publish` only when a public post is intended.
- **`wordpress_search_content`** — read-only search of published posts and media, plus category IDs for choosing categories or reviewing link candidates.
- **`wordpress_test_connection`** — read-only check of the site, username and application password.
- **`wordpress_publish_post`** — the original manual publisher. It performs no automatic search, linking or image selection.
- **`wordpress-auto-publish` skill** — guides the agent through web research, drafting, and calling the auto publisher with the usual safety defaults.
- **Multi-site routing** — `wordpress_test_connection` lists available sites; `sites.json` or inline `sites` configures WordPress/REST/static-Git entries. Credentials stay as DSH credential-store references, never as plaintext site-file values.
- **Idempotency and classified errors** — creates use a DSH-private ledger by default; repeats return `deduplicated: true`. Adapter errors are `PublisherError` instances with `category`, `retryable`, `siteId` and adapter context.

## How the automatic pipeline works

1. **Read site data**
   - Reads up to 300 published posts (`searchMaxPosts`, configurable) with title, URL, categories and featured-image ID.
   - Reads up to 300 image media items (`searchMaxMedia`, configurable) and the site icon ID so the logo is not used as an article image.
   - Only **published** posts can be internal-link targets. Drafts, private posts and external URLs are excluded.

2. **Detect topics and breeds**
   - Built-in ornamental-chicken topic groups cover chick raising, incubation, feed, disease prevention, breeds, selection, housing, breeding, market/cost, Q&A and daily management.
   - Built-in breed aliases include 越南小竹鸡, 元宝鸡, 波兰鸡, 丝羽乌骨鸡, 矮脚鸡, 长尾鸡, 卷羽鸡, 塞拉玛, 科钦鸡, 黄金五彩鸡, 鱼鳞鸡, 七彩山鸡 and others.
   - Title, section headings and body are analyzed separately; a breed in the title becomes the primary breed.
   - Override the vocabulary with `topicGroups` and `breeds` for other ornamental-bird sites.

3. **Internal links**
   - Candidates are ranked by shared topic groups, breed matches, categories and title phrases. Posts already linked in the body are excluded.
   - Anchor text prefers topic or breed phrases that actually occur in the article. Insertion skips headings, existing links, code blocks, tables, figure captions and other protected markup.
   - When no safe body anchor exists, the remaining selected posts form a related-reading block. The block is wrapped in HTML-comment markers, so a later run replaces it instead of accumulating duplicates.
   - Default maximum: 4 new links total (inline plus related readings). Adjust with `maxInternalLinks` or the per-call `max_internal_links`; values run from 0 to 10.
   - Ordinary anchors default to a minimum of 2 CJK characters/word units. Raise `minAnchorLength` for fewer, longer anchors.

4. **Image selection**
   - Site media is matched first using image alt text, title, caption, description and the featured images of earlier source posts. Images that explicitly name another breed are excluded; the site icon, videos and images without context are not selected.
   - If the site library has no usable match, or it has only a generic ornamental image while the article names a breed, external image lookup is attempted when `externalImages` is on. The plugin searches Wikimedia Commons for clearly licensed CC BY, CC BY-SA, CC0 or public-domain images. It does not contact Commons when the site library already has a same-breed image.
   - External candidates are checked for license, author, dimensions, MIME type and Wikimedia image hosts before download. A candidate is uploaded as a new WordPress media item; alt, title, caption, description, source, author and license are written, and a marked image-credit block is added to the article. NC, ND, GFDL and unidentified licenses are rejected. Existing site media is never modified or deleted.
   - The default strategy is featured-image-only (`setFeaturedImage: true`, `insertInlineImage: false`) because many themes display the featured image above the body. Enable inline insertion when the theme does not.
   - If a selected site media item has an empty alt attribute and `updateMediaAlt` is true, the plugin fills it with a safe description. `dry_run` reports external candidates and sources but does not download or upload them.
   - External search or upload failures are warnings and do not block saving the post; an existing generic site image remains available. **No image generation or general image-search scraping.**

## Install

Requirements:

- DSH 0.2.x (developed and verified on `0.2.2-rc.5`).
- The Node runtime supplied by DSH (DSH 0.2.2-rc.5 currently requires Node.js 24.9 or newer; this release was verified on Node 26).
- WordPress with the REST API and working permalinks. Application passwords need WordPress 5.6 or newer.
- A WordPress account with permission to create/edit posts and upload/edit media (the latter is needed for automatic image selection).

From npm:

```bash
dsh plugin --profile web add @liehong/dsh-wordpress-publisher@2.2.0
```

You can also use **Plugins → Add plugin** and search for `@liehong/dsh-wordpress-publisher`. Pnpm may skip a fresh npm release for a short protection window; pinning the version is the reliable way to install it immediately.

From a local checkout:

```bash
dsh plugin --profile web add /absolute/path/dsh-wordpress-publisher
```

or use **Plugins → Add plugin** and select the directory containing `package.json`. After installation, confirm the `wordpress-publisher` row is enabled and use a new or refreshed session.

> No site password is stored in the package. If the site URL and username are not configured, the plugin still loads and the tools report exactly which configuration is missing, instead of preventing DSH from starting.

## Configure the site and credentials

The base URL and username are resolved in this order:

1. `baseUrl` / `username` in the plugin row's `config`.
2. DSH credential-store refs `WP_BASE_URL` / `WP_USERNAME`.
3. Process environment variables `WP_BASE_URL` / `WP_USERNAME`.

The application password is read from the credential ref or environment variable named by `applicationPasswordEnv` (default `WP_APP_PASSWORD`). It is never written to plugin configuration, tool results, errors or logs.

Recommended credential file (`$DSH_HOME/.credentials.yaml`; on Linux usually `~/.dsh/.credentials.yaml`):

```yaml
version: 1
refs:
  WP_BASE_URL: 'https://www.example.com'
  WP_USERNAME: 'wordpress-user'
  WP_APP_PASSWORD: 'xxxx xxxx xxxx xxxx xxxx xxxx'
```

If a `refs:` block already exists, add these entries under it; do not create another `refs:` key. Do not commit this file and do not paste the password into chat.

Environment-variable alternative for a terminal-launched DSH:

```bash
export WP_BASE_URL='https://www.example.com'
export WP_USERNAME='wordpress-user'
export WP_APP_PASSWORD='xxxx xxxx xxxx xxxx xxxx xxxx'
dsh web
```

You can also keep the site URL and username in the plugin configuration and leave the password in the credential store:

```yaml
- id: wordpress-publisher
  name: '@liehong/dsh-wordpress-publisher'
  config:
    baseUrl: 'https://www.example.com'
    username: 'wordpress-user'
    applicationPasswordEnv: 'WP_APP_PASSWORD'
    defaultStatus: 'draft'
    autoInternalLinks: true
    maxInternalLinks: 4
    autoImage: true
    insertInlineImage: false
    setFeaturedImage: true
    externalImages: true
```

Create a dedicated application password in WordPress under **Users → Profile → Application Passwords**. Never use the account login password. The application password can be revoked independently; rotating it requires updating the credential/store value, not restarting DSH.

## Multi-site configuration

Every tool accepts the same optional `siteId`; omit it to use `defaultSiteId`. `wordpress_test_connection` returns `availableSites`. Existing single-site installs that do not create a site file or set `sites` keep using `WP_BASE_URL` / `WP_USERNAME` / `WP_APP_PASSWORD`, with default site ID `default`; existing scheduled jobs need no changes.

The default site file is `$DSH_HOME/wordpress-publisher/sites.json` (usually `~/.dsh/wordpress-publisher/sites.json` on Linux); `config.sitesFile` overrides the path. It holds routes and credential **reference names** only, never passwords or tokens. Example:

```json
{
  "version": 1,
  "defaultSiteId": "main-site",
  "sites": [
    {
      "id": "main-site",
      "adapter": "wordpress",
      "baseUrlRef": "WP_BASE_URL",
      "usernameRef": "WP_USERNAME",
      "applicationPasswordEnv": "WP_APP_PASSWORD"
    },
    {
      "id": "cms",
      "adapter": "rest",
      "baseUrl": "https://cms.example.com",
      "auth": { "type": "bearer", "tokenEnv": "CMS_TOKEN" },
      "paths": { "create": "/api/articles", "update": "/api/articles/{id}", "get": "/api/articles/{id}", "search": "/api/articles", "health": "/api/health" }
    }
  ]
}
```

- **WordPress** — full multi-site support, including automatic internal links and images; each site can use a different `applicationPasswordEnv`.
- **Generic REST** — posts JSON articles, supports an `Idempotency-Key` header and configurable paths plus bearer/basic/header credential refs. Automatic links/images do not apply.
- **Static Git** — phase-1 read-only skeleton: validates the repository and plans a path, but does not write files or run git; `publish` returns `unsupported`.
- **Browser fallback** — interface only (`src/adapters/browser-fallback.ts`); disabled by default and does not depend on Playwright, Puppeteer or Chromium.

See [docs/MULTISITE.md](docs/MULTISITE.md) and [docs/sites.example.json](docs/sites.example.json) for fields, the REST contract, the idempotency ledger and error categories. The detailed guide is in Chinese.

## Usage

Describe the task in a session; the bundled skill guides the full workflow:

- “Write a long-tail article about keeping 元宝鸡 and save it as a draft with automatic internal links and an image.”
- “Publish this Markdown article as a draft in the 养殖问答 category and automatically choose an ornamental-chicken image.”
- “Preview automatic internal links and image selection for post 366 without saving.”
- “Enhance post 366 with internal links and a featured image.”
- “Search the site for 越南小竹鸡 posts and show me the available category IDs.”

### Tool arguments

`wordpress_auto_publish_post`:

| Argument | Description |
| --- | --- |
| `siteId` | Optional configured site ID; omit to use the default site |
| `title` | Required for a new post; omit on update to keep the current title |
| `content` | Required for a new post; omit on update to enhance the current body |
| `content_format` | `markdown` (default) or `html` |
| `post_id` | Existing post ID to update; omit to create. WordPress uses numeric IDs; REST IDs may be strings |
| `status` | New posts default to `draft`; omit on update to keep the current status |
| `slug` / `excerpt` | Optional slug and excerpt |
| `categories` / `tags` | Category/tag IDs or names; WordPress uses numeric IDs, and categories also improve related-post scoring |
| `featured_media` | Force an existing media ID; `0` removes the featured image on update |
| `auto_internal_links` | Whether this call adds internal links; defaults to plugin config |
| `max_internal_links` | Maximum new links for this call, 0–10 |
| `auto_image` | Whether this call selects an image (site library first, licensed external fallback when configured) |
| `external_image` | Whether this call may fetch a licensed external ornamental-chicken image when the media library has no suitable match; defaults to plugin config |
| `insert_inline_image` | Whether to insert the selected image into the body (skipped if an image is already present) |
| `set_featured_image` | Whether the selected image becomes the featured image |
| `dry_run` | Preview search, links and image choices without changing posts or uploading media; external images are not downloaded |

In a dry run, `internalLinks` marks each link as `inline` or related-reading. `image.featuredSet`, `image.inlineInserted` and `image.altUpdated` describe the planned actions. For external images, `image.external` and the rendered output include the author, license and source page. After a real call, the result includes the post ID, status, URL and edit URL.

`wordpress_search_content` accepts `siteId`, `query` (empty lists recent content) and `max_results` (1–20, default 8). Its `categories` array (up to 30 items) includes IDs and counts.

## Configuration reference

| Field | Default | Meaning |
| --- | --- | --- |
| `baseUrl` | none (falls back to `WP_BASE_URL`) | WordPress site root; subdirectory installs are supported, no trailing slash, and no embedded userinfo, query string or fragment |
| `username` | none (falls back to `WP_USERNAME`) | WordPress username |
| `applicationPasswordEnv` | `WP_APP_PASSWORD` | Credential ref / environment variable name for the application password |
| `defaultStatus` | `draft` | Default status for new posts: `draft`, `publish`, `pending`, `private` |
| `timeoutMs` | `15000` | Per-request REST timeout in milliseconds |
| `sites` | none | Inline multi-site entries; when present, legacy top-level `baseUrl`/`username` no longer synthesize a site |
| `sitesFile` | `$DSH_HOME/wordpress-publisher/sites.json` when it exists | Multi-site JSON file path |
| `defaultSiteId` | automatic for one site; required for multiple sites without a default | Site used when a tool omits `siteId` |
| `idempotency` | `true` | Create idempotency; `false` disables it, or use `{ enabled, file, maxRecords }`; default ledger `$DSH_HOME/wordpress-publisher/idempotency.json` |
| `autoInternalLinks` | `true` | Default automatic-link switch |
| `maxInternalLinks` | `4` | Default maximum new links per auto publish (0–10) |
| `relatedLinks` | `true` | Use the related-reading block when no safe anchor exists |
| `relatedSectionTitle` | `相关阅读` | Related-reading heading |
| `autoImage` | `true` | Default automatic-image switch |
| `insertInlineImage` | `false` | Insert the chosen image into the body; usually unnecessary when the theme prints featured images |
| `setFeaturedImage` | `true` | Set the chosen image as the featured image |
| `imageFallback` | `true` | Allow a generic ornamental-chicken image when no breed-specific image exists (site or external source) |
| `defaultImageAlt` | `观赏鸡图片` | Fallback alt when the selected media has none |
| `externalImages` | `true` | Fetch and upload a licensed Wikimedia Commons image when the site media library has no suitable match |
| `externalImageMinWidth` | `800` | Minimum external image width in pixels (400–4000) |
| `externalImageUserAgent` | package identifier | User-Agent for external API requests; one line, at most 256 characters, and may include contact details |
| `minAnchorLength` | `2` | Minimum characters/word units for ordinary inline anchors (2–30); higher means fewer and longer anchors |
| `searchMaxPosts` | `300` | Maximum published posts scanned (1–2000) |
| `searchMaxMedia` | `300` | Maximum image media items scanned (1–2000) |
| `updateMediaAlt` | `true` | Fill an empty alt attribute on the selected media |
| `topicGroups` | built-in ornamental-chicken groups | Array of `{ id, label?, keywords, weight? }`; replaces the default dictionary |
| `breeds` | built-in breed list | Array of `{ name, aliases, searchTerms? }`; `searchTerms` feeds external image search and replaces the default breed dictionary when supplied |
| `excludePostIds` | `[]` | Post IDs that must never be link targets |
| `excludeImageIds` | `[]` | Media IDs that must never be selected automatically |
| `registerSkill` | `true` | Register the embedded `wordpress-auto-publish` skill |

## External images and licensing

- External images come only from **Wikimedia Commons**. The plugin does not scrape general image search results and does not generate images.
- Search uses the `searchTerms` of the primary breed (or of the sole detected breed) first. The built-in breed list includes English search terms such as `Serama chicken`; custom `breeds` entries can add their own `searchTerms`.
- Only clearly identified **CC BY, CC BY-SA, CC0 or public-domain** images are accepted. Licenses containing NC or ND terms, GFDL, unknown licenses and missing license metadata are skipped.
- Images are downloaded only over HTTPS from Wikimedia image hosts, within a size limit, and after checking Content-Type and the JPEG/PNG/WebP file signature.
- Each new image is uploaded to the WordPress media library with title, alt, caption, description, source, author and license metadata. A marked image-credit block is added to the article; a later run replaces that block instead of duplicating it.
- Text heuristics reject obvious mismatches, including descriptions that say “not a …”, food/meat images, cockfighting/blood imagery and irrelevant egg/chick images. These checks use provider metadata rather than visual recognition, so human review is still recommended.
- Filtering is an engineering safeguard, not legal advice. Confirm attribution and usage requirements for your site, jurisdiction and intended commercial use.
- Disable external images with `externalImages: false` (plugin config) or `external_image: false` (per call). A `dry_run` does not download or upload external images.

## Embedded skill

The registered `wordpress-auto-publish` skill tells the agent to:

1. Use the available host `web_search` (and `web_fetch` when needed) to research the topic.
2. Write the Markdown article without manually adding links or guessing media IDs.
3. Call `wordpress_auto_publish_post`, defaulting to draft unless the user explicitly asks for a public post.
4. Report the post ID/status/URL, the links actually added, the chosen image and all warnings.

This is how automatic search covers pre-writing research; the publishing tool itself owns site search, internal links and image selection. When needed it queries licensed Wikimedia Commons images, but it contains no general image-search scraping or image-generation calls.

## Safety and limitations

- Each site's URL, username/token and article content are sent only to that site's configured adapter. When external images are enabled, only article-derived search keywords are sent to Wikimedia Commons; WordPress application passwords and other site credentials are never sent there or to another site. Site files reject plaintext passwords/tokens and accept credential-store references only.
- The application password is read from the credential store/environment and is never returned in tool output or errors.
- WordPress work goes through REST: reading users, published posts, categories and media; creating/updating posts; uploading external images; updating media alt, title, caption and description.
- Does not delete posts or media, and does not replace existing media files. External images become new media attachments. If an image upload succeeds but the post save then fails, the attachment may remain because the plugin does not delete media.
- External downloads use a host allow-list, HTTPS, MIME/file-signature checks and a size limit. Only clear CC BY, CC BY-SA, CC0 and public-domain licenses are accepted.
- Source and license information is saved on the media item and in a visible article credit. Provider metadata can be incomplete or wrong, and matching remains heuristic; the site owner remains responsible for final attribution and license review.
- Does not read or publish local files; the body comes from the tool call.
- Site image matching uses titles, alt text, captions, descriptions and source-post titles; external matching uses Wikimedia metadata. Neither is visual recognition, and the plugin does not generate images.
- Ranking is heuristic, based on the configured topic and breed dictionaries. Use `dry_run` before the first real publish on a new site or a new vocabulary.
- Themes that already print featured images may visually duplicate the image if `insertInlineImage` is enabled. It is off by default.
- Generic REST and static Git sites do not get automatic search/image selection. The static Git adapter is read-only and writes no files.
- No Playwright, Puppeteer or Chromium runtime is bundled; the browser fallback is interface-only so a low-memory server does not keep a browser resident.

## Development

```bash
npm install
npm run build
npm test
```

`npm test` builds first and then runs `node --test`. The suite covers Markdown rendering, automatic ranking, safe anchor insertion, related-reading blocks, site image selection/exclusion, external image search/license filtering/download checks/upload and attribution, configuration resolution, DSH credential reads, mocked WordPress create/update/preview flows, multi-WordPress routing, site files, generic REST, the static-Git skeleton, idempotent replay, error categories and the absence of a browser dependency.

Main files:

- `src/plugin.ts` — DSH Host entry and the four unified tools (`siteId`).
- `src/config.ts` — configuration validation and multi-site resolution.
- `src/sites.ts` — site files, adapter configuration and credential-reference validation.
- `src/runtime.ts` — site routing, adapter construction, idempotency and error context.
- `src/article.ts` — shared Article model and Markdown → HTML normalization.
- `src/errors.ts` — error taxonomy.
- `src/idempotency.ts` — DSH-private idempotency ledger.
- `src/adapters/wordpress.ts` — original WordPress REST client plus the WordPress SiteAdapter.
- `src/adapters/rest.ts` — generic REST adapter.
- `src/adapters/static-git.ts` — read-only static-Git skeleton.
- `src/adapters/browser-fallback.ts` — interface only; not enabled by default.
- `src/adapters/types.ts` — SiteAdapter contract.
- `src/automation.ts` — topic/breed detection, related-post ranking, anchor selection/injection, media selection.
- `src/auto-publish.ts` — WordPress auto-publish orchestration.
- `src/external-images.ts` — Wikimedia Commons search, license filtering and download validation.
- `src/index.ts` — compatibility exports (WordPress client plus new core types).
- `src/skill.ts` — embedded skill text.
- `lib/markdown.js` — dependency-free Markdown-to-HTML renderer.
- `test/` — Node tests.
- `docs/` — plugin detail image and illustration.
- `marketplace/` — draft listing for the DSH community plugin market.

## Open source and publishing

Release, deployment and market-submission steps are documented in [docs/RELEASING.md](docs/RELEASING.md).


MIT licensed. Source of truth: [liecun/dsh-wordpress-publisher](https://github.com/liecun/dsh-wordpress-publisher). npm package: `@liehong/dsh-wordpress-publisher`.

The community-market listing draft lives at `marketplace/liecun__dsh-wordpress-publisher.yml`. To be listed by awesome-dsh-plugin / dshmarket, the public GitHub repository must be at least one day old, carry the `dsh-plugin` topic, and the published npm version must be installable. Those conditions are checked before the listing PR is submitted.

For the full Chinese documentation, see [README.md](README.md).
