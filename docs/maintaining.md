# Maintaining Dashledge

These steps are for the maintainer. They sign with the HORIZN INC Developer ID, notarize with the maintainer's Keychain profile and publish GitHub releases, so they won't work from a fork. To work on Dashledge yourself, see [Development](../README.md#development) in the README and [`CONTRIBUTING.md`](../CONTRIBUTING.md).

## Build and sign a personal copy

Develop each widget in its own Git worktree and branch from the latest `origin/main`. Test it there and open one pull request per widget targeting `main`. Once all widget PRs for the release have merged, sync a clean `main` checkout and run the following commands. You can run the signing step in a separate Mac Terminal session.

```sh
npm test
./scripts/package-mac.sh --prepare-only
./scripts/sign-mac.sh "$PWD/dist/Dashledge.app"
```

The signing script signs the app and its bundled runtime, verifies them, creates the release ZIP, and installs and opens the app. If you built in a custom output directory, pass the path to that directory’s app. For a personal build with a bundled Run-DMD card, set `RUNDMD_IMAGE` to your card image when preparing the bundle.

## Publish a macOS release

Run `node scripts/release-version.mjs 0.6.0` with the intended version, then merge the version changes and release content into main. From Mac Terminal run `./scripts/release-mac.sh`. The command checks out main, runs the JavaScript and Rust tests on the same Apple Silicon Mac that builds the app, signs with the HORIZN INC Developer ID, and notarizes using the `ember-notary` Keychain profile. It publishes the Apple Silicon ZIP and SHA-256 checksum under the matching version tag and verifies GitHub marks it Latest.

The authenticated GitHub CLI account needs permission to publish releases. Set `DASHLEDGE_NOTARY_PROFILE` to use a different notary profile. Public builds omit personal Run-DMD artwork. Publishing the release also starts **Windows and Linux packages** (`.github/workflows/packages.yml`). It builds from the release's tag and, in about 15 minutes, attaches `Dashledge-v<version>-windows-x64-setup.exe`, `Dashledge-v<version>-linux-x64.AppImage`, `Dashledge-v<version>-linux-x64.deb` and `Dashledge-v<version>-linux-x64.rpm`, each with its `.sha256` file. Until they're attached, Windows and Linux copies aren't offered the update, so check that the run passed. The Windows installer isn't signed yet. Once winget is set up, the same run's **Submit to winget** job opens a pull request in microsoft/winget-pkgs. [`AGENTS.md`](../AGENTS.md) → Cutting a public Dashledge release says which jobs are safe to rerun: once **Submit to winget** has run, rerun only it, since a rebuilt installer no longer matches the hash winget recorded. Publishing the release rebuilds [dashledge.com](https://github.com/dgruhin-hrizn/dashledge-site) on its own: `.github/workflows/site-rebuild.yml` calls the site's Vercel deploy hook, stored in the `VERCEL_SITE_DEPLOY_HOOK` secret, so the site's metadata and demo pick up the new version. To rebuild the site by hand, run **Rebuild dashledge.com** from the Actions tab.

## Refresh the README screenshots

The screenshots in `docs/screenshots/` come from the website’s demo. In a checkout of [dashledge-site](https://github.com/dgruhin-hrizn/dashledge-site), build it against this repository and capture each page at 2560 × 720:

```sh
node build.mjs --app ../dashledge
tools/shot.sh dist weather weather.png 14000
```

Run one capture at a time, then resize to 1600 × 450 JPEG. Leave out pages that show third-party artwork, such as album covers and posters.
