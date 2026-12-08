# Releasing

One version for the CLI and the plugin: `package.json`'s, the one npm package `@goszczu/oclean`, whose command is `oclean`. The plugin's workspace package,
`plugin/`, is private and has no version; the plugin reports the package's. SemVer `0.x`; while
`.changeset/pre.json` says pre mode `alpha`, versions are `0.1.0-alpha.N`. Every alpha is published to npm's
`latest` tag, so `"plugins": ["@goszczu/oclean"]` and `npx @goszczu/oclean` get it.
[Changesets](https://github.com/changesets/changesets) write the version and `CHANGELOG.md`.

## Every release

1. With a change someone using oclean would notice: `pnpm changeset`, pick `@goszczu/oclean`, a bump (`patch` for
   an alpha; in pre mode any bump gives the next `alpha.N`), and the changelog's words. Commit the
   `.changeset/*.md` with the change.
2. On `main`, `.github/workflows/release.yml` opens (or updates) the **Version Packages** pull request: it runs
   `changeset version`, which sets the version and writes the changelog's section from the changesets.
3. Review that pull request. GitHub does not start `check.yml` for a pull request the workflow's own token opened:
   run `pnpm check` and `pnpm e2e` (the `package` scenario installs the packed tarball into the real app) on its
   branch, or close and reopen it to start the checks. CI runs on Linux and skips the tests that need macOS (`tests/platform-skips.test.ts` lists
   them): run `pnpm check` on a Mac before merging it (or start `macos.yml` by hand: Actions → macos → Run workflow).
4. Merge it. The workflow's `publish` job (on GitHub-hosted Linux) runs `pnpm check`, then `pnpm release`
   (`scripts/release.ts`): `changeset publish`, i.e. `pnpm publish` with npm trusted publishing (OIDC; the first
   version only with a one-day token, below) and a provenance statement, then the tag `v<version>` and its GitHub
   release; then, for a version this run published, `npm dist-tag add @goszczu/oclean@<version> latest` unless
   `latest` already names it. In pre mode changesets refuses `--tag` and publishes under `alpha` while npm has no `latest`
   that is an alpha, so the move is what makes the bare name install the alpha. If the publish went through but the
   move failed, a rerun moves nothing (the version is on npm already): run the `npm dist-tag add` the job printed.

To leave alpha: `pnpm changeset pre exit`, then a changeset with the bump the release needs.

## Once, before the first release (the owner)

npm's trusted publishing is configured in a package's settings, so it needs the package to exist. The first
version is still published by CI, with a short-lived token used once:

1. **GitHub.** The repository is public (npm makes no provenance for a private one and refuses a publish that asks
   for it). Settings → Actions → General → Workflow permissions: allow GitHub Actions to create and approve pull
   requests (for the Version Packages pull request).
2. **A bootstrap token.** On npmjs.com → Access Tokens → Generate new token → Granular: read and write on all
   packages (`@goszczu/oclean` does not exist yet), expiry 1 day, "bypass 2FA" on. Save it as the repository secret
   `NPM_TOKEN` (`gh secret set NPM_TOKEN -R goszczynskip/oclean`).
3. **Merge the Version Packages pull request.** `release.yml`'s `publish` job publishes the first version with that
   token and a provenance statement (the job still has `id-token: write`).
4. **The trusted publisher,** on npmjs.com → `@goszczu/oclean` → Settings → Trusted publishing → GitHub Actions:
   user `goszczynskip`, repository `oclean`, workflow filename `release.yml`, no environment, and allow both **npm
   publish** (a configuration made after 2026-09-03 allows only `npm stage publish` unless publish is ticked) and
   **Allow npm dist-tag** (`pnpm release` moves `latest`; with OIDC that needs this and npm 11.21+, which the job
   installs; with the bootstrap token the move needs nothing more). npm checks nothing when it is saved: a wrong
   field shows only as a failed publish (ENEEDAUTH). It must be used for a publish within 2 days, or it expires and
   has to be made again.
5. **Drop the token:** `gh secret delete NPM_TOKEN -R goszczynskip/oclean`, revoke it on npmjs.com, then the
   package's Settings → Publishing access → "Require two-factor authentication and disallow tokens". From then on
   every publish goes through OIDC (npm tries OIDC before any token).

`package.json`'s `repository.url` must stay `git+https://github.com/goszczynskip/oclean.git`: npm compares it with
the repository the workflow runs in.
