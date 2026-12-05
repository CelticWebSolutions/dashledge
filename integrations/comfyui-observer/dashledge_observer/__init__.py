"""Dashledge observer: lets a watcher such as the Dashledge ComfyUI widget see every job's progress
and live previews, whoever queued it.

ComfyUI sends a job's previews, `progress`, `progress_state` and `executing` only to the WebSocket
client that queued it (its `client_id`), so a job queued from the web page reaches that page alone.
This node copies those messages to every socket that asked to observe, by sending
`{"type": "feature_flags", "data": {"observer": true}}` as its first message. The queuing client
still gets its own copy; nothing changes for it or for any other client.

On a Mac it also answers GET /dashledge/device with the Apple silicon chip, GPU and CPU cores,
Metal version, memory in use and GPU load, so the widget can name the chip ComfyUI calls "mps".

It adds no node types, needs nothing beyond ComfyUI itself, and loads alongside any other custom
nodes. Drop the `dashledge_observer` folder into `ComfyUI/custom_nodes/` and restart ComfyUI. If
ComfyUI runs with `--disable-all-custom-nodes`, add `dashledge_observer` to
`--whitelist-custom-nodes`. Set `DASHLEDGE_OBSERVER=0` in ComfyUI's environment to turn it off.
"""

import asyncio
import json
import logging
import os
import platform
import re
import sys
import time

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


# ---- GET /dashledge/device: what a Mac's GPU is, for the widget's hardware panel ----
#
# ComfyUI's system_stats names an Apple GPU only "mps". On macOS this route adds the chip, its GPU
# and CPU cores, the Metal version, macOS, memory in use and live GPU load, read the way Activity
# Monitor reads them, without sudo. Elsewhere it answers {"platform": ...} and nothing more.
# Commands run as argument lists off the event loop, with timeouts. Fixed facts are read once;
# live readings at most every LIVE_SECONDS, shared by every caller.

LIVE_SECONDS = 2.0


def _int(value):
    try:
        return int(str(value).strip().rstrip("."))
    except (TypeError, ValueError):
        return None


def parse_ioreg(text):
    """`ioreg -r -c IOAccelerator -d 1`: the first GPU's chip, cores, load and memory in use."""
    out = {}
    chip = re.search(r'"model"\s*=\s*"([^"]{1,80})"', text)
    if chip:
        out["chip"] = chip.group(1)
    cores = re.search(r'"gpu-core-count"\s*=\s*(\d+)', text)
    if cores:
        out["gpuCores"] = int(cores.group(1))
    for key, name in (("load", "Device Utilization %"), ("renderer", "Renderer Utilization %"),
                      ("tiler", "Tiler Utilization %"), ("memory", "In use system memory")):
        found = re.search(r'"' + re.escape(name) + r'"\s*=\s*(\d+)', text)
        if found:
            value = int(found.group(1))
            if key == "memory" or 0 <= value <= 100:
                out[key] = value
    return out


def parse_sysctl(text):
    """`sysctl key …` lines ("key: value") as a dict of strings."""
    return {k.strip(): v.strip() for k, _, v in (line.partition(":") for line in text.splitlines()) if v.strip()}


def cpu_clusters(values):
    """The CPU's performance levels, fastest first: [{"name": "Performance", "cores": 24}, …]."""
    levels = []
    for i in range(min(_int(values.get("hw.nperflevels")) or 0, 3)):
        cores = _int(values.get("hw.perflevel%d.physicalcpu" % i))
        if cores:
            levels.append({"name": values.get("hw.perflevel%d.name" % i, "")[:24], "cores": cores})
    return levels


def parse_vm_stat(text):
    """Memory used as Activity Monitor counts it: app memory (anonymous less purgeable), wired, compressed."""
    page = re.search(r"page size of (\d+) bytes", text)
    pages = {k.strip().strip('"'): _int(v) for k, _, v in (line.partition(":") for line in text.splitlines()[1:])}
    need = ("Anonymous pages", "Pages purgeable", "Pages wired down", "Pages occupied by compressor")
    if not page or any(pages.get(k) is None for k in need):
        return None
    anonymous, purgeable, wired, compressed = (pages[k] for k in need)
    return (max(0, anonymous - purgeable) + wired + compressed) * int(page.group(1))


