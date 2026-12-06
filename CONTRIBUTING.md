# Contributing to Dashledge

Thanks for helping. Bug fixes, widget improvements and docs are all welcome.

- **Building a plugin?** You don't need a pull request here. Build it in your own repository and submit it to the Plugin Directory. [`widgets/README.md`](widgets/README.md) walks you through it.
- **Something bigger?** Open an issue first, so we can agree on the approach before you spend time on it.
- **Found a security problem?** Don't open an issue or a pull request. Report it privately, as [`SECURITY.md`](SECURITY.md) explains.

## Make a change

1. Fork `dgruhin-hrizn/dashledge` and create a branch from the latest `main`.
2. Install with `npm ci` and run the app with `npm run dev`. If you like, `npm run hooks` turns on the Git hooks in `.githooks/`. They run the quick tests and the rules check at each commit, and `npm test` before a push that changes Rust. CI runs the same checks either way.
3. Make one change per pull request. Follow [`AGENTS.md`](AGENTS.md) for widget design, settings, package rules and the security rules in **Rules for widgets, plugins and the host**, and [`docs/widget-packages.md`](docs/widget-packages.md) if you touch how packages load.
4. Run `npm test`. It runs the JavaScript and Rust tests.
5. Open a pull request into `main` and fill in the template.

## Pull requests

Two checks run on every pull request:

- **PR title, summary and type** checks the title and description and lists anything to fix. On a fork's pull request the list is on the check itself; on a branch of this repository the check also labels the PR and leaves a comment with the list. Edit the title or description and it runs again.
- **Tests and rules** runs `npm test` on macOS, and builds the app and runs the Rust tests on Linux and on Windows, so code that only the Mac has must stay behind `cfg(target_os = "macos")`. It also runs `scripts/check-rules.mjs` on the lines your PR adds or removes, checking them against the security rules in `AGENTS.md`. Run it yourself with `npm run check:rules`. A finding names its rule and how to fix it. If a flagged line is right as it is, add `// rules-allow: <rule> <reason>` on it. Some findings are only warnings, such as a change to the package bridge without a test. They don't fail the check; the maintainer looks at them in review.

Nothing merges until both pass and the maintainer approves.

### Title

Write the title as `type(scope): what changes`:

```text
feat(spotify): queue a track from search
fix(settings): keep a placement's colors after Cancel
docs(packages): explain the stream capability
```

- **Type:** one of the types below. It must match the box you tick in the description.
- **Scope:** optional. The widget, screen or area you changed, in lowercase, such as `spotify`, `settings`, `marketplace` or `packages`.
- **What changes:** at least 10 characters, saying what the change does. A title like `fix: update` or `chore: changes` doesn't pass.
- **Length:** 90 characters or fewer, with no period at the end and no "WIP". Open the PR as a draft if it isn't ready.
- **Breaking change:** add `!` after the type or scope, as in `feat(packages)!: require minAppVersion`, and explain under **Notes for review** what happens to existing placements, connections or packages. The PR also gets the `breaking change` label.

### Type and label

Tick exactly one box under **Type**. Contributors can't set labels on a fork's pull request, so the box is how you choose one: the maintainer applies the matching label.

| Box | Label | Use it when |
|---|---|---|
| `feat` | `type: feature` | Users or widget authors can do something new |
| `fix` | `type: fix` | Something that was broken now works |
| `docs` | `type: docs` | Only documentation changes |
| `refactor` | `type: refactor` | Code is restructured and behavior stays the same |
| `perf` | `type: performance` | Something is faster or lighter and behavior stays the same |
| `test` | `type: tests` | Only tests change |
| `chore` | `type: chore` | Build, CI, dependencies, releases or tooling |

If a change does two of these, split it into two pull requests.

### Description

- **Summary** (required, at least 50 characters): what changes and why. Name the widget, screen or package, and say what a reviewer should look at first.
- **How it was tested** (required): the commands you ran and what you tried in the app. For a widget, try the full Edge viewport and a compact placement.
- **Screenshots:** before and after, for any visible change.
- **Notes for review:** optional. What happens to existing placements, saved connections or installed packages, and anything you weren't sure about.

## Review

The maintainer reviews every pull request and is the only person who merges. Expect questions or requested changes. Push new commits to the same branch. Approval has to come after your last push, so a new push asks for a fresh review.

Workflows don't run on a fork's pull request until the maintainer allows them.

## Maintaining

Signing, notarizing, publishing a release and refreshing the README screenshots are in [`docs/maintaining.md`](docs/maintaining.md). They need the maintainer's signing identity and GitHub permissions.
