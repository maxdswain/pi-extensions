# Releasing a Pi extension

`pi-shell`, `pi-browser` and `pi-model-discovery` have independent npm versions under `@maxdswain`. The repository root is never published.

## Normal releases

1. Merge Conventional Commits into `main`. For example, a `fix(shell): …` change under `packages/pi-shell/` earns a patch, a `feat:` earns a minor, and a `BREAKING CHANGE:` footer earns a major. **Changed paths**, not the commit scope, determine which packages are affected. Use a conventional PR title if squash-merging.
2. After the Linux workspace checks/tests and Windows shell tests pass, release-please opens or updates a separate PR for each affected package listed in [the release config](.github/release-please-config.json). Review its `CHANGELOG.md`, `package.json`, workspace entry in the root lockfile, and [version manifest](.github/release-please-manifest.json). Merge only the PRs you want to release. No hand-edited version bump or tag is needed.
3. After tests pass on the merge, the Release workflow creates a component tag (e.g. `pi-shell-v0.2.0`) and GitHub Release. It runs `npm pack` for that workspace at the tag, attaches the `.tgz` to the release, and publishes **that same file** publicly via npm OIDC. No build: Pi loads `src/*.ts`. Ordinary pushes and unmerged release PRs do not publish new versions.

From npm, use `pi install npm:@maxdswain/pi-shell` (substitute the package you want). To use a GitHub Release instead, download the **attached `.tgz`**, not GitHub’s monorepo source archive. For example, in a new permanent directory:

```sh
gh release download pi-shell-v0.2.0 -R maxdswain/pi-extensions -p '*.tgz'
tar -xzf maxdswain-pi-shell-0.2.0.tgz
npm install --prefix ./package --omit=dev
pi install ./package
```

Use an actual release tag and filename, keep the extracted directory, and reload Pi.

## One-time setup

- **GitHub:** Land the three workspaces, their matching lockfile entries and these workflow/config files on `main`. Enable Actions and **Settings → Actions → General → Workflow permissions → Allow GitHub Actions to create and approve pull requests**. The workflow uses the built-in `GITHUB_TOKEN`, not a PAT. Approve test runs on bot-created PRs if GitHub requests it. Protect `main`, review changes to release automation, and restrict changes to release tags. GitHub Release assets must be uploadable after release creation (do not enable immutable releases with this workflow).
- **npm account and scope:** [Create an npm account](https://docs.npmjs.com/creating-a-new-npm-user-account/), verify the email, and enable account 2FA. The names in this repository require write access to the [scope](https://docs.npmjs.com/about-scopes/) `@maxdswain`: use the npm username `maxdswain` if available, or an npm organization named `maxdswain` granting you publish access. GitHub ownership does not reserve npm names. If the scope is unavailable, resolve ownership or rename the packages and the workflow's scope check before releasing.
- **Bootstrap each new name once, locally.** npm [requires an existing package to configure trust](https://docs.npmjs.com/cli/v12/commands/npm-trust/#prerequisites). Before merging the first release PR, check out the reviewed `0.1.0` baseline, run `npm ci`, `npm run check`, and `npm test`, then log in interactively with `npm login`. With Node ≥22.14 and npm ≥11.15, follow npm’s [staged publishing guide](https://docs.npmjs.com/staged-publishing/). For example, from the repo root:

  ```sh
  (cd packages/pi-shell && npm pack --dry-run && npm stage publish --access public)
  ```

  This registers the new name with a public `0.0.0-stage` placeholder. Review the staged **0.1.0** contents and approve with 2FA on npmjs.com (**Staged Packages**); repeat for the other two names. Alternatively, an authorized maintainer can make the one-time baseline publish interactively with `npm publish --access public` in each reviewed package directory. Never run the bootstrap on a future version that CI is about to publish. `0.1.0` in the manifest is the starting version, not a request for CI to publish `0.1.0`. For the initial releases, create `pi-shell-v0.1.0`, `pi-browser-v0.1.0` and `pi-model-discovery-v0.1.0` GitHub Releases pointing at the reviewed baseline, using each package's changelog and the same tarball as npm.
- **Configure trust per package**, just before its first automated release. On npmjs.com → package **Settings → Trusted publishing → GitHub Actions**, enter owner **`maxdswain`**, repository **`pi-extensions`**, workflow filename **`release.yml`** (not the path), **no environment**. Enable **direct `npm publish`**; stage-only permission is insufficient. No separate dist-tag permission is needed. Each `package.json` must point `repository.url` at this GitHub repository. The workflow uses GitHub-hosted runners and Node 24 with bundled npm (OIDC requires npm ≥11.5.1); npm supplies provenance automatically for a public package from a public repo.
- **Validate trust within two days** by merging the release PR and checking the public package, version and provenance on npm. Unused new trust configurations expire; delete and recreate an expired one. Set package **Publishing access → Require two-factor authentication and disallow tokens** and log out locally (`npm logout`). Do not add `NPM_TOKEN`, `NODE_AUTH_TOKEN`, or an npm credential to GitHub. See [npm trusted publishers](https://docs.npmjs.com/trusted-publishers/).

## Recovery

Fix the failure and **Re-run failed jobs** on the release run. A full rerun also finds package tags on the tested commit. If the release already exists on a different commit (for example, release-please caught up after a failed run), retry the exact GitHub Release tag instead of publishing from today’s `main`:

```sh
gh workflow run release.yml --ref pi-shell-v0.2.0
```

The tag must contain this workflow. Recovery tests that revision again, verifies the package name/version and published GitHub Release, and completes missing steps. An existing asset or exact npm version is skipped **only if its digest matches**. A registry error other than a version 404 stops the job. Investigate a mismatch; do not move the tag, overwrite a different asset, or unpublish an npm version. Release a corrected version if necessary.
