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


if __name__ == "__main__":
    unittest.main()
