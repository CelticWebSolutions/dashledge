<h1 align="center">
  <img src="docs/brand/dashledge-icon.svg" width="58" align="middle" alt=""> &nbsp;<img src="docs/brand/dashledge-wordmark.svg" width="260" align="middle" alt="Dashledge">
</h1>

<p align="center"><strong>Put it on the ledge.</strong><br>A touch dashboard for the CORSAIR XENEON EDGE on your Mac. Free and open source.</p>

<p align="center">
  <a href="https://github.com/dgruhin-hrizn/dashledge/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/dgruhin-hrizn/dashledge?label=download&color=f08a4b"></a>
  <img alt="macOS on Apple silicon" src="https://img.shields.io/badge/macOS-Apple%20silicon-111">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/dgruhin-hrizn/dashledge?color=444"></a>
  <a href="https://dashledge.com"><img alt="dashledge.com" src="https://img.shields.io/badge/web-dashledge.com-444"></a>
</p>

<p align="center">
  <a href="https://github.com/dgruhin-hrizn/dashledge/releases/latest"><strong>Download for Mac</strong></a> ·
  <a href="https://dashledge.com">Try the live demo</a> ·
  <a href="https://dashledge.com/marketplace">Marketplace</a> ·
  <a href="https://dashledge.com/xeneon-edge-mac">XENEON EDGE on Mac setup guide</a> ·
  <a href="widgets/README.md">Build a widget</a>
</p>

<p align="center"><img src="docs/screenshots/hero.jpg" width="100%" alt="Dashledge pages for weather, Mac instruments and Mail & Calendar on a XENEON EDGE"></p>

Dashledge turns the 14.5″, 2560 × 720 CORSAIR XENEON EDGE touchscreen into a dashboard for your Mac. Give Apple Music the whole display, keep a Slack thread beside your calendar, or swipe to a page of live Mac and server metrics. Every tap lands where your finger is: Dashledge reads the EDGE’s touch panel itself, which macOS doesn’t do on its own.

- **Pages you design.** Give one widget the whole panel, or split a page into up to six sections. Swipe between pages from the bezel.
- **Widgets for your desk, your Mac and your servers.** Music, Mail & Calendar, Reminders, Shortcuts, Photos, weather, stocks, CPU and GPU, AI plan limits, Unraid, Proxmox, Emby, ComfyUI and more.
- **Plugins anyone can build.** Every widget view runs sandboxed. Credentials stay in the macOS Keychain and never reach plugin code. Reviewed plugins install from the built-in Marketplace.
- **Native and light.** Rust, Tauri and the system WebKit. Signed, notarized, and it updates itself.

<sub>Screenshots come from the <a href="https://dashledge.com">dashledge.com</a> demo, which runs the real app with made-up data. The people, servers and numbers are fictional.</sub>

## Contents

