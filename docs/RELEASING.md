# Releasing and deploying

This document records the release path for maintainers.

## 1. Local checks

```bash
npm install
npm test                 # builds, then runs all Node tests
npm pack --dry-run       # inspect the files that will be published
```

Update the version in `package.json` and `CHANGELOG.md` first. The version in `CHANGELOG.md` should match the version being published.

## 2. Publish to npm

Login with an npm account that can publish `@liehong/dsh-wordpress-publisher`, or use an npm granular access token with publish permission (session-based auth may require a browser). Then:

```bash
npm publish --access public --registry=https://registry.npmjs.org
```

If the token is stage-only, stage the version and approve it with 2FA in the npm account:

```bash
npm stage publish --registry=https://registry.npmjs.org
npm stage list
# The maintainer approves the staged version at npmjs.com -> Staged Packages,
# or with: npm stage approve <stage-id> --registry=https://registry.npmjs.org
```

Staged publishing is a human release gate: approving requires two-factor authentication.

Verify the artifact after publishing, not just the CLI message:

```bash
npm view @liehong/dsh-wordpress-publisher version dist-tags --registry=https://registry.npmjs.org
curl -fL -o /dev/null https://registry.npmjs.org/@liehong/dsh-wordpress-publisher/-/dsh-wordpress-publisher-2.1.0.tgz
```

A fresh npm release can be hidden from `dsh plugin add` for a short pnpm protection window. Pin the version when installing immediately. If the configured mirror has not caught up, publish/install against `https://registry.npmjs.org` or wait for mirror sync.

## 3. Publish the source on GitHub

Create the public repository `liehong/dsh-wordpress-publisher`, add the `dsh-plugin` topic, and push `main`. The committed `dist/` plus `dsh.bundle.patch` make source/GitHub installs work without a build step. Keep `dist/` up to date with `npm run build` when changing `src/`.

Optionally create a GitHub Release tagged `v2.1.0` and attach `liehong-dsh-wordpress-publisher-2.1.0.tgz`. A release asset is not required when the npm package is available, but it gives users a source-independent fallback.

## 4. Submit to the DSH community market

The community market is `awesome-dsh-plugin` / dshmarket. It is a curated GitHub list:

1. The new repository must be at least one day old and carry the `dsh-plugin` topic.
2. Fork `awesome-dsh-plugin/awesome-dsh-plugin`.
3. Copy `marketplace/liehong__dsh-wordpress-publisher.yml` from this repository to `data/plugins/liehong__dsh-wordpress-publisher.yml` in the fork.
4. Commit, push, and open a pull request. The entry is one file; do not edit the generated READMEs by hand.
5. Wait for the site/CI checks and maintainer review. Merging the PR makes the entry appear in the community market after the site rebuild.

If an npm release is not available, the listing must instead point at a GitHub Release tarball. Do not leave a broken npm URL in the listing.

## 5. Deploy into the running DSH profile

From the package directory or npm:

```bash
dsh plugin --profile web add /absolute/path/dsh-wordpress-publisher
# or
dsh plugin --profile web add @liehong/dsh-wordpress-publisher@2.1.0
```

The bundle's own patch inserts the `wordpress-publisher` row with no site URL or username, so a public install contains no site-specific defaults. Configure the site using the plugin config, DSH credential refs `WP_BASE_URL` / `WP_USERNAME` / `WP_APP_PASSWORD`, or environment variables with the same names. See the README for the credential file format.

The developer's local credential refs are stored only in that machine's DSH credential store and must not be committed to the repository.

Restarting DSH or triggering a profile recomposition reloads the Host plugin. A quick verification is:

- Plugins page shows `wordpress-publisher` as active.
- A new session lists `wordpress_auto_publish_post` and `wordpress_search_content`.
- The skill catalog lists `wordpress-auto-publish`.
- A `dry_run` call against an existing post makes no writes.
