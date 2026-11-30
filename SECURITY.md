# Security policy

Dashledge runs plugin code from other people, keeps your server credentials and updates itself, so security reports matter a lot to us. Thank you for looking.

## Report a vulnerability

**Please don't open a public issue, discussion or pull request for a security problem.**

Report it privately on GitHub: open the repository's [**Security** tab](https://github.com/dgruhin-hrizn/dashledge/security) and choose **Report a vulnerability**. Only the maintainer sees the report, and we can work on a fix together in a private advisory.

Include what you can of:

- what an attacker can do, and what they need first (a plugin the user installed, a server the user connected, a crafted archive)
- the steps to reproduce it, or a proof of concept, such as a small package or a recorded server reply
- the Dashledge version (**Settings → Updates & about**) and your macOS version
- any fix you'd suggest

## Supported versions

Only the [latest release](https://github.com/dgruhin-hrizn/dashledge/releases/latest) gets security fixes. Dashledge updates itself, so a fix reaches users as a new release.

## What to expect

- We aim to acknowledge a report within 7 days and to tell you whether we can reproduce it.
- We'll keep you posted while we work on the fix, and agree with you when to publish the advisory. We usually ask for up to 90 days, less once a fix has shipped.
- With your permission, we credit you in the advisory and the release notes.

Dashledge is maintained by one person, so these are goals rather than guarantees.

## Scope

We especially want reports about the protections in [`AGENTS.md`](AGENTS.md) → **Rules for widgets, plugins and the host** and [`docs/widget-packages.md`](docs/widget-packages.md):

- **Credentials:** a plugin, a view, a connector or a log getting a credential or sign-in session, including when a server echoes it back in text, binary, headers, WebSocket frames or images, or when it's sent to an origin other than the connection's own
- **The sandbox and the bridge:** a package view reaching the host, another view or the network, using a command or capability its manifest doesn't declare, or acting while it's off screen
- **Requests:** path steps or escapes in route values, image segments or stream parameters, redirects being followed, TLS checks being bypassed, or a package setting a header Rust should own
- **Packages and the Marketplace:** an archive or folder that gets past the checks in `src-tauri/package-core/` (links, names that differ only in capitals, paths outside the package), or a way around the Marketplace's review, signing or trust tiers, such as a package passing as **Dashledge** when it isn't
- **Updates and signing:** anything that gets a user to install a build that isn't ours
- **Limits:** a package or server making Dashledge use unbounded memory, sockets, queued work or time, or keeping work running after its package stops
- **Native code and collectors:** shell or AppleScript injection, or credentials reaching a collector anywhere but stdin

### Somewhere else

- **Third-party plugins** (Marketplace listings by an author's GitHub login): report the plugin's own bugs to its author. If Dashledge's sandbox, the bridge or the Marketplace review should have stopped what the plugin does, report that here.
- **First-party plugins** (`plugin.dashledge.*`, built in [dashledge-official-plugins](https://github.com/dgruhin-hrizn/dashledge-official-plugins)): report them here, the same way.
- **The dashledge.com website** and **the servers you connect to**, such as Emby, Proxmox or Unraid, are out of scope here. Report server problems to their vendors.

### Not a vulnerability

- Anything that needs someone who already controls your Mac, your user account or the Dashledge app bundle
- A widget showing data that the connected server sent, for a server you chose to connect
- A plugin loaded unpacked from a folder or installed from a file doing what its manifest declares. Dashledge marks these **Unverified** or **Unpacked**.

## Testing safely

Test against your own Mac, your own servers and packages you wrote. Don't access other people's data, don't attack the Marketplace registry or anyone else's servers, and don't publish a working exploit before the fix ships. If you act in good faith and follow this policy, we won't pursue or support legal action against you for your research.

For a place to start, AGENTS.md lists how we test a plugin change as a hostile package would: echo the credential back from the server, send `..` in a route value, post bridge messages from a hidden page in a loop, ship two files that differ only in case, and run it for a day while watching memory.
