"""Run: python3 -m unittest discover -s integrations/comfyui-observer"""
import asyncio
import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location(
    "dashledge_observer", pathlib.Path(__file__).parent / "dashledge_observer" / "__init__.py")
observer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(observer)


class Server:
    """The parts of ComfyUI's PromptServer the node touches, recording what each socket gets."""

    def __init__(self):
        self.sockets = {"web": object(), "watch": object(), "other": object()}
        self.sockets_metadata = {
            "web": {"feature_flags": {"supports_preview_metadata": True}},
            "watch": {"feature_flags": {"observer": True}},
            "other": {"feature_flags": {}},
        }
        self.sent = []

    async def send_json(self, event, data, sid=None):
        self.sent.append(("json", event, sid))

    async def send_bytes(self, event, data, sid=None):
        if sid == "gone":
            raise ConnectionResetError
        self.sent.append(("bytes", event, sid))

    async def send(self, event, data, sid=None):  # as ComfyUI's send() dispatches
        if isinstance(data, (bytes, bytearray)):
            await self.send_bytes(event, data, sid)
        else:
            await self.send_json(event, data, sid)


def run(server, *messages):
    async def go():
        for m in messages:
            await server.send(*m)
    asyncio.run(go())
    return server.sent


class ObserverTest(unittest.TestCase):
    def test_job_messages_reach_observers_and_their_client(self):
        s = Server()
        self.assertTrue(observer.install(s))
        sent = run(s, ("progress", {"value": 1}, "web"), (4, b"\0\0\0\2{}", "web"), (1, b"\0\0\0\1", "web"))
        self.assertEqual(sent, [
            ("json", "progress", "web"), ("json", "progress", "watch"),
            ("bytes", 4, "web"), ("bytes", 4, "watch"),
            ("bytes", 1, "web"), ("bytes", 1, "watch"),
        ])

    def test_per_socket_and_broadcast_messages_are_left_alone(self):
        s = Server()
        observer.install(s)
        sent = run(s, ("status", {"sid": "web"}, "web"), ("feature_flags", {}, "web"),
                   ("progress", {"value": 1}, None), (3, b"text", "web"))
        self.assertEqual(sent, [("json", "status", "web"), ("json", "feature_flags", "web"),
                                ("json", "progress", None), ("bytes", 3, "web")])

    def test_an_observers_own_jobs_are_not_doubled(self):
        s = Server()
        observer.install(s)
        self.assertEqual(run(s, ("executing", {}, "watch")), [("json", "executing", "watch")])

    def test_installs_once_and_survives_a_failing_observer(self):
        s = Server()
        observer.install(s)
        observer.install(s)
        s.sockets["gone"] = object()
        s.sockets_metadata["gone"] = {"feature_flags": {"observer": True}}
        sent = run(s, (1, b"\0\0\0\1", "web"))
        self.assertEqual(sent, [("bytes", 1, "web"), ("bytes", 1, "watch")])

    def test_only_a_true_flag_observes(self):
        s = Server()
        s.sockets_metadata["other"] = {"feature_flags": {"observer": "yes"}}
        s.sockets_metadata["web"] = None
        self.assertEqual(observer.observers(s, "web"), ["watch"])

    def test_a_server_without_the_send_methods_is_left_alone(self):
        class Old:
            pass
        self.assertFalse(observer.install(Old()))


# Trimmed from a Mac Studio-class reading; values are what the commands print.
IOREG = """+-o AGXAcceleratorG17X  <class AGXAcceleratorG17X>
    {
      "PerformanceStatistics" = {"In use system memory (driver)"=0,"Alloc system memory"=4174118912,"Tiler Utilization %"=3,"Renderer Utilization %"=41,"Device Utilization %"=42,"In use system memory"=82463372083}
      "model" = "Apple M3 Ultra"
      "gpu-core-count" = 80
    }
"""
SYSCTL = """hw.model: Mac15,14
hw.memsize: 549755813888
hw.nperflevels: 2
hw.perflevel0.name: Performance
hw.perflevel0.physicalcpu: 24
hw.perflevel1.name: Efficiency
hw.perflevel1.physicalcpu: 8
"""
VM_STAT = """Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                  2337165.
Pages wired down:                             456448.
Pages purgeable:                              130494.
Anonymous pages:                             3192112.
Pages occupied by compressor:                   1000.
"""
DISPLAYS = '{"SPDisplaysDataType": [{"_name": "Apple M3 Ultra", "spdisplays_mtlgpufamilysupport": "spdisplays_metal4", "sppci_cores": "80"}]}'