- [See it on the ledge](#see-it-on-the-ledge)
- [Requirements](#requirements)
- [Get started](#get-started)
- [What goes on the ledge?](#what-goes-on-the-ledge)
- [Connect a service](#connect-a-service)
- [macOS permissions](#macos-permissions)
- [Settings at a glance](#settings-at-a-glance)
- [Add your own widget](#add-your-own-widget)
- [Updates](#updates)
- [FAQ](#faq)
- [Development](#development)
- [Contributing](#contributing)
- [Upstream credit](#upstream-credit)

## See it on the ledge

Each screenshot is one page at the EDGE’s native 2560 × 720. Open [dashledge.com](https://dashledge.com) to tap through the same pages in your browser.

**Mac instruments.** CPU, GPU, memory, disk and network, live from this Mac.

<img src="docs/screenshots/system.jpg" width="100%" alt="Five Mac instrument tiles: CPU load, GPU utilization gauge, memory, disk space and network throughput">

**Mail & Calendar.** Your next meetings with a one-tap Join, beside your Apple Mail or Spark inbox.

<img src="docs/screenshots/desk.jpg" width="100%" alt="A week calendar with the next meeting and a Join meeting button, beside an inbox of recent messages">

**Weather.** Conditions over a live sky, a 24-hour curve with the chance of rain, and a 7-day forecast.

<img src="docs/screenshots/weather.jpg" width="100%" alt="Weather page with current temperature, a 24-hour temperature curve and a 7-day forecast">

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/today.jpg" alt="Reminders lists beside Mac Shortcuts buttons and a clock"><br><b>Today.</b> Reminders by list, pinned Shortcuts and a clock.</td>
    <td width="50%"><img src="docs/screenshots/markets.jpg" alt="Market Watch with an NVDA intraday chart and a watchlist"><br><b>Market Watch.</b> Real-time IEX trades and your watchlist.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/plans.jpg" alt="AI Plan Monitor dials for a Claude and a Codex account"><br><b>AI Plan Monitor.</b> Claude and Codex allowances, resets and pace.</td>
    <td><img src="docs/screenshots/omlx.jpg" alt="oMLX live decode speed, unified memory split and resident models"><br><b>oMLX.</b> Decode speed, memory by model and cache hits.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/proxmox.jpg" alt="Proxmox cluster with running VMs, cluster load and node utilization"><br><b>Proxmox.</b> Nodes, VMs and guest GPU telemetry.</td>
    <td><img src="docs/screenshots/unraid.jpg" alt="Unraid array, performance graphs, disk health and Docker containers"><br><b>Unraid.</b> Array health, I/O and containers.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/comfy.jpg" alt="ComfyUI render monitor with two workers rendering"><br><b>ComfyUI.</b> Render queues and GPU load per worker.</td>
    <td align="center"><a href="https://dashledge.com"><b>Tap through the live demo →</b></a><br><sub>Spotify, Emby and more are on the site.</sub></td>
  </tr>
</table>

## Requirements

| | |
| --- | --- |
| **Mac** | Apple silicon (M1 or later): MacBook Air and Pro, Mac mini, Mac Studio, iMac, Mac Pro. The release is an Apple silicon build. |
| **Display** | CORSAIR XENEON EDGE, 14.5″, 2560 × 720 at 60 Hz, in landscape. Portrait runs, but widgets are designed for the wide panel. |
| **Connection** | One USB-C cable with DisplayPort Alt Mode for picture and touch, or HDMI for picture plus USB-C for touch. |
| **No EDGE?** | **Show Window Preview** runs the same dashboard in a resizable window on any screen. |

## Get started

### 1. Connect the EDGE

1. **Picture.** Use a USB-C cable to a Thunderbolt or USB-C port on your Mac that carries video (DisplayPort Alt Mode), or use HDMI. macOS shows the EDGE as an extra display.
2. **Touch.** The touch panel talks to your Mac over USB. A single USB-C connection carries it with the picture. With HDMI, connect the USB-C cable too.
3. **Arrange it.** In **System Settings → Displays**, choose the EDGE, keep it as an extended display at 2560 × 720, then choose **Arrange** and drag it under your main display, where it sits on your desk.

The [XENEON EDGE on Mac guide](https://dashledge.com/xeneon-edge-mac) walks through the same steps with pictures.

### 2. Install Dashledge

Open the [latest release](https://github.com/dgruhin-hrizn/dashledge/releases/latest) and download `Dashledge-v<version>-macOS-arm64.zip`. Expand it and move **Dashledge.app** to **Applications**. It’s signed with a Developer ID and notarized by Apple, and it lives in the menu bar. Quit an existing copy of Dashledge, or of its predecessor Edge Workbench, before you open the new version.

To check the download, keep the `.sha256` file published beside it in the same folder and run:

```sh
shasum -a 256 -c Dashledge-v<version>-macOS-arm64.zip.sha256
```

### 3. Put it on the EDGE

In **Settings → Display & touch**, turn **Show on the Edge** on. If Dashledge picks another screen, choose the EDGE under **Display**. Turn on direct touch and grant **Input Monitoring** when macOS asks: that’s how Dashledge hears the touch panel. **Test touch** shows a circle on the EDGE and reports where your tap landed. Turn **Show on the Edge** off to release the panel. The window preview keeps working either way.

If the macOS Dock keeps jumping onto the EDGE, turn on **Keep the Dock off the Edge** in the **Dock** panel of the same tab. It holds the pointer a few points short of the EDGE’s Dock-side edge, so the Dock stays on your main display. It needs Accessibility (Device Control and Data Access on macOS 27), and it only works when part of your main display’s Dock-side edge has no display beyond it. The panel explains your arrangement and how to fix it.

### 4. Build a page

Open **Settings → Pages & layouts**, add a page, and choose **Add widget**. Give one widget the whole screen or split the page into sections. The page updates live as you edit it, and **Show Window Preview** opens it in a floating window.

### 5. Get around

| To… | Do this |
| --- | --- |
| Change pages | Swipe left or right. Over a carousel, start at either bezel. |
| Open the page selector | Swipe up from the bottom middle, tap the middle of the left edge, or press **Option-P**. |
| Edit the current page | Open the page selector and choose **Edit on Mac**. It opens that page in Settings. |
| Change one placement | Tap the widget’s gear. It edits the same placement as Pages & layouts. |
| Reopen Settings | Click the Dashledge icon in the menu bar. |

The page selector marks pages with tiles that need a fix. Settings opens on **Overview**, which lists anything that needs you, such as a widget without a connection, a permission that’s off in macOS or an update waiting for approval. Each item has the button that fixes it.

## What goes on the ledge?

**Settings → Widgets** and the layout picker group widgets by purpose. Widgets opens with the first available category expanded. Select a category heading to switch sections. More widgets install from the [Marketplace](https://dashledge.com/marketplace).

### Music & media

| Widget | What you can see or do |
| --- | --- |
| Apple Music | Browse playlists by cover, search your library, and see what follows the current song in album or playlist order. Choose AirPlay speakers, adjust EQ, rate a track, or read lyrics saved with it. |
| Spotify | Browse playlists and recent plays, search for songs, add to the queue, switch playback devices, and watch a live audio spectrum. |
| Apple Photos | Show your library, selected albums, or your iCloud Shared Photo Library on supported Macs. Choose Editorial montage, Instant prints, Filmstrip, Panorama gallery, or Daydream, where several photos drift and zoom across the screen. Set the speed and direction or tap to pause. |
| Emby | See active streams, artwork, and bitrates, and control playback. |
| Run-DMD | Turn the screen into a pinball dot-matrix clock with selectable animation groups and clips. |

### Desk & productivity

| Widget | What you can see or do |
| --- | --- |
| Mail & Calendar | Read recent Apple Mail or Spark Desktop inbox headers alongside your upcoming Mac calendar events. Filter individual calendars, swap the panes, and tap a meeting link to join. |
| Slack Workspace | Read mentions, direct messages, favorite channels, and thread replies in one full-screen view. Ten individual Slack widgets are also available for split layouts. |
| Reminders | See open Apple Reminders across your lists, by list or by due date, with overdue ones in red. Tap a ring to check one off and **+** to add one with the touch keyboard. Choose which lists each placement shows in **Pages & layouts**; with one list chosen, new reminders go straight to it. macOS asks once for Reminders access. Dashledge can also say reminders out loud when they’re due (see [Settings at a glance](#settings-at-a-glance) → Voice). |
| Mac Shortcuts | Pin shortcuts from your Mac, choose each button’s color and icon, and arrange them in a different order on each page. Tap to run a shortcut and see when it finishes. |
| Weather | See the temperature and conditions over a live sky (rain, snow, stars or lightning to match), today’s range, a 24-hour temperature curve with the chance of rain, a 7-day forecast, and sunrise, wind, humidity and UV, from Open-Meteo (no account or key). The full Edge shows it all; smaller placements choose what fits, or what you pick under **Show**. Type each placement’s city in its settings, such as Chicago or Paris, France, and choose °F or °C. |
| Market Watch | Follow real-time IEX trades for US stocks and ETFs. Use **Edit list** to add or remove US tickers per placement. Stock and ETF logos load automatically from LogoAPI.sh, with ticker initials for missing artwork. Pre-market and after-hours trades carry a session label, and after-hours movement is measured from the last observed regular-session IEX price. Connect an Alpaca paper or live account in **Settings → Connections** using its API key ID and secret. |
| Everyday tools | Add local and world clocks, a focus timer, a scratchpad, or a widget backed by your own JSON endpoint. |

### Your Mac

| Widget | What you can see or do |
| --- | --- |
| Mac instruments | Track CPU, GPU, memory, disk space, network throughput, power and thermals. Inspect individual network interfaces, mounted volumes, and Mac hardware details. Available counters depend on the Mac. |

### AI & development

| Widget | What you can see or do |
| --- | --- |
| AI Plan Monitor | See the tightest Claude or Codex allowance on a dial, when it resets, and whether your current pace runs it out before then. Each account shows its plan (Max, Pro, Plus…), its other windows, a reached limit and any banked Codex resets. An account without a reading says why, such as which profile to sign in to, and a reading that couldn’t be refreshed shows its age. The Edge shows readings only. Choose the accounts each placement shows, and name them, in **Pages & layouts**; one chosen account fills the tile. The list shows each account’s status and offers **Check now**. Sign in to Claude Code or Codex on your Mac. Dashledge bundles Anthropic’s Claude Agent and TypeScript SDKs and OpenAI’s Codex SDK to read subscription windows without sending prompts. It also discovers named profiles in `~/.claude-NAME` and `~/.codex-NAME` with their provider settings file. Provider artwork from LobeHub ships inside the app. |
| oMLX | Watch live decode speed with request markers, memory split by loaded model, cache hits, and a week of usage. Load, unload and compare models by how they fit in memory. |
| ComfyUI | Follow render queues and worker activity, and preview generated images. GPU load comes from the Crystools node, this Mac, SSH to the ComfyUI host (NVIDIA, AMD, Intel, Apple or Windows counters), or a Proxmox guest, whichever answers first. |
| Ember | View local workspaces, chats, plans, and usage. |

### Servers & storage

| Widget | What you can see or do |
| --- | --- |
| Unraid | Check array health, storage activity, and containers. |
| Proxmox | Monitor cluster nodes, virtual machines, and guest GPU telemetry. |

## Connect a service

In **Settings → Widgets**, open the widget’s page, choose **Add connection**, enter the server details, and select **Test**. Pick that connection in the layout inspector. Saved credentials are protected by the macOS Keychain. Existing installations retain their layouts and the Keychain item named **Edge Workbench Connections**.

The connection name is optional. Left blank, widgets show the name the server reports, such as Emby’s server name, Unraid’s host name or the Proxmox cluster, and otherwise the address’s host. Type a name to rename it everywhere that connection appears.

**Settings → Connections** lists everything Dashledge can reach in one place: saved connections grouped by server, shared accounts such as Slack, and macOS permissions, each with the widgets that use it.

### Spotify and Apple Music

For Spotify playlists, search, and queue access, register `http://127.0.0.1:4848/callback` in your Spotify developer app. Select **Playlists → Connect Spotify** and enter the app’s Client ID. Allow system audio recording if you enable the spectrum analyzer.

The Apple Music widget uses the Music app on this Mac. Allow macOS Automation access when prompted.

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

## macOS permissions

Dashledge asks for each permission only when a widget that needs it is in use. **Settings → Connections** shows each one’s state, the widgets that use it, and a button that opens the right pane of **System Settings → Privacy & Security**.

| Permission | Used for |
| --- | --- |
| Input Monitoring | Direct touch on the EDGE |
| Accessibility (Device Control and Data Access on macOS 27) | Keeping the Dock off the EDGE, only if you turn it on |
| Photos | Apple Photos |
| Calendars | The Mail & Calendar agenda |
| Reminders | Reminders |
| Automation · Mail | The Mail & Calendar inbox from Apple Mail |
| Automation · Music | Apple Music controls |
| Automation · Spotify | Spotify controls |
| System audio recording | Spotify’s spectrum analyzer, only if you turn it on |

## Settings at a glance

Click the menu-bar icon to open Settings.

| Section | What it’s for |
| --- | --- |
| **Your Edge** | |
| Overview | Anything that needs you, each with the button that fixes it. |
| Pages & layouts | Add, order and split pages; place widgets and edit each placement’s settings and colors. |
| Widgets | Every widget by category. A widget’s page holds its named connections and defaults. |
| Connections | Saved connections grouped by server, shared accounts such as Slack, and macOS permissions. |
| Marketplace | Reviewed plugins to install, and updates that need your approval. |
| **This Mac** | |
| Display & touch | Which screen is the EDGE, **Show on the Edge**, direct touch, **Test touch**, **Keep the Dock off the Edge** and **Show Window Preview**. |
| Appearance | Dashledge’s highlight and text colors, from swatches or your own. |
| Voice | Spoken reminders and widget speech with Kokoro, a natural voice that runs entirely on this Mac. Download the voices, pick one, set the volume and quiet hours. Nothing is spoken until you install the voices, and nothing said is sent anywhere. |
| **Dashledge** | |
| Updates & about | Automatic updates, **Check and install update**, version and project links. |
| Studio | Tools for widget authors: the example package, **Load unpacked package** and **Install package…**. |

## Add your own widget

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

### The Marketplace

**Settings → Marketplace** lists plugins that passed the registry’s checks and a maintainer’s review. Browse them on the web at [dashledge.com/marketplace](https://dashledge.com/marketplace). Updates that ask for nothing new install on their own; the rest wait for your approval. Packages installed from a file show as Unverified. To publish your own, see [Publish to the Marketplace](widgets/README.md#publish-to-the-marketplace).

| Label | Who made it |
| --- | --- |
| **Dashledge** | First-party plugins built by this project in [dashledge-official-plugins](https://github.com/dgruhin-hrizn/dashledge-official-plugins) |
| **Marketplace** | Third-party plugins reviewed into the registry, shown with the author’s GitHub login |
| **Unverified** | Installed from a file |
| **Unpacked** | Loaded from a folder in Studio while you develop it |

For widget authors, **Settings → Studio** has the example package, **Load unpacked package**, which runs a package straight from its folder and reloads it when files change, and **Install package…** for a ZIP. A connector widget’s page in **Widgets** shows its recent console output. `dashledge.d.ts` in the example declares the view and connector APIs for TypeScript. The architecture and security rules behind packages are in [`docs/widget-packages.md`](docs/widget-packages.md).

## Updates

**Updates & about → Install Dashledge updates automatically** checks GitHub at launch and every 24 hours while Dashledge is running. A newer release downloads, verifies its checksum and HORIZN INC signature, replaces the app, and reopens it. Use **Check and install update** to run the same process manually. Install version 0.6.1 once to receive future updates this way.

## FAQ

**Does the XENEON EDGE work with a Mac?**
Yes. macOS shows it as an extra display over USB-C with DisplayPort Alt Mode, or over HDMI.

**Does the touchscreen work on macOS?**
Not out of the box: macOS has no setting that ties the EDGE’s touch panel to the EDGE’s screen, so a tap can land on the wrong display. Dashledge reads the panel itself and maps every tap to the right spot.

**Which Macs does Dashledge run on?**
Macs with Apple silicon (M1 or later).

**Do I need a XENEON EDGE to try it?**
No. **Show Window Preview** runs the dashboard in a resizable window, and [dashledge.com](https://dashledge.com) runs a live demo in your browser.

**Can the EDGE stand vertically?**
Portrait runs, but widgets are designed for the wide landscape panel.

**Is Dashledge free?**
Yes. It’s open source under the [MIT license](LICENSE).

**Is Dashledge made by CORSAIR?**
No. Dashledge is an independent project, not affiliated with or endorsed by CORSAIR.

**Where are my credentials stored?**
In the macOS Keychain. Dashledge adds them to requests on the connection’s own address, so widget views and plugin code never see them.

## Development

Dashledge uses Rust, Tauri, and system WebKit. The Mac app bundles Node for its collectors. For local development, install Rust, Xcode Command Line Tools, and an official standalone Node 24+ distribution, then run:

```sh
npm ci
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the app with Tauri in development mode |
| `npm test` | Runs the JavaScript and Rust tests |
| `npm run check:rules` | Checks the lines your branch changes against the security rules in [`AGENTS.md`](AGENTS.md) |
| `npm run hooks` | Turns on the Git hooks in `.githooks/` |

### Project layout

| Path | What it is |
| --- | --- |
| `src-tauri/` | The Rust app: windows, touch, connections, the package host and the Marketplace |
| `src-tauri/package-core/` | Package rules shared with the Marketplace registry’s `dashledge-package` checker |
| `ui/` | The dashboard, Settings, and the package bridge and SDK |
| `widgets/packages/` | Bundled widget packages, each with `widget.json`, a view and a collector |
| `widgets/example/` | The downloadable example package and author reference |
| `docs/` | Architecture notes, brand assets and README screenshots |
| `scripts/` | Packaging, signing, release and rules-check scripts |
| `tests/` | JavaScript tests |

### Build and sign a personal copy

Develop each widget in its own Git worktree and branch from the latest `origin/main`. Test it there and open one pull request per widget targeting `main`. Once all widget PRs for the release have merged, sync a clean `main` checkout and run the following commands. You can run the signing step in a separate Mac Terminal session.

```sh
npm test
./scripts/package-mac.sh --prepare-only
./scripts/sign-mac.sh "$PWD/dist/Dashledge.app"
```

The signing script signs the app and its bundled runtime, verifies them, creates the release ZIP, and installs and opens the app. If you built in a custom output directory, pass the path to that directory’s app. For a personal build with a bundled Run-DMD card, set `RUNDMD_IMAGE` to your card image when preparing the bundle.

### Publish a macOS release

Run `node scripts/release-version.mjs 0.6.0` with the intended version, then merge the version changes and release content into main. From Mac Terminal run `./scripts/release-mac.sh`. The command checks out main, runs the JavaScript and Rust tests on the same Apple Silicon Mac that builds the app, signs with the HORIZN INC Developer ID, and notarizes using the `ember-notary` Keychain profile. It publishes the Apple Silicon ZIP and SHA-256 checksum under the matching version tag and verifies GitHub marks it Latest.

The authenticated GitHub CLI account needs permission to publish releases. Set `DASHLEDGE_NOTARY_PROFILE` to use a different notary profile. Public builds omit personal Run-DMD artwork. After a release, rebuild [dashledge.com](https://github.com/dgruhin-hrizn/dashledge-site) so its demo shows the new version.

### Refresh the README screenshots

The screenshots in `docs/screenshots/` come from the website’s demo. In a checkout of [dashledge-site](https://github.com/dgruhin-hrizn/dashledge-site), build it against this repository and capture each page at 2560 × 720:

```sh
node build.mjs --app ../dashledge
tools/shot.sh dist weather weather.png 14000
```

Run one capture at a time, then resize to 1600 × 450 JPEG. Leave out pages that show third-party artwork, such as album covers and posters.

## Contributing

Bug fixes, widget improvements and docs are all welcome. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) before you open a pull request: it covers the title and description format, the checks that run, and review. Building a plugin? You don’t need a pull request here. Build it in your own repository and [submit it to the Marketplace](widgets/README.md#publish-to-the-marketplace). For something bigger, open an [issue](https://github.com/dgruhin-hrizn/dashledge/issues) first.

## Upstream credit

Dashledge began as a fork of **Josh Sorenson’s Edge Starter**. Its macOS HID touch handling and mapping of touch coordinates to the XENEON EDGE display form the basis of Dashledge’s touchscreen controls. The upstream MIT copyright and license are retained. You can also find the project links in **Settings → Updates & about**.

CORSAIR and XENEON EDGE are trademarks of CORSAIR. Mac, macOS and Apple silicon are trademarks of Apple Inc. Dashledge is an independent project, not affiliated with or endorsed by CORSAIR or Apple.

[dashledge.com](https://dashledge.com) · [Dashledge on GitHub](https://github.com/dgruhin-hrizn/dashledge) · [Edge Starter on GitHub](https://github.com/joshsorenson/edge-starter) · [MIT license](LICENSE)
