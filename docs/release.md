# Release

This document is for maintainers preparing a tagged Flow release.

For local build and packaging steps (including Linux `.deb` and macOS `.dmg`), see `docs/build.md`.

## Supported Release Artifacts

The release workflow publishes these assets for each version:

- `flow-<version>-linux-amd64.tar.gz`
- `flow-<version>-linux-amd64.sha256`
- `flow-<version>-darwin-amd64.tar.gz`
- `flow-<version>-darwin-amd64.sha256`
- `flow-<version>-darwin-arm64.tar.gz`
- `flow-<version>-darwin-arm64.sha256`
- `flow-<version>-windows-amd64.zip`
- `flow-<version>-windows-amd64.sha256`
- `flow-<version>-windows-arm64.zip`
- `flow-<version>-windows-arm64.sha256`
- `flow-install.sh`

The only installer asset is `flow-install.sh`, generated from `scripts/install.sh` by `scripts/gen-flow-install.sh`; `scripts/install.sh` is the single source of truth for installer logic and is not published as a release asset.

## Release Order

1. Set the release version in `internal/buildinfo/VERSION`.
2. Build and validate the frontend and Go packages locally.
3. Build all release archives and installable desktop packages locally.
4. Review the worktree and keep only tracked release-source changes.
5. Commit the version change and any generated release updates.
6. Create and push the matching git tag.
7. Let GitHub Actions publish the release assets.
8. Verify the uploaded archives, checksums, and installer asset (`flow-install.sh`) on the GitHub release page.

## What To Commit

Keep these changes if they changed as part of the release prep:

- `internal/buildinfo/VERSION`
- `frontend/package.json`
- `frontend/package-lock.json`
- `.github/workflows/release.yml`
- `.github/release.yml`
- `docs/release.md`
- `README.md`
- `docs/reference.md`
- `packaging/`
- `scripts/`

Do not commit disposable local build output:

- `dist/`
- `internal/httpapi/static/` emitted bundles (`index.html`, `assets/**`)
- temporary install directories used to test `scripts/install-local-release.sh`

Before committing, inspect the boundary explicitly:

```bash
git status --short
git diff -- . ':(exclude)dist/**'
```

## Exact Commands

Update the version file:

```bash
printf '0.1.0\n' > internal/buildinfo/VERSION
version="$(tr -d '[:space:]' < internal/buildinfo/VERSION)"
bash ./scripts/sync-frontend-version.sh "$version"
```

Run local validation:

```bash
cd frontend
npm run build

cd ..
go test ./...
```

`npm run build` calls `scripts/sync-frontend-version.sh` automatically, and `scripts/build-release.sh` does the same before `npm ci`, so the frontend manifest version stays aligned with `internal/buildinfo/VERSION` across local and release builds.

Build release archives locally:

```bash
bash ./scripts/build-release.sh linux amd64
# darwin builds are CGO desktop builds: run them on macOS
FLOW_SKIP_FRONTEND_BUILD=1 bash ./scripts/build-release.sh darwin amd64
FLOW_SKIP_FRONTEND_BUILD=1 bash ./scripts/build-release.sh darwin arm64
# windows is a desktop cross-compile (CGO off, Wails pure-Go webview) and works from any host
bash ./scripts/build-release.sh windows amd64
```

Build installable desktop packages locally:

```bash
# Linux .deb
bash ./scripts/build-package-linux.sh amd64

# macOS .dmg (run on macOS)
bash ./scripts/build-package-macos.sh amd64
bash ./scripts/build-package-macos.sh arm64
```

Packaging assets used by these scripts:

- Linux source icon: `frontend/src/assets/flow_logo_linux.png` (1024×1024); packaged as hicolor sizes 16–512 from `packaging/linux/icons/`
- macOS source icon: `frontend/src/assets/flow_logo_macos.png` (1024×1024); bundled as `.icns` with 16/32/128/256/512 @1x and @2x
- Windows icon: `packaging/windows/flow.ico` (16, 20, 24, 32, 40, 48, 64, 128, 256), embedded into the exe via `cmd/flow/rsrc_windows_<arch>.syso`

Optional local install from the archive built for the current machine:

```bash
bash ./scripts/install-local-release.sh
```

Create the release commit and tag:

```bash
git add internal/buildinfo/VERSION frontend/package.json frontend/package-lock.json docs/release.md README.md docs/reference.md scripts/ .github/workflows/release.yml .github/release.yml
git commit -m "Prepare release ${version}"
git tag "v${version}"
git push origin HEAD
git push origin "v${version}"
```

If you need to publish the workflow manually instead of pushing a tag, run the `Release` workflow in GitHub Actions and pass either `${version}` or `v${version}` as `release_tag`.

## Expected GitHub Actions Behavior

The workflow at `.github/workflows/release.yml`:

- accepts either `${version}` or `v${version}` tags,
- verifies the tag matches `internal/buildinfo/VERSION`,
- builds Linux, macOS, and Windows release archives (Windows desktop binaries are cross-compiled from Ubuntu; macOS builds run on `macos-latest` because they need the Apple SDK),
- uploads the per-target `.tar.gz`/`.zip` and `.sha256` files,
- uploads the generated `flow-install.sh` script as a dedicated `installers` artifact (staged by `scripts/build-release.sh` into `dist/`),
- publishes all archives, checksums, and installer scripts as release assets.

## Installer Commands

From a downloaded release asset:

```bash
bash ./flow-install.sh
bash ./flow-install.sh 0.1.0
bash ./flow-install.sh v0.1.0
```

From a repository checkout:

```bash
bash ./scripts/install-local-release.sh
```