"""Dashledge observer: lets a watcher such as the Dashledge ComfyUI widget see every job's progress
and live previews, whoever queued it.

ComfyUI sends a job's previews, `progress`, `progress_state` and `executing` only to the WebSocket
client that queued it (its `client_id`), so a job queued from the web page reaches that page alone.
This node copies those messages to every socket that asked to observe, by sending
`{"type": "feature_flags", "data": {"observer": true}}` as its first message. The queuing client
still gets its own copy; nothing changes for it or for any other client.

It adds no node types, needs nothing beyond ComfyUI itself, and loads alongside any other custom
nodes. Drop the `dashledge_observer` folder into `ComfyUI/custom_nodes/` and restart ComfyUI. If
ComfyUI runs with `--disable-all-custom-nodes`, add `dashledge_observer` to
`--whitelist-custom-nodes`. Set `DASHLEDGE_OBSERVER=0` in ComfyUI's environment to turn it off.
"""

import logging
import os

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

FLAG = "observer"
# Execution messages a job sends to its own client. `status` and `feature_flags` are per socket.
JSON_EVENTS = frozenset({
    "execution_start", "execution_cached", "executing", "progress", "progress_state",
    "executed", "execution_success", "execution_error", "execution_interrupted",
})
# protocol.BinaryEventTypes: PREVIEW_IMAGE and PREVIEW_IMAGE_WITH_METADATA, as sent on the wire.
BINARY_EVENTS = frozenset({1, 4})

log = logging.getLogger("dashledge_observer")


def observers(server, target):
    """Sockets that asked to observe, other than the message's own target."""
    metadata = getattr(server, "sockets_metadata", None) or {}
    found = []
    for sid in list(getattr(server, "sockets", {}) or {}):
        if sid == target:
            continue
        flags = (metadata.get(sid) or {}).get("feature_flags") or {}
        if isinstance(flags, dict) and flags.get(FLAG) is True:
            found.append(sid)
    return found


def install(server):
    """Wrap the server's send_json and send_bytes so targeted job messages reach observers too.
    Returns True when installed (or already installed)."""
    if getattr(server, "_dashledge_observer", False):
        return True
    send_json = getattr(server, "send_json", None)
    send_bytes = getattr(server, "send_bytes", None)
    if not callable(send_json) or not callable(send_bytes):
        log.warning("[dashledge_observer] this ComfyUI has no send_json/send_bytes; not installed")
        return False

    async def mirrored_json(event, data, sid=None):
        await send_json(event, data, sid)
        if sid is not None and event in JSON_EVENTS:
            for other in observers(server, sid):
                try:
                    await send_json(event, data, other)
                except Exception:  # An observer that went away never disturbs the job.
                    log.debug("[dashledge_observer] send to %s failed", other, exc_info=True)

    async def mirrored_bytes(event, data, sid=None):
        await send_bytes(event, data, sid)
        if sid is not None and event in BINARY_EVENTS:
            for other in observers(server, sid):
                try:
                    await send_bytes(event, data, other)
                except Exception:
                    log.debug("[dashledge_observer] send to %s failed", other, exc_info=True)

    # Instance attributes win over the class's methods, so the server's own send(), send_image()
    # and send_image_with_metadata() call these.
    server.send_json = mirrored_json
    server.send_bytes = mirrored_bytes
    server._dashledge_observer = True
    log.info("[dashledge_observer] job progress and previews are shared with observing clients")
    return True


if os.environ.get("DASHLEDGE_OBSERVER", "1") != "0":
    try:
        from server import PromptServer
        if getattr(PromptServer, "instance", None) is not None:
            install(PromptServer.instance)
    except ImportError:  # Imported outside ComfyUI, as the tests do.
        pass
