"""
AI智能運算逃生系統 — 核心伺服器（僅使用 Python 標準函式庫，免安裝套件）

執行：python -m server.app  [--host 0.0.0.0] [--port 8000]
"""
import argparse
import json
import mimetypes
import os
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from . import fusion, simulation, station
from .db import DB
from .routing import DANGER, build_graph, route_from, solve

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")
SESSION_TTL = 90          # 秒；超過未回報的使用者不計入出口負載
LOAD_EPOCH_S = 2          # 出口負載快照更新週期
PRESET_HOLD_S = 1800      # 情境預設的模擬感測器持續回報最長 30 分鐘（展示講解途中火災不會自己消失）


class Engine:
    """即時狀態管理：感測融合 → 危險區域 → 路徑快取"""

    def __init__(self, db_path, station_name=None):
        self.map = station.map_payload(station_name)
        self.db = DB(db_path, self.map)
        # 管制後台的情境預設：場域資料有定義就用場域的（台北車站），否則用示範站的
        self.presets = {k: [tuple(x) for x in v] for k, v in self.map["meta"].get("presets", {}).items()} or SCENARIO_PRESETS
        self.scenarios = simulation.scenarios_for(self.map)
        self.graph = build_graph(self.map)
        self.lock = threading.RLock()
        self.cond = threading.Condition(self.lock)
        self.readings = {}      # node -> {sensor_type: reading}
        self.fused = {}         # node -> fusion result
        self.manual = {}        # node -> {"level":..., "type":...}（level=None 代表人工解除）
        self.manual_density = {}
        self.held = {}          # (node, sensor_type) -> 開始時間：情境預設的模擬感測器，視為持續回報直到重置
        self.sessions = {}      # 匿名 session -> (target, ts)
        self.version = 1
        self.offline = False    # 模擬核心伺服器斷線（展示降級模式）
        self._cache = {}
        self._load_snapshot, self._load_epoch = {}, -1
        self._route_buf, self._reading_buf = [], []
        self.db.log_event("system", "系統啟動")

    # ---------- 狀態 ----------
    def hazards(self):
        out = {}
        for n in self.graph["nodes"]:
            if n in self.manual:
                m = self.manual[n]
                if m.get("level"):
                    out[n] = {"level": m["level"], "type": m.get("type"), "source": "manual", "score": 1.0,
                              "note": m.get("note", "管制人員設定")}
                continue
            f = self.fused.get(n)
            if f and f["level"]:
                out[n] = {"level": f["level"], "type": f["type"], "source": "+".join(f["sources"]) or "camera",
                          "score": max(f["score"], f["threat"]), "note": f["note"]}
        return out

    def density(self):
        d = {n: f["density"] for n, f in self.fused.items() if f.get("density") is not None}
        d.update(self.manual_density)
        return d

    def elevators_enabled(self, hz=None):
        hz = hz if hz is not None else self.hazards()
        return not any(h.get("type") in ("fire", "smoke") for h in hz.values())

    def exit_load(self):
        epoch = int(time.time() // LOAD_EPOCH_S)
        if epoch != self._load_epoch:
            now, load = time.time(), {}
            for sid, (tgt, ts) in list(self.sessions.items()):
                if now - ts > SESSION_TTL:
                    del self.sessions[sid]
                elif tgt:
                    load[tgt] = load.get(tgt, 0) + 1
            self._load_snapshot, self._load_epoch = load, epoch
            self._cache = {k: v for k, v in self._cache.items() if k[0] == self.version and k[2] == epoch}
        return self._load_snapshot, epoch

    def snapshot(self):
        with self.lock:
            hz = self.hazards()
            load, _ = self.exit_load()
            sensors = {n: {"offline": f["offline"], "score": f["score"], "threat": f["threat"]}
                       for n, f in self.fused.items()}
            return {
                "version": self.version, "ts": time.time(), "hazards": hz, "density": self.density(),
                "elevators_enabled": self.elevators_enabled(hz), "exit_load": load, "sensors": sensors,
                "offline": self.offline,
            }

    def bump(self, reason):
        self.version += 1
        self._cache.clear()
        self.cond.notify_all()
        self.db.log_event("state", reason, {"version": self.version})

    # ---------- 感測 ----------
    def ingest(self, node, stype, values, sensor_id=None):
        self.ingest_many([{"node": node, "sensor": stype, "values": values, "sensor_id": sensor_id}])

    def ingest_many(self, items, hold=False):
        """同一批次的讀值先全部寫入，再對受影響節點各做一次融合（避免中間狀態被推播）

        hold=True（情境預設）：這些模擬感測器會持續回報同一讀值，直到重置、被真實讀值取代或滿 PRESET_HOLD_S。
        一般感測資料仍照常在 30 秒沒更新後判定離線（容錯機制不變）。"""
        touched = []
        for it in items:
            node, stype = it["node"], it["sensor"]
            if node not in self.graph["nodes"]:
                raise KeyError(node)
            if stype not in ("camera", "smoke", "temp"):
                raise ValueError("sensor 必須為 camera / smoke / temp")
        with self.lock:
            for it in items:
                node, stype, values = it["node"], it["sensor"], it.get("values", {})
                ts = float(values.get("ts") or time.time())
                rec = dict(values, ts=ts)
                sid = it.get("sensor_id") or f"{stype}-{node}"
                self.db.ensure_sensor(sid, node, stype, ts)
                self._reading_buf.append((sid, ts, rec))
                cur = self.readings.setdefault(node, {}).get(stype)
                if cur is None or cur["ts"] <= ts:   # 補傳的舊資料不覆蓋較新的讀值
                    self.readings[node][stype] = rec
                if hold:
                    self.held[(node, stype)] = time.time()
                else:
                    self.held.pop((node, stype), None)   # 真實讀值進來，取代模擬感測器
                if node not in touched:
                    touched.append(node)
            for node in touched:
                self._refuse(node)

    def _refuse(self, node, now=None):
        old = self.fused.get(node)
        new = fusion.fuse_node(self.readings.get(node, {}), now=now, area=self.graph["nodes"][node]["area"])
        self.fused[node] = new
        lv_changed = (old or {}).get("level") != new["level"] or (old or {}).get("type") != new["type"]
        dens_changed = (old or {}).get("density") != new["density"]
        off_changed = (old or {}).get("offline") != new["offline"]
        if lv_changed and node not in self.manual:
            self.db.set_danger(node, new["level"], new["type"], "fusion", new["score"])
            name = self.graph["nodes"][node]["name"]
            msg = f"{name}：{new['level'] or '解除'} {new['type'] or ''}（{new['note']}，分數 {new['score']}）"
            self.db.log_event("fusion", msg, new)
        if off_changed and new["offline"]:
            self.db.log_event("device", f"{self.graph['nodes'][node]['name']} 感測器離線：{','.join(new['offline'])}")
        if lv_changed or dens_changed or off_changed:
            self.bump(f"感測更新 {self.graph['nodes'][node]['name']}")

    def keepalive(self, now=None):
        """情境預設的模擬感測器「持續回報」：更新讀值時間戳；超過 PRESET_HOLD_S 就停止，讓它自然逾時"""
        now = now or time.time()
        for (node, stype), since in list(self.held.items()):
            rec = self.readings.get(node, {}).get(stype)
            if rec is None or now - since > PRESET_HOLD_S:
                del self.held[(node, stype)]
            else:
                rec["ts"] = now

    def tick(self, now=None):
        """每 5 秒一次：模擬感測器回報＋檢查感測器是否逾時離線（容錯機制）"""
        with self.lock:
            self.keepalive(now)
            for n in list(self.readings):
                self._refuse(n, now)

    def watchdog(self):
        while True:
            time.sleep(5)
            self.tick()

    def flusher(self):
        while True:
            time.sleep(2)
            with self.lock:
                r, s = self._route_buf, self._reading_buf
                self._route_buf, self._reading_buf = [], []
            if r:
                self.db.log_routes(r)
            if s:
                self.db.add_readings(s)

    # ---------- 人工設定 ----------
    def set_manual(self, node, level, htype=None, note=None):
        if node not in self.graph["nodes"]:
            raise KeyError(node)
        with self.lock:
            if level == "auto":
                self.manual.pop(node, None)
                f = self.fused.get(node) or {}
                self.db.set_danger(node, f.get("level"), f.get("type"), "fusion", f.get("score"))
            else:
                lv = None if level in (None, "clear") else level
                if lv not in (None, "danger", "warning"):
                    raise ValueError("level 必須為 danger / warning / clear / auto")
                self.manual[node] = {"level": lv, "type": htype, "note": note or "管制人員設定"}
                self.db.set_danger(node, lv, htype, "manual", 1.0)
            self.bump(f"人工設定 {self.graph['nodes'][node]['name']} → {level} {htype or ''}")

    def set_density(self, node, dens):
        with self.lock:
            if dens is None:
                self.manual_density.pop(node, None)
            else:
                self.manual_density[node] = float(dens)
            self.bump(f"人流密度 {self.graph['nodes'][node]['name'] if node in self.graph['nodes'] else node} = {dens}")

    def reset(self):
        with self.lock:
            self.readings.clear()
            self.fused.clear()
            self.manual.clear()
            self.manual_density.clear()
            self.held.clear()
            self.sessions.clear()
            self.db.clear_all_danger()
            self.bump("系統重置")

    # ---------- 路徑 ----------
    def route(self, start, mode="normal", sid=None):
        with self.lock:
            load, epoch = self.exit_load()
            key = (self.version, mode, epoch)
            hit = self._cache.get(key)
            if hit is None:
                st = {"hazards": self.hazards(), "density": self.density(),
                      "elevators_enabled": self.elevators_enabled(), "exit_load": load}
                hit = (solve(self.graph, st, mode), st)
                self._cache[key] = hit
            solved, st = hit
            r = route_from(self.graph, st, start, mode, solved)
            r["version"] = self.version
            r["computed_by"] = "server"
            if sid:
                self.sessions[sid] = (r.get("target") if r.get("ok") else None, time.time())
            self._route_buf.append((int(time.time() // 60), start, r.get("target"), mode, "server", r.get("eta_s")))
            if r.get("need_assistance") or (mode == "accessible" and not r.get("ok")):
                self.db.log_event("assist", f"無障礙待援通報：{self.graph['nodes'][start]['name']} 有民眾需協助撤離")
            return r

    def wait_change(self, since, timeout):
        end = time.time() + timeout
        with self.cond:
            while self.version == since:
                left = end - time.time()
                if left <= 0:
                    break
                self.cond.wait(left)


SCENARIO_PRESETS = {
    "fire": [("D3", "camera", {"fire_conf": 0.86, "smoke_conf": 0.7, "person_count": 30}),
             ("D3", "smoke", {"obscuration": 9.5}), ("D3", "temp", {"celsius": 78})],
    "false_alarm": [("C1", "smoke", {"obscuration": 12})],
    "attack": [("C3", "camera", {"threat_conf": 0.92, "person_count": 45})],
    "crowd": [("P1", "camera", {"person_count": 330}), ("D1", "camera", {"person_count": 260}),
              ("C1", "camera", {"person_count": 300})],
}


def make_handler(engine):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = "AIEscape/1.0"
        disable_nagle_algorithm = True   # 避免 Nagle + Delayed ACK 造成約 40ms 延遲

        def log_message(self, fmt, *args):  # 安靜模式
            pass

        def _send(self, code, body, ctype="application/json; charset=utf-8", extra=None):
            if not isinstance(body, (bytes, bytearray)):
                body = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Cache-Control", "no-store")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _json(self):
            n = int(self.headers.get("Content-Length") or 0)
            if n > 1_000_000:
                raise ValueError("payload too large")
            return json.loads(self.rfile.read(n) or b"{}")

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self):
            u = urlparse(self.path)
            q = {k: v[0] for k, v in parse_qs(u.query).items()}
            try:
                if u.path.startswith("/api/"):
                    return self._api_get(u.path, q)
                return self._static(u.path)
            except KeyError as e:
                self._send(404, {"error": f"not found: {e}"})
            except Exception as e:  # noqa
                self._send(400, {"error": str(e)})

        def do_POST(self):
            u = urlparse(self.path)
            try:
                return self._api_post(u.path, self._json())
            except KeyError as e:
                self._send(404, {"error": f"not found: {e}"})
            except Exception as e:  # noqa
                self._send(400, {"error": str(e)})

        # ---- GET ----
        def _api_get(self, path, q):
            if path == "/api/health":
                return self._send(200, {"ok": True, "version": engine.version, "offline": engine.offline})
            if engine.offline and path in ("/api/route", "/api/state"):
                return self._send(503, {"error": "核心伺服器模擬斷線中"})
            if path == "/api/map":
                return self._send(200, engine.map)
            if path == "/api/state":
                since = int(q.get("since", 0))
                wait = min(float(q.get("wait", 0)), 25)
                if wait and since:
                    engine.wait_change(since, wait)
                return self._send(200, engine.snapshot())
            if path == "/api/route":
                return self._send(200, engine.route(q["from"], q.get("mode", "normal"), q.get("sid")))
            if path == "/api/events":
                return self._send(200, engine.db.recent_events(int(q.get("limit", 50))))
            if path == "/api/export/heatmap":
                return self._send(200, engine.db.heatmap(int(q.get("minutes", 60)), int(q.get("k", 5))))
            if path == "/api/session":
                return self._send(200, {"sid": uuid.uuid4().hex})
            if path == "/api/scenarios":
                return self._send(200, {k: v["name"] for k, v in engine.scenarios.items()})
            return self._send(404, {"error": "unknown endpoint"})

        # ---- POST ----
        def _api_post(self, path, body):
            if path == "/api/sensor":
                items = body if isinstance(body, list) else [body]
                engine.ingest_many(items)
                return self._send(200, {"ok": True, "version": engine.version})
            if path == "/api/hazard":
                engine.set_manual(body["node"], body.get("level"), body.get("type"), body.get("note"))
                return self._send(200, {"ok": True, "version": engine.version})
            if path == "/api/density":
                engine.set_density(body["node"], body.get("density"))
                return self._send(200, {"ok": True, "version": engine.version})
            if path == "/api/reset":
                engine.reset()
                return self._send(200, {"ok": True, "version": engine.version})
            if path == "/api/preset":
                name = body["name"]
                engine.ingest_many([{"node": n, "sensor": st, "values": dict(v)} for n, st, v in engine.presets[name]], hold=True)
                return self._send(200, {"ok": True, "version": engine.version})
            if path == "/api/admin/offline":
                on = bool(body.get("on"))
                if on != engine.offline:   # 狀態沒變就不更新版本號（展示模式每一步都會送一次「恢復」）
                    engine.offline = on
                    engine.db.log_event("system", "模擬核心伺服器斷線" if on else "核心伺服器恢復連線")
                    with engine.lock:
                        engine.bump("模擬斷線" if on else "恢復連線")
                return self._send(200, {"ok": True, "offline": engine.offline})
            if path == "/api/simulate":
                sc = body.get("scenario") or next(iter(engine.scenarios))
                if body.get("compare"):
                    return self._send(200, simulation.compare(sc, body.get("agents"), mp=engine.map))
                n = min(int(body.get("agents") or engine.scenarios[sc]["agents"]), 1500)
                seed = int(body.get("seed", 7))
                res = {p: simulation.run(sc, p, n, seed, record=True, mp=engine.map) for p in ("traditional", "dynamic")}
                return self._send(200, res)
            return self._send(404, {"error": "unknown endpoint"})

        # ---- 靜態檔案 ----
        def _static(self, path):
            if path in ("", "/"):
                path = "/index.html"
            full = os.path.normpath(os.path.join(WEB, path.lstrip("/")))
            if not full.startswith(WEB) or not os.path.isfile(full):
                return self._send(404, {"error": "file not found"})
            ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
                ctype += "; charset=utf-8"
            with open(full, "rb") as f:
                self._send(200, f.read(), ctype)

    return H


def create_server(host="0.0.0.0", port=8000, db_path=None, station_name=None):
    engine = Engine(db_path or os.path.join(ROOT, "data", "escape.db"), station_name)
    threading.Thread(target=engine.watchdog, daemon=True).start()
    threading.Thread(target=engine.flusher, daemon=True).start()
    srv = ThreadingHTTPServer((host, port), make_handler(engine))
    srv.daemon_threads = True
    srv.request_queue_size = 256
    return srv, engine


def main():
    ap = argparse.ArgumentParser(description="AI智能運算逃生系統 核心伺服器")
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--db", default=None)
    ap.add_argument("--station", default=None, help="場域：taipei（預設，台北車站）或 demo（示範站）")
    a = ap.parse_args()
    srv, eng = create_server(a.host, a.port, a.db, a.station)
    print("=" * 56)
    print(f" AI智能運算逃生系統 已啟動｜場域：{eng.map['meta']['name']}")
    print(f"  首頁        http://localhost:{a.port}/")
    print(f"  民眾端      http://localhost:{a.port}/user.html")
    print(f"  管制後台    http://localhost:{a.port}/admin.html")
    print(f"  模擬實驗    http://localhost:{a.port}/sim.html")
    print(" 按 Ctrl+C 結束")
    print("=" * 56)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
