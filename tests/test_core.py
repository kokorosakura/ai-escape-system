"""單元與整合測試：python -m pytest -q  （或 python -m unittest discover tests）"""
import json
import os
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.request

from server import fusion, simulation, station
from server.routing import build_graph, route_from, solve, crowd_factor

G = build_graph(station.map_payload("demo"))          # 原示範站：演算法行為測試
TP = build_graph(station.map_payload("taipei"))        # 台北車站（SafePath 拓樸）
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def st(hz=None, dens=None, elev=True, load=None):
    return {"hazards": {k: {"level": v} for k, v in (hz or {}).items()}, "density": dens or {},
            "elevators_enabled": elev, "exit_load": load or {}}


class RoutingTest(unittest.TestCase):
    def test_every_node_reaches_exit(self):
        for n, v in G["nodes"].items():
            if v["type"] in ("exit", "refuge"):
                continue
            r = route_from(G, st(), n)
            self.assertTrue(r["ok"], n)
            self.assertEqual(G["nodes"][r["target"]]["type"], "exit")

    def test_never_through_danger(self):
        for danger in ["C3", "D3", "G1", "P3", "C5"]:
            for n in G["nodes"]:
                if G["nodes"][n]["type"] in ("exit", "refuge") or n == danger:
                    continue
                r = route_from(G, st({danger: "danger"}), n)
                if r["ok"]:
                    self.assertNotIn(danger, r["path"][1:], (danger, n, r["path"]))

    def test_start_in_danger_escapes(self):
        r = route_from(G, st({"D3": "danger"}), "D3")
        self.assertTrue(r["ok"] and r["start_in_danger"])
        self.assertNotEqual(r["path"][1], "D3")

    def test_reroute_when_exit_closed(self):
        base = route_from(G, st(), "C1")
        self.assertEqual(base["target"], "E1")
        r = route_from(G, st({"E1": "danger"}), "C1")
        self.assertNotEqual(r["target"], "E1")

    def test_accessible_avoids_stairs(self):
        r = route_from(G, st(), "P3", "accessible")
        types = [G["edges"][e]["type"] for e in r["edges"]]
        self.assertFalse({"stairs", "escalator"} & set(types))

    def test_general_public_never_uses_elevator(self):
        for n in G["nodes"]:
            if G["nodes"][n]["type"] in ("exit",):
                continue
            r = route_from(G, st(), n)
            self.assertNotIn("elevator", [G["edges"][e]["type"] for e in r["edges"]])

    def test_accessible_fire_goes_to_refuge(self):
        r = route_from(G, st({"D3": "danger"}, elev=False), "P2", "accessible")
        self.assertTrue(r["need_assistance"])
        self.assertEqual(r["target"], "R1")

    def test_crowd_changes_route(self):
        a = route_from(G, st(), "D2")
        dens = {n: 3.3 for n in a["path"][1:-1]}
        b = route_from(G, st(dens=dens), "D2")
        self.assertNotEqual(a["path"], b["path"])

    def test_exit_load_balancing(self):
        a = route_from(G, st(), "C2")
        b = route_from(G, st(load={a["target"]: 400}), "C2")
        self.assertNotEqual(a["target"], b["target"])

    def test_crowd_factor_monotonic(self):
        vals = [crowd_factor(d / 10) for d in range(0, 45)]
        self.assertEqual(vals, sorted(vals))
        self.assertEqual(crowd_factor(0.3), 1.0)


class FusionTest(unittest.TestCase):
    def test_multi_source_confirms_danger(self):
        now = time.time()
        f = fusion.fuse_node({"camera": {"fire_conf": 0.8, "ts": now}, "smoke": {"obscuration": 8, "ts": now}}, now)
        self.assertEqual(f["level"], "danger")

    def test_single_source_only_warning(self):
        now = time.time()
        f = fusion.fuse_node({"smoke": {"obscuration": 14, "ts": now}}, now)
        self.assertEqual(f["level"], "warning")

    def test_camera_fire_and_smoke_count_as_one_source(self):
        now = time.time()
        f = fusion.fuse_node({"camera": {"fire_conf": 0.95, "smoke_conf": 0.95, "ts": now}}, now)
        self.assertEqual(f["level"], "warning")

    def test_stale_sensor_is_offline(self):
        now = time.time()
        f = fusion.fuse_node({"smoke": {"obscuration": 14, "ts": now - 60}}, now)
        self.assertIsNone(f["level"])
        self.assertIn("smoke", f["offline"])

    def test_threat_and_density(self):
        now = time.time()
        f = fusion.fuse_node({"camera": {"threat_conf": 0.9, "person_count": 200, "ts": now}}, now, area=100)
        self.assertEqual((f["level"], f["type"], f["density"]), ("danger", "threat", 2.0))


