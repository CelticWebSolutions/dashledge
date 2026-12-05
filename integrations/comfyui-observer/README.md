# Dashledge observer for ComfyUI

ComfyUI sends a job's live previews and progress only to the client that queued it. A job you queue from ComfyUI's web page therefore reaches that browser tab alone, and Dashledge's ComfyUI widget sees only that the queue is busy.

This small custom node shares each job's progress and live previews with any client that asks to observe, such as Dashledge. On a Mac it also tells Dashledge which Apple silicon chip ComfyUI runs on, which ComfyUI itself reports only as `mps`. The browser that queued the job still gets everything as before. The node adds no nodes to your graph, needs nothing but ComfyUI itself, and works alongside whatever other custom nodes you have installed.

## Install

**[Download the Dashledge observer](https://github.com/dgruhin-hrizn/dashledge/releases/latest/download/dashledge-comfyui-observer.zip)** (`dashledge-comfyui-observer.zip`). Every Dashledge release attaches the latest observer, and this link always serves it. The ZIP holds one folder, `dashledge_observer`. You don't need git, ComfyUI Manager or a `pip install`.

1. Unzip it into ComfyUI's `custom_nodes` folder, so you have `custom_nodes/dashledge_observer/__init__.py`. [Where's `custom_nodes`?](#where-custom_nodes-is)
2. Restart ComfyUI.
3. Check that its log shows `[dashledge_observer] job progress and previews are shared with observing clients`. See [Check that it works](#check-that-it-works).

For live previews, start ComfyUI with `--preview-method auto`, or `taesd` for sharper previews if you have the TAESD decoders in `models/vae_approx`. If you start ComfyUI with `--disable-all-custom-nodes`, add `dashledge_observer` to the names after `--whitelist-custom-nodes`.

To turn the node off without removing it, set `DASHLEDGE_OBSERVER=0` in ComfyUI's environment.

### Where `custom_nodes` is

| How you run ComfyUI | Its `custom_nodes` folder |
|---|---|
| From a git clone, in a venv or conda | `custom_nodes` in the folder you cloned, beside `main.py` |
| ComfyUI Desktop on macOS | `~/ComfyUI-Installs/<install>/ComfyUI/custom_nodes`, where the first install is usually called `ComfyUI` |
| ComfyUI Desktop on Windows | `%LOCALAPPDATA%\Comfy-Desktop\ComfyUI-Installs\<install>\ComfyUI\custom_nodes`. Older versions use `%USERPROFILE%\ComfyUI-Installs` instead. |
| The Windows portable build | `ComfyUI_windows_portable\ComfyUI\custom_nodes` |

If ComfyUI Desktop kept its files somewhere you chose at setup, or you aren't sure, look in ComfyUI's startup log. Under `Import times for custom nodes:` it lists each custom node it loaded with its full path, and they all sit in `custom_nodes`.

### From a terminal

On macOS or Linux, this line installs or updates the observer. Replace the path with your `custom_nodes` folder:

```bash
cd ~/ComfyUI/custom_nodes && curl -fL -o dashledge-observer.zip https://github.com/dgruhin-hrizn/dashledge/releases/latest/download/dashledge-comfyui-observer.zip && rm -rf dashledge_observer && unzip -q dashledge-observer.zip && rm dashledge-observer.zip
```

In Windows PowerShell:

```powershell
cd C:\path\to\ComfyUI\custom_nodes; Invoke-WebRequest https://github.com/dgruhin-hrizn/dashledge/releases/latest/download/dashledge-comfyui-observer.zip -OutFile dashledge-observer.zip; Remove-Item dashledge_observer -Recurse -Force -ErrorAction SilentlyContinue; Expand-Archive dashledge-observer.zip -DestinationPath .; Remove-Item dashledge-observer.zip
```

Then restart ComfyUI.

### With git

The observer lives in Dashledge's repository, so cloning that repository into `custom_nodes` doesn't work. To update with `git pull` instead, check out only the observer somewhere else and link its folder into `custom_nodes`:

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/dgruhin-hrizn/dashledge.git ~/dashledge-observer
git -C ~/dashledge-observer sparse-checkout set integrations/comfyui-observer
ln -s ~/dashledge-observer/integrations/comfyui-observer/dashledge_observer ~/ComfyUI/custom_nodes/dashledge_observer
```

Update with `git -C ~/dashledge-observer pull`, then restart ComfyUI. This follows `main`, which can be ahead of the latest release.

### Update

Delete the `dashledge_observer` folder from `custom_nodes`, unzip the new download in its place, and restart ComfyUI. The terminal lines above do the same. Unzipping over the old folder can leave files behind that the new version no longer has.

### Check that it works

- **The log.** When ComfyUI starts, it shows `[dashledge_observer] job progress and previews are shared with observing clients`. If it shows `[dashledge_observer] this ComfyUI has no send_json/send_bytes; not installed`, this version of ComfyUI isn't supported yet.
- **On a Mac,** open `http://localhost:8188/dashledge/device`, or run `curl http://localhost:8188/dashledge/device` (use your ComfyUI's address and port). It answers with the chip, such as `"chip": "Apple M5 Ultra"`, its GPU cores and memory. On Linux and Windows it answers only `{"platform": …}`. A `404` means ComfyUI hasn't loaded the node.
- **In Dashledge,** queue a job from ComfyUI's web page. The ComfyUI widget shows its progress and previews, and on a Mac it names the chip instead of `mps`.

## What it shares, and with whom

A client observes by sending `{"type": "feature_flags", "data": {"observer": true}}` as the first message on ComfyUI's `/ws` WebSocket. That client then also receives every job's:

- `execution_start`, `executing`, `progress`, `progress_state`, `execution_cached`, `executed`, `execution_success`, `execution_error` and `execution_interrupted` messages;
- binary preview frames (event 1, or event 4 with metadata).

It receives nothing else that belongs to another client. A job queued without a `client_id` already reaches everyone and isn't sent twice.

### On a Mac: `GET /dashledge/device`

ComfyUI's `system_stats` names an Apple GPU only `mps`. On macOS the node adds a read-only route that answers with:

- `chip`, `gpuCores`, `metal` ("Metal 4"), `model` (such as `Mac15,14`), `os` (the macOS version), `cpu` (each core cluster's name and count) and `memory` (total bytes);
- live readings: `gpu.load`, `gpu.renderer` and `gpu.tiler` in percent, `gpu.memory` (bytes the GPU has in use) and `memoryUsed` (bytes in use, as Activity Monitor counts them).

The node reads them with `sysctl`, `system_profiler`, `ioreg` and `vm_stat`, the way Activity Monitor does, with no `sudo`. Each command runs as an argument list, off ComfyUI's event loop and with a timeout. The fixed facts are read once. Live readings are taken at most every two seconds, however many clients ask. On Linux and Windows the route answers only `{"platform": …}`.

ComfyUI has no accounts. Anyone who can reach its port can already read every job's outputs and history, and with this node they can watch previews too. Keep ComfyUI on a network you trust, or behind a proxy that asks for a token.

## How it works

ComfyUI's `PromptServer` sends every WebSocket message through `send_json` and `send_bytes`. The node wraps both on the running server. After a message goes to its own client, the wrapper sends a copy to each socket whose feature flags include `observer: true`. It leaves the queuing client's messages alone. A failure while sending to an observer is logged at debug level and never affects the job. On a Mac it also adds the `/dashledge/device` route to the server's routes.

Tested with ComfyUI 0.45. If a future ComfyUI renames those methods, the node logs a warning and does nothing.

Run its tests with `python3 -m unittest discover -s integrations/comfyui-observer`.

## Comfy Registry

`dashledge_observer/pyproject.toml` holds the node's metadata for the [Comfy Registry](https://registry.comfy.org), which ComfyUI Manager and `comfy node install` install from. The observer isn't published there yet, so install it from the download above. Publishing needs a publisher on registry.comfy.org, its id in `PublisherId`, and a registry API key. Raise `version` with each change to the node.
