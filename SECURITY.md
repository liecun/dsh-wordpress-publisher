# Security

Please report vulnerabilities privately through GitHub's security advisory feature on this repository, or by contacting the maintainer through the repository's listed channels.

Do not include WordPress application passwords, API keys, or other secrets in issues, pull requests, screenshots, or logs. The plugin reads credentials from the DSH credential store or process environment and treats them as secrets; its README describes the recommended configuration.

The plugin makes network requests only to the WordPress site configured for the current call. The bundled web-research workflow is performed by the DSH agent through the host's configured web tools, not by a hidden network path inside the publishing tool.
