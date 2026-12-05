# Dashledge observer for ComfyUI

ComfyUI sends a job's live previews and progress only to the client that queued it. A job you queue from ComfyUI's web page therefore reaches that browser tab alone, and Dashledge's ComfyUI widget sees only that the queue is busy.

This small custom node shares each job's progress and live previews with any client that asks to observe, such as Dashledge. On a Mac it also tells Dashledge which Apple silicon chip ComfyUI runs on, which ComfyUI itself reports only as `mps`. The browser that queued the job still gets everything as before. The node adds no nodes to your graph, needs nothing but ComfyUI itself, and works alongside whatever other custom nodes you have installed.

## Install

1. Copy the `dashledge_observer` folder into `ComfyUI/custom_nodes/`, so you have `ComfyUI/custom_nodes/dashledge_observer/__init__.py`.
2. Start ComfyUI with live previews turned on: `--preview-method auto`, or `taesd` for sharper previews if you have the TAESD decoders in `models/vae_approx`.
3. If you start ComfyUI with `--disable-all-custom-nodes`, add `dashledge_observer` to the names after `--whitelist-custom-nodes`.
4. Restart ComfyUI. Its log shows `[dashledge_observer] job progress and previews are shared with observing clients`.

The ComfyUI Desktop app and portable builds take the same folder in their `custom_nodes`. You don't need ComfyUI Manager or a `pip install`.

To turn the node off without removing it, set `DASHLEDGE_OBSERVER=0` in ComfyUI's environment.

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