class SimulationTest(unittest.TestCase):
    def test_dynamic_beats_traditional(self):
        for sc in simulation.SCENARIOS:
            r = simulation.compare(sc, seeds=(1, 2))["result"]
            self.assertLessEqual(r["dynamic"]["mean_time_s"], r["traditional"]["mean_time_s"], sc)
            self.assertEqual(r["dynamic"]["not_evacuated"], 0)


class TaipeiStationTest(unittest.TestCase):
    """台北車站（組員 SafePath 拓樸轉換）路網檢查"""

    def test_every_node_reaches_exit(self):
        for n, v in TP["nodes"].items():
            if v["type"] == "exit":
                continue
            r = route_from(TP, st(), n)
            self.assertTrue(r["ok"], n)
            self.assertEqual(TP["nodes"][r["target"]]["type"], "exit", n)

    def test_fire_preset_blocks_concourse(self):
        fire = "AREA_B2_CONCOURSE"
        for n in TP["nodes"]:
            if TP["nodes"][n]["type"] == "exit" or n == fire:
                continue
            r = route_from(TP, st({fire: "danger"}), n)
            if r["ok"]:
                self.assertNotIn(fire, r["path"][1:], n)

    def test_platform_accessible_route_uses_elevators_only(self):
        r = route_from(TP, st(), "AREA_B3_BL_PLATFORM", "accessible")
        self.assertTrue(r["ok"])
        self.assertIn(r["target"], ("EXIT_M2", "EXIT_M4", "GROUND_M1_M2"))
        self.assertFalse({"stairs", "escalator"} & {TP["edges"][e]["type"] for e in r["edges"]})

    def test_general_public_never_uses_elevator(self):
        for n in TP["nodes"]:
            if TP["nodes"][n]["type"] == "exit":
                continue
            r = route_from(TP, st(), n)
            self.assertNotIn("elevator", [TP["edges"][e]["type"] for e in r["edges"]], n)

    def test_simulation_dynamic_not_worse(self):
        mp = station.map_payload("taipei")
        for sc in simulation.scenarios_for(mp):
            r = simulation.compare(sc, seeds=(1,), mp=mp)["result"]
            self.assertLessEqual(r["dynamic"]["mean_time_s"], r["traditional"]["mean_time_s"] * 1.02, sc)
            self.assertEqual(r["dynamic"]["not_evacuated"], 0, sc)


