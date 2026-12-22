# Security

Please report vulnerabilities privately through GitHub's security advisory feature on this repository, or by contacting the maintainer through the repository's listed channels.

Do not include WordPress application passwords, API keys, or other secrets in issues, pull requests, screenshots, or logs. The plugin reads credentials from the DSH credential store or process environment and treats them as secrets; its README describes the recommended configuration.

Each site's credentials and article content are sent only to the adapter target configured for that site (a WordPress base URL or a configured REST base URL). The site file and inline site configuration accept credential reference names, not plaintext passwords or tokens; secret-like keys are rejected. Site base URLs reject embedded userinfo and query strings/fragments, and REST endpoint paths reject query strings/fragments. When external image acquisition is enabled, the plugin sends article-derived search keywords to the Wikimedia Commons API and downloads candidate images only from an allow-list of Wikimedia image hosts. WordPress application passwords and other site credentials are never sent to those external services or to another site. Disable external images with `externalImages: false` or per-call `external_image: false` if the site must not contact third-party APIs.

The browser-fallback module is an interface only. The package does not depend on Playwright, Puppeteer or Chromium and does not launch a browser by default.

The bundled web-research workflow is performed by the DSH agent through the host's configured web tools, not by a hidden network path inside the publishing tool. External image licensing is filtered by the plugin (CC BY, CC BY-SA, CC0 and public domain; NC, ND, GFDL and unknown licenses are rejected), but the site owner remains responsible for checking provenance and attribution requirements. External uploads create new media-library attachments; a failed post save can leave that attachment behind because the plugin does not delete media.