def parse_displays(text):
    """`system_profiler SPDisplaysDataType -json`: the GPU's Metal support, as "Metal 4"."""
    try:
        gpus = json.loads(text).get("SPDisplaysDataType") or []
    except (ValueError, AttributeError):
        return {}
    for gpu in gpus:
        support = str(gpu.get("spdisplays_mtlgpufamilysupport") or "")
        found = re.fullmatch(r"spdisplays_metal(\d+)", support)
        if found:
            return {"metal": "Metal " + found.group(1)}
    return {}


async def _output(*args, timeout=4.0):
    """A command's stdout, or "" if it can't start or runs too long. Never blocks the event loop."""
    try:
        proc = await asyncio.create_subprocess_exec(
            *args, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL)
    except OSError:
        return ""
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        return ""
    return out[:1 << 20].decode("utf-8", "replace")


class Device:
    """Reads and caches this Mac's GPU facts. `output`, `platform` and `clock` are injectable for tests."""

    def __init__(self, output=_output, platform=sys.platform, clock=time.monotonic):
        self.output, self.platform, self.clock = output, platform, clock
        self.fixed = None
        self.fixed_at = 0.0
        self.live = {}
        self.live_at = None
        self.lock = None

    async def read_fixed(self):
        # sysctl prints the keys it knows even when another (perflevel2) is missing.
        sysctl = parse_sysctl(await self.output(
            "/usr/sbin/sysctl", "hw.model", "hw.memsize", "hw.nperflevels",
            "hw.perflevel0.name", "hw.perflevel0.physicalcpu", "hw.perflevel1.name",
            "hw.perflevel1.physicalcpu", "hw.perflevel2.name", "hw.perflevel2.physicalcpu"))
        fixed = {"platform": "macOS"}
        release = platform.mac_ver()[0]
        if release:
            fixed["os"] = release
        if re.fullmatch(r"[A-Za-z]+\d+,\d+", sysctl.get("hw.model", "")):
            fixed["model"] = sysctl["hw.model"]
        if _int(sysctl.get("hw.memsize")):
            fixed["memory"] = _int(sysctl["hw.memsize"])
        cpu = cpu_clusters(sysctl)
        if cpu:
            fixed["cpu"] = cpu
        fixed.update(parse_displays(await self.output(
            "/usr/sbin/system_profiler", "SPDisplaysDataType", "-json", timeout=15.0)))
        return fixed

    async def read_live(self):
        gpu = parse_ioreg(await self.output("/usr/sbin/ioreg", "-r", "-c", "IOAccelerator", "-d", "1"))
        live = {k: gpu[k] for k in ("chip", "gpuCores") if k in gpu}
        reading = {k: gpu[k] for k in ("load", "renderer", "tiler", "memory") if k in gpu}
        if reading:
            live["gpu"] = reading
        used = parse_vm_stat(await self.output("/usr/bin/vm_stat"))
        if used is not None:
            live["memoryUsed"] = used
        return live

    async def report(self):
        if self.platform != "darwin":
            return {"platform": self.platform}
        self.lock = self.lock or asyncio.Lock()
        async with self.lock:
            now = self.clock()
            # Fixed facts once; a read without the Metal line is tried again after a minute.
            if self.fixed is None or ("metal" not in self.fixed and now - self.fixed_at > 60):
                self.fixed, self.fixed_at = await self.read_fixed(), now
            if self.live_at is None or now - self.live_at >= LIVE_SECONDS:
                self.live, self.live_at = await self.read_live(), now
            return {**self.fixed, **self.live, "at": int(time.time() * 1000)}


def add_route(server, device=None):
    """Serve GET /dashledge/device on the running server. Returns True when it is there."""
    routes = getattr(server, "routes", None)
    if routes is None:
        return False
    if getattr(server, "_dashledge_device", False):
        return True
    from aiohttp import web
    device = device or Device()

    async def handler(request):
        try:
            report = await device.report()
        except Exception:  # A failed read never disturbs ComfyUI.
            log.debug("[dashledge_observer] device report failed", exc_info=True)
            return web.json_response({"platform": sys.platform}, status=503)
        return web.json_response(report, headers={"Cache-Control": "no-store"})

    routes.get("/dashledge/device")(handler)
    server._dashledge_device = True
    return True


if os.environ.get("DASHLEDGE_OBSERVER", "1") != "0":
    try:
        from server import PromptServer
        if getattr(PromptServer, "instance", None) is not None:
            install(PromptServer.instance)
            add_route(PromptServer.instance)
    except ImportError:  # Imported outside ComfyUI, as the tests do.
        pass
