# Parallels widget: design rules and prlctl findings

These rules apply to the Parallels widget only. Follow them when changing its view or collector.

The widget shows and controls the Parallels Desktop VMs on this Mac. It belongs to the same family as Proxmox, oMLX and Unraid (`docs/screenshots/`), so it uses their header, cards, meters and type sizes.

## What prlctl gives us

Measured on Parallels Desktop 27.1.0 (58756), macOS 27.2, with one Windows 11 VM (`.pvm`, Parallels hypervisor) and one macOS VM (`.macvm`, Apple Virtualization).

- **Path.** Run `/Applications/Parallels Desktop.app/Contents/MacOS/prlctl` directly. `/usr/local/bin/prlctl` is a symlink to `parallels_wrapper`, and a collector launched by the app may not have `/usr/local/bin` on its `PATH`. Neither file existing means Parallels Desktop is not installed. Standard edition has no `prlctl`.
- **Speed.** `list -a --json`, `list -a -f -o uuid,status,ip,ip_configured,name --json` and `list -i <uuid> --json` each take about 0.12 s, so polling every 5 s is cheap.
- **State.** `list -a --json` gives `uuid`, `name` and `status`. Add `-f -o …,ip,…` for the guest IP while the VM runs. It needs Parallels Tools and comes back as `-` otherwise.
- **Config.** `list -i <uuid> --json` gives the OS, vCPU count, memory, disks, network mode, Parallels Tools state and version, and the startup and shutdown settings. It also includes home paths, MAC addresses and other identifiers. The collector keeps only the fields the view shows.
- **Uptime** in `list -i` is the VM's lifetime running total, not the current session. For "up since", use the elapsed time of the VM's host process.
- **Power.**

  | Action | Windows `.pvm` | macOS `.macvm` |
  | --- | --- | --- |
  | `resume` | 2 s | 30 s |
  | `suspend` | 5 s | 14 s |

  Show the action as pending until `list` reports the new state, and allow at least 60 s before calling it failed.
- **Screenshots.** `capture <uuid> --file <png>` works on both VM types while they run: 0.5 s for Windows (1832 × 1251, 1.6 MB PNG) and 0.16 s for macOS (1323 × 526, letterboxed in black). `sips -s format jpeg -s formatOptions 70 -Z 640` brings a capture down to 10–50 KB in under 0.05 s. Fit screenshots with `object-fit: contain` on a black backdrop.
- **Snapshots.** `snapshot-list <uuid> -j` prints nothing, not `[]`, when a VM has no snapshots, so treat empty output as an empty list. Whether a `.macvm` can take snapshots is not yet verified: the check would have to create one, so it waits for the actions work, with the user's OK. Until then, hide snapshot controls for `.macvm` guests whenever prlctl refuses.
- **Host readings.** prlctl 27.1 has no `statistics` action, so readings come from the VM's process on the Mac:
  - **Windows / `.pvm`:** `prl_vm_app`, whose arguments carry `--uuid {<uuid>}`.
  - **macOS / `.macvm`:** the work runs in `com.apple.Virtualization.VirtualMachine` (XPC, parent PID 1). Find it by the `.macvm` path it holds open (`lsof -p <pid> -Fn`, once per new PID). `prl_macvm_app` is only the light front end.
  - **CPU:** difference cumulative CPU time (`ps -o pid,time,rss`) between samples. A one-off `%cpu` is a decaying average. Divide by the VM's vCPU count, so 316% on 4 vCPU reads as 79%.
  - **Memory:** RSS can exceed the configured memory (Windows used 10 GB with 8 GB configured, because video memory and overhead count). Label it "on this Mac" and don't draw it as a fraction of configured memory.

## Sizing

Sizes are written on the 1920 × 540 reference canvas as `calc(Npx*var(--px-scale,1))`. The Edge renders them 4/3 larger at 2560 × 720.

- **Primary reading:** the running-VM count in the hero card, at least 72 px (96 on the Edge).
- **Secondary figures** (CPU, memory, disk, ring values): 21 px or more (28 on the Edge). Large stat values are about 46 px.
- **Labels, legends, axis ticks and captions:** 16 px minimum (21 on the Edge). Use the UI font for prose and monospace only for status chips, the clock and axis ticks.
- **VM names** may shorten with "…". Numbers and units never truncate.
- **Hit areas** stay at least 44 × 44 on the Edge. Buttons are 52 px pills on the reference canvas.

## Look

- **Header:** the Parallels logo mark, two upright parallel bars in Parallels red `#E2463C` with no tile (as Proxmox shows its X), a bold "Parallels" wordmark, a hairline divider, then "This Mac · Desktop 27.1" or a running count. `● Live` and the clock sit on the right in monospace.
- **Surfaces:** page `#151716`, cards `#202321`, hairlines `#404340`, radius 12 px, bold 20 px card titles.
- **Hero:** a cream card (`#eee9dd`, text `#222622`) holding "Running VMs", the count, and "of N VMs · M suspended", as in Proxmox.
- **Meters:** segmented bars, with CPU `#ff8048`, memory `#9ad9de` and disk `#b4df92`. Rings are SVG circles with `stroke-dasharray`, not conic gradients.
- **Load chart:** CPU and memory lines over 10 minutes, dashed grid, monospace ticks (`−10 min`, `−5 min`, `Now`). No gradients on or behind it.
- **Status chips:** dot and word in monospace: `● Running` green `#9bd9b1`, `● Suspended` amber `#ebad74`, `● Stopped` grey `#8d918c`. A pending action reads `Suspending…`.
- **Controls:**
  - The primary action is a filled cream pill (Start, Resume or Suspend). Secondary actions are outlined pills or 52 px square icon pills with an `aria-label`.
  - Choosing a VM uses an oMLX-style segmented tab control.
  - Destructive actions open an inline confirmation in the card, never a sheet: go back to a snapshot, delete a snapshot, force stop. The confirmation offers "Snapshot first" where snapshots work.

- **Catalog icon** (`view/icon.svg`): the same two red bars on a white rounded tile. The Parallels Desktop app icon (the laptop with red stripes) is Parallels' artwork: don't copy it into the package.

## Layouts

| Placement (reference px) | Content |
| --- | --- |
| Full page, 1920 × 540 | Header; hero, load chart and rings for the focused VM; VM cards with meters; the focused VM's screenshot and actions on the right |
| Featured, 1280 × 540 | Header with VM tabs; large screenshot; name, big CPU and memory readings, actions, snapshot and Tools line |
| Half, 960 × 540 | Two VM cards, each with a screenshot, meters and a primary pill |
| Column, 640 × 540 | Hero count with a small load chart; one row per VM with meters and the primary pill |
| Narrow, 384 × 540 | Hero count; VM rows with a round primary button |
| Six cell, 640 × 270, and vertical row, 540 × 384 | VM rows only: name, chip, inline meters, primary pill |

A narrower placement drops the chart, then the screenshots, then the rings, before it shrinks any reading. With more VMs than fit, rows scroll and keep their selection across refreshes.

## Checks

Check a change at 2560 × 720 (native) and in each placement above. Try a long VM name, a VM with no Parallels Tools (no IP), Parallels quit mid-session, and a live refresh while a VM suspends.
