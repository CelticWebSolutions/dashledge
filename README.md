<h1><img src="docs/brand/dashledge-icon.svg" width="58" align="middle" alt=""> &nbsp;<img src="docs/brand/dashledge-wordmark.svg" width="260" align="middle" alt="Dashledge"></h1>

**Put it on the ledge.** Dashledge turns the CORSAIR XENEON EDGE into a customizable touch dashboard for Mac. Give Apple Music the whole display, keep a Slack thread beside your calendar, or swipe to a page of live Mac and server metrics.

## Get started

1. Open the [releases page](https://github.com/dgruhin-hrizn/dashledge/releases/latest) for the latest build. For a Dashledge ZIP, expand it and move **Dashledge.app** to **Applications**. Quit an existing copy of Dashledge or its predecessor, Edge Workbench, before launching the new version.
2. Open **Settings → Pages & layouts**, add a page, and choose **Add widget**. Give one widget the whole screen or split the page into sections. The page shows live as you edit it, and **Show Window Preview** opens it in a floating window.
3. In **Display & touch**, turn **Show on the Edge** on. If Dashledge picks another screen, choose the EDGE under **Display**. Enable direct touch and grant Input Monitoring if macOS asks. **Test touch** shows a circle on the Edge and reports where your tap landed. Turn **Show on the Edge** off to release the panel. The window preview keeps working either way.
   If the macOS Dock keeps jumping onto the Edge, turn on **Keep the Dock off the Edge** in the **Dock** panel of the same tab. It holds the pointer a few points short of the Edge’s Dock-side edge, so the Dock stays on your main display. It needs Accessibility (Device Control and Data Access on macOS 27), and it only works when part of your main display’s Dock-side edge has no display beyond it. The panel explains your arrangement and how to fix it.
4. Swipe left or right to change pages. Over a carousel, start at either bezel. Swipe up from the bottom middle, tap the middle of the left edge or press **Option-P** for the page selector. It marks pages with tiles that need a fix, and **Edit on Mac** opens the current page in Settings.

The menu-bar icon reopens Settings. It opens on **Overview**, which lists anything that needs you, such as a widget without a connection, a permission that’s off in macOS or an update waiting for approval. Each item has the button that fixes it. You can also run the dashboard in a resizable window using **Show Window Preview**.

## What goes on the ledge?

| Widget | What you can see or do |
| --- | --- |
| AI Plan Monitor | See the tightest Claude or Codex allowance on a dial, when it resets, and whether your current pace runs it out before then. Each account shows its plan (Max, Pro, Plus…), its other windows, a reached limit and any banked Codex resets. An account without a reading says why, such as which profile to sign in to, and a reading that couldn’t be refreshed shows its age. The Edge shows readings only. Choose the accounts each placement shows, and name them, in **Pages & layouts**; one chosen account fills the tile. The list shows each account’s status and offers **Check now**. Sign in to Claude Code or Codex on your Mac. Dashledge bundles Anthropic’s Claude Agent and TypeScript SDKs and OpenAI’s Codex SDK to read subscription windows without sending prompts. It also discovers named profiles in `~/.claude-NAME` and `~/.codex-NAME` with their provider settings file. Provider artwork from LobeHub ships inside the app. |
| Market Watch | Follow real-time IEX trades for US stocks and ETFs. Use **Edit list** to add or remove US tickers per placement. Stock and ETF logos load automatically from LogoAPI.sh, with ticker initials for missing artwork. Pre-market and after-hours trades carry a session label, and after-hours movement is measured from the last observed regular-session IEX price. Connect an Alpaca paper or live account in **Settings → Connections** using its API key ID and secret. |
| Apple Music | Browse playlists by cover, search your library, and see what follows the current song in album or playlist order. Choose AirPlay speakers, adjust EQ, rate a track, or read lyrics saved with it. |
| Spotify | Browse playlists and recent plays, search for songs, add to the queue, switch playback devices, and watch a live audio spectrum. |
| Slack Workspace | Read mentions, direct messages, favorite channels, and thread replies in one full-screen view. Ten individual Slack widgets are also available for split layouts. |
| Mail & Calendar | Read recent Apple Mail or Spark Desktop inbox headers alongside your upcoming Mac calendar events. Filter individual calendars, swap the panes, and tap a meeting link to join. |
| Mac Shortcuts | Pin shortcuts from your Mac, choose each button’s color and icon, and arrange them in a different order on each page. Tap to run a shortcut and see when it finishes. |
| Apple Photos | Show your library, selected albums, or your iCloud Shared Photo Library on supported Macs. Choose Editorial montage, Instant prints, Filmstrip, Panorama gallery, or Daydream, where several photos drift and zoom across the screen. Set the speed and direction or tap to pause. |
| Reminders | See open Apple Reminders across your lists, by list or by due date, with overdue ones in red. Tap a ring to check one off and **+** to add one with the touch keyboard. Choose which lists each placement shows in **Pages & layouts**; with one list chosen, new reminders go straight to it. macOS asks once for Reminders access. |
| Mac instruments | Track CPU, GPU, memory, disk space, network throughput, power and thermals. Inspect individual network interfaces, mounted volumes, and Mac hardware details. Available counters depend on the Mac. |
| Emby | See active streams, artwork, and bitrates, and control playback. |
| Unraid | Check array health, storage activity, and containers. |
| Proxmox | Monitor cluster nodes, virtual machines, and guest GPU telemetry. |
| ComfyUI | Follow render queues and worker activity, and preview generated images. GPU load comes from the Crystools node, this Mac, SSH to the ComfyUI host (NVIDIA, AMD, Intel, Apple or Windows counters), or a Proxmox guest, whichever answers first. |
| oMLX | Watch live decode speed with request markers, memory split by loaded model, cache hits, and a week of usage. Load, unload and compare models by how they fit in memory. |
| Ember | View local workspaces, chats, plans, and usage. |
| Run-DMD | Turn the screen into a pinball dot-matrix clock with selectable animation groups and clips. |
| Weather | See the temperature and conditions over a live sky (rain, snow, stars or lightning to match), today’s range, a 24-hour temperature curve with the chance of rain, a 7-day forecast, and sunrise, wind, humidity and UV, from Open-Meteo (no account or key). The full Edge shows it all; smaller placements choose what fits, or what you pick under **Show**. Type each placement’s city in its settings, such as Chicago or Paris, France, and choose °F or °C. |
| Everyday tools | Add local and world clocks, a focus timer, a scratchpad, or a widget backed by your own JSON endpoint. |

### Connect a service

**Settings → Widgets** and the layout picker group widgets by purpose. Widgets opens with the first available category expanded. Select a category heading to switch sections.

In **Widgets**, open the widget’s page, choose **Add connection**, enter the server details, and select **Test**. Pick that connection in the layout inspector. Saved credentials are protected by the macOS Keychain. Existing installations retain their layouts and the Keychain item named **Edge Workbench Connections**.

The connection name is optional. Left blank, widgets show the name the server reports, such as Emby’s server name, Unraid’s host name or the Proxmox cluster, and otherwise the address’s host. Type a name to rename it everywhere that connection appears.

For Spotify playlists, search, and queue access, register `http://127.0.0.1:4848/callback` in your Spotify developer app. Select **Playlists → Connect Spotify** and enter the app’s Client ID. Allow system audio recording if you enable the spectrum analyzer. The Apple Music widget uses the Music app on this Mac. Allow macOS Automation access when prompted.

### Choose your Slack view

In **Settings → Connections**, under the Slack workspace, choose **Create workspace app**. Install the preconfigured Slack app in your workspace, copy its **User OAuth Token** from **OAuth & Permissions**, and paste it into **Connect workspace**. All eleven Slack widgets share that connection.

Use **Slack Workspace** for the full reader. For a split page, choose the widget that matches what you want to follow or control.

| To… | Add |
| --- | --- |
| Catch up on conversations addressed to you | Mentions or Direct Messages |
| Follow a channel, saved search, or single thread | Channel Watch, Keyword Watch, or Thread Monitor |
| Open a channel’s pinned items or saved links | Channel Pins or Channel Bookmarks |
| Find a coworker, set a timed status, or pause notifications | People Directory, My Status, or Quiet Hours |

### Set up Mail & Calendar

Add **Mail & Calendar** in Pages & layouts. Tap **Allow calendar access** on the widget. The agenda shows the next seven days from macOS EventKit. For calendars used in Spark, enable the same account under **System Settings → Internet Accounts → Calendars**. You can leave the Mail switch off.

Use the swap button beside **Calendar** to choose which pane comes first. Each placement remembers its own order. On narrow tiles the panes stack. Tap **Calendars** to show or hide individual calendars grouped by account. Each widget placement remembers its selection. Tap a date to filter the agenda.

In the **Inbox** pane, choose **Use Apple Mail** for the unified inbox, unread count, recent messages and compose. Approve the macOS Automation prompt to read inbox headers. Choose **Use Spark** to see the latest eight cached inbox messages and unread total across Spark accounts. Dashledge reads local message headers in read-only mode every 20 seconds while the mail view is visible. Tap a recent message to expand its header. Use pinned deep links to open specific conversations in Spark, or save recipients for one-tap compose. On the widget’s page in **Widgets** you can switch clients or pin messages using Spark’s **Copy Deep Link** command.

### Load a Run-DMD card

Add **Run-DMD** to a page and tap the dot matrix to open its menu. Under **Animations**, load your own HDD Raw Copy Tool image (`.imgc`) or raw disk image (`.img`). Choose which groups can play, preview individual clips, or adjust the clock face, brightness, and playback interval. The original B134 animation artwork comes from the card you supply. The clock faces and panel effects are software recreations. Animation timing draws on [RunDMD-Utils](https://github.com/Pwedge/RunDMD-Utils).

### Add your own widget

Widgets are plugins: a folder with a manifest, an HTML view and, if needed, a small JavaScript connector. You give a plugin a server’s address and its API key or sign-in. **[Build widgets for Dashledge](widgets/README.md)** walks through writing, testing and sharing one, and [`widgets/example/`](widgets/example/README.md) holds the full reference. **Settings → Studio → Download example** gives you the same working package as a ZIP. Edit it and use **Install package…** to add it. Keep its package ID to update an existing widget; its placements stay.

Every widget view runs in a sandbox. It can’t reach the network, your files, your credentials or other widgets. A package gets its data in one of two ways, and the install sheet says which before you confirm:

- **Declarative.** The manifest lists routes for Dashledge to poll on the connection you choose, and actions it may send when you tap. No package code runs outside the view.
- **Connector.** Package JavaScript runs in its own sandboxed context. It can reach only the connection’s address and the hosts the manifest names. Dashledge adds the saved credential itself.

Dashledge keeps the credential in the Keychain and sends it the way the server expects:
- a bearer token, a custom header such as `X-Api-Key`, or a key in the URL;
- Basic auth with a username;
- a sign-in form whose cookie or token session it keeps.

The plugin’s code never sees it. One plugin can serve several products, such as SABnzbd, NZBGet and qBittorrent: the connection form asks which one you have. A placement can also hold several connections.

Packages can also ask for Dashledge capabilities, listed at install:
- **settings** for each placement, edited in Pages & layouts or from the widget’s own gear, with choices the widget can discover (**settings.choices**);
- the shared on-screen **keyboard**;
- Dashledge’s **UI** styles;
- **images** such as posters and camera snapshots from the connection;
- **stream**: live WebSocket data such as camera video;
- this Mac’s CPU, GPU, memory and network readings (**mac.metrics**).

**Settings → Marketplace** lists plugins that passed the registry's checks and a maintainer's review. Updates that ask for nothing new install on their own; the rest wait for your approval. Packages installed from a file show as Unverified. To publish your own, see [Publish to the Marketplace](widgets/README.md#publish-to-the-marketplace).

For widget authors, **Settings → Studio** has the example package, **Load unpacked package**, which runs a package straight from its folder and reloads it when files change, and **Install package…** for a ZIP. A connector widget’s page in **Widgets** shows its recent console output. `dashledge.d.ts` in the example declares the view and connector APIs for TypeScript.

## Development

Dashledge uses Rust, Tauri, and system WebKit. The Mac app bundles Node for its collectors. For local development, install Rust, Xcode Command Line Tools, and an official standalone Node 24+ distribution, then run:

```sh
npm ci
npm run dev
```

Develop each widget in its own Git worktree and branch from the latest `origin/main`. Test it there and open one pull request per widget targeting `main`. Once all widget PRs for the release have merged, sync a clean `main` checkout and run the following commands. You can run the signing step in a separate Mac Terminal session.

```sh
npm test
./scripts/package-mac.sh --prepare-only
./scripts/sign-mac.sh "$PWD/dist/Dashledge.app"
```

The signing script signs the app and its bundled runtime, verifies them, creates the release ZIP, and installs and opens the app. If you built in a custom output directory, pass the path to that directory’s app. For a personal build with a bundled Run-DMD card, set `RUNDMD_IMAGE` to your card image when preparing the bundle.

### Publish a macOS release

Run `node scripts/release-version.mjs 0.6.0` with the intended version, then merge the version changes and release content into main. From Mac Terminal run `./scripts/release-mac.sh`. The command checks out main, runs the JavaScript and Rust tests on the same Apple Silicon Mac that builds the app, signs with the HORIZN INC Developer ID, and notarizes using the `ember-notary` Keychain profile. It publishes the Apple Silicon ZIP and SHA-256 checksum under the matching version tag and verifies GitHub marks it Latest.

The authenticated GitHub CLI account needs permission to publish releases. Set `DASHLEDGE_NOTARY_PROFILE` to use a different notary profile. Public builds omit personal Run-DMD artwork.

**Updates & about → Install Dashledge updates automatically** checks GitHub at launch and every 24 hours while Dashledge is running. A newer release downloads, verifies its checksum and HORIZN INC signature, replaces the app, and reopens it. Use **Check and install update** to run the same process manually. Install version 0.6.1 once to receive future updates this way.

## Upstream credit

Dashledge began as a fork of **Josh Sorenson’s Edge Starter**. Its macOS HID touch handling and mapping of touch coordinates to the XENEON EDGE display form the basis of Dashledge’s touchscreen controls. The upstream MIT copyright and license are retained. You can also find the project links in **Settings → About**.

[Dashledge on GitHub](https://github.com/dgruhin-hrizn/dashledge) · [Edge Starter on GitHub](https://github.com/joshsorenson/edge-starter) · [MIT license](LICENSE)