class Commands:
    """Stands in for the commands, counting how often each runs."""

    def __init__(self):
        self.calls = []

    async def __call__(self, *args, timeout=4.0):
        self.calls.append(args[0].rsplit("/", 1)[-1])
        return {"ioreg": IOREG, "sysctl": SYSCTL, "vm_stat": VM_STAT, "system_profiler": DISPLAYS}[self.calls[-1]]


class DeviceTest(unittest.TestCase):
    def test_parsers_read_what_the_commands_print(self):
        self.assertEqual(observer.parse_ioreg(IOREG), {
            "chip": "Apple M3 Ultra", "gpuCores": 80, "load": 42, "renderer": 41, "tiler": 3, "memory": 82463372083})
        self.assertEqual(observer.cpu_clusters(observer.parse_sysctl(SYSCTL)),
                         [{"name": "Performance", "cores": 24}, {"name": "Efficiency", "cores": 8}])
        self.assertEqual(observer.parse_vm_stat(VM_STAT), (3192112 - 130494 + 456448 + 1000) * 16384)
        self.assertEqual(observer.parse_displays(DISPLAYS), {"metal": "Metal 4"})
        for bad in ("", "nonsense", "{}", "[]"):
            self.assertEqual(observer.parse_ioreg(bad), {})
            self.assertIsNone(observer.parse_vm_stat(bad))
            self.assertEqual(observer.parse_displays(bad), {})
        self.assertEqual(observer.parse_ioreg('"Device Utilization %"=400'), {}, "out of range")

    def test_a_mac_reports_its_chip_and_live_readings_from_a_shared_cache(self):
        commands, now = Commands(), [100.0]
        device = observer.Device(output=commands, platform="darwin", clock=lambda: now[0])

        async def go():
            first = await device.report()
            await asyncio.gather(device.report(), device.report())
            now[0] += observer.LIVE_SECONDS
            await device.report()
            return first

        report = asyncio.run(go())
        self.assertEqual(report["chip"], "Apple M3 Ultra")
        self.assertEqual(report["gpuCores"], 80)
        self.assertEqual(report["metal"], "Metal 4")
        self.assertEqual(report["model"], "Mac15,14")
        self.assertEqual(report["memory"], 549755813888)
        self.assertEqual(report["gpu"]["load"], 42)
        self.assertIn("memoryUsed", report)
        # Fixed facts once; live readings once per LIVE_SECONDS however many callers ask.
        self.assertEqual(commands.calls.count("system_profiler"), 1)
        self.assertEqual(commands.calls.count("sysctl"), 1)
        self.assertEqual(commands.calls.count("ioreg"), 2)

    def test_other_systems_report_only_their_platform(self):
        commands = Commands()
        device = observer.Device(output=commands, platform="linux")
        self.assertEqual(asyncio.run(device.report()), {"platform": "linux"})
        self.assertEqual(commands.calls, [])

    def test_a_slow_command_times_out_without_blocking(self):
        async def go():
            return await observer._output("/bin/sleep", "5", timeout=0.2)
        self.assertEqual(asyncio.run(go()), "")
        self.assertEqual(asyncio.run(observer._output("/nonexistent/tool")), "")

    def test_the_route_is_added_once(self):
        class Routes:
            def __init__(self):
                self.paths = []

            def get(self, path):
                return lambda handler: self.paths.append(path) or handler

        class Server:
            routes = Routes()

        try:
            import aiohttp  # noqa: F401  ComfyUI always has it; a bare python3 may not.
        except ImportError:
            self.skipTest("aiohttp is not installed")
        s = Server()
        self.assertTrue(observer.add_route(s))
        self.assertTrue(observer.add_route(s))
        self.assertEqual(s.routes.paths, ["/dashledge/device"])
        self.assertFalse(observer.add_route(object()))


if __name__ == "__main__":
    unittest.main()
