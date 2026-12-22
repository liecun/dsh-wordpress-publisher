![A Markdown article page passes through automatic site search and link insertion into a WordPress post with a selected ornamental-chicken image](preview.svg)

Site-post search and internal linking run automatically. Images come from the site media library first; when no usable match exists, licensed Wikimedia Commons images can be fetched, uploaded, attributed and cited.

Since 2.2.0 the four tools share one optional `siteId` selector for multiple WordPress sites, a generic REST adapter, or a read-only static-Git skeleton. Omitting `siteId` keeps the existing default site, tool names and draft-safe defaults.