class ParityTest(unittest.TestCase):
    """確認前端 graph.js（邊緣降級運算）與伺服器 routing.py 結果一致"""

    def test_js_matches_python(self):
        cases = [st(), st({"D3": "danger", "C1": "warning"}, {"C3": 2.5}, elev=False),
                 st({"C3": "danger"}, {"P1": 3.0, "D1": 2.0}), st({"E1": "danger", "T2": "warning"})]
        self._check(station.map_payload("demo"), G, cases)

    def test_js_matches_python_taipei(self):
        cases = [st(), st({"AREA_B2_CONCOURSE": "danger", "AREA_B1_K_MALL": "warning"}, {"AREA_B1_CORE": 2.5}, elev=False),
                 st({"JUNCTION_B1_Y_R": "danger"}, {"AREA_B3_BL_PLATFORM": 3.0}), st({"EXIT_M1": "danger", "EXIT_Y1": "warning"})]
        self._check(station.map_payload("taipei"), TP, cases)

    def _check(self, mp, G, cases):
        payload = {"map": mp, "cases": cases, "starts": [n for n in G["nodes"] if G["nodes"][n]["type"] != "exit"]}
        js = """
const g=require(process.argv[2]);const fs=require('fs');const d=JSON.parse(fs.readFileSync(0,'utf8'));
const G=g.buildGraph(d.map);const out=[];
d.cases.forEach(c=>{['normal','accessible'].forEach(m=>{const s=g.solve(G,c,m);
 d.starts.forEach(n=>{const r=g.routeFrom(G,c,n,m,s);out.push([r.ok,r.target??null,r.eta_s??null]);});});});
console.log(JSON.stringify(out));"""
        with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as f:
            f.write(js)
        try:
            p = subprocess.run(["node", f.name, os.path.join(ROOT, "web", "js", "graph.js")],
                               input=json.dumps(payload), capture_output=True, text=True, timeout=30)
        except FileNotFoundError:
            self.skipTest("node 未安裝")
        self.assertEqual(p.returncode, 0, p.stderr)
        js_out = json.loads(p.stdout)
        py_out = []
        for c in cases:
            for m in ("normal", "accessible"):
                s = solve(G, c, m)
                for n in payload["starts"]:
                    r = route_from(G, c, n, m, s)
                    py_out.append([r["ok"], r.get("target"), r.get("eta_s")])
        for a, b in zip(js_out, py_out):
            self.assertEqual(a[0], b[0])
            if a[0]:
                self.assertEqual(a[1], b[1])
                self.assertAlmostEqual(a[2], b[2], places=0)


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from server.app import create_server
        cls.tmp = tempfile.mkdtemp()
        cls.srv, cls.engine = create_server("127.0.0.1", 0, os.path.join(cls.tmp, "t.db"), "demo")
        cls.base = f"http://127.0.0.1:{cls.srv.server_address[1]}"
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def get(self, p):
        with urllib.request.urlopen(self.base + p, timeout=10) as r:
            return json.loads(r.read())

    def post(self, p, body):
        req = urllib.request.Request(self.base + p, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read())

    def test_flow(self):
        self.post("/api/reset", {})
        r = self.get("/api/route?from=P3&sid=t1")
        self.assertTrue(r["ok"])
        v = self.get("/api/state")["version"]
        # 長輪詢：另一執行緒 0.3 秒後觸發火災，等待中的請求應立即返回
        threading.Timer(0.3, lambda: self.post("/api/preset", {"name": "fire"})).start()
        t0 = time.time()
        s = self.get(f"/api/state?since={v}&wait=10")
        self.assertLess(time.time() - t0, 3)
        self.assertEqual(s["hazards"]["D3"]["level"], "danger")
        r2 = self.get("/api/route?from=P3")
        self.assertNotIn("D3", r2["path"])
        self.post("/api/hazard", {"node": "D3", "level": "clear"})
        self.assertNotIn("D3", self.get("/api/state")["hazards"])
        self.post("/api/hazard", {"node": "D3", "level": "auto"})
        self.assertIn("D3", self.get("/api/state")["hazards"])

    def test_preset_fire_persists_until_reset(self):
        """情境預設的火災不能在展示講解途中自己消失（模擬感測器持續回報）"""
        from server.app import PRESET_HOLD_S
        self.post("/api/reset", {})
        self.post("/api/preset", {"name": "fire"})
        now = time.time()
        self.engine.tick(now=now + 120)          # 兩分鐘後
        self.assertEqual(self.engine.hazards()["D3"]["level"], "danger")
        self.engine.tick(now=now + PRESET_HOLD_S + 200)   # 超過最長持續時間才自然逾時
        self.assertNotIn("D3", self.engine.hazards())
        self.post("/api/preset", {"name": "fire"})
        self.post("/api/reset", {})
        self.engine.tick(now=time.time() + 60)
        self.assertNotIn("D3", self.engine.hazards())

    def test_real_sensor_still_times_out(self):
        """一般感測資料的 30 秒離線判定（容錯機制）維持不變"""
        self.post("/api/reset", {})
        self.post("/api/sensor", [
            {"node": "D3", "sensor": "camera", "values": {"fire_conf": 0.9}},
            {"node": "D3", "sensor": "smoke", "values": {"obscuration": 10}},
        ])
        self.assertEqual(self.engine.hazards()["D3"]["level"], "danger")
        self.engine.tick(now=time.time() + 60)
        self.assertNotIn("D3", self.engine.hazards())
        self.assertIn("camera", self.engine.fused["D3"]["offline"])

    def test_offline_toggle_without_change_keeps_version(self):
        self.post("/api/admin/offline", {"on": False})
        v = self.get("/api/health")["version"]
        self.post("/api/admin/offline", {"on": False})
        self.assertEqual(self.get("/api/health")["version"], v)

    def test_scenarios_endpoint(self):
        self.assertTrue(self.get("/api/scenarios"))

    def test_offline_mode_503(self):
        self.post("/api/admin/offline", {"on": True})
        try:
            with self.assertRaises(urllib.error.HTTPError) as cm:
                self.get("/api/route?from=P3")
            self.assertEqual(cm.exception.code, 503)
        finally:
            self.post("/api/admin/offline", {"on": False})

    def test_heatmap_is_k_anonymous(self):
        for _ in range(6):
            self.get("/api/route?from=C1")
        self.get("/api/route?from=T2")
        time.sleep(2.5)  # 等待批次寫入
        h = self.get("/api/export/heatmap?k=5")
        self.assertTrue(all(r["count"] >= 5 for r in h["rows"]))
        self.assertGreaterEqual(h["suppressed_count"], 1)

    def test_static_and_traversal(self):
        with urllib.request.urlopen(self.base + "/user.html") as r:
            self.assertIn("AI智能運算逃生系統", r.read().decode())
        with self.assertRaises(urllib.error.HTTPError):
            urllib.request.urlopen(self.base + "/../server/app.py")


if __name__ == "__main__":
    unittest.main()
