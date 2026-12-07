"""
SQLite 資料庫（Python 內建 sqlite3，免安裝）

資料表對應報告第三章 ER Model：
  map / node / edge            場域數位地圖
  sensor / sensor_reading      感測設備與讀值
  danger_zone                  危險區域（融合判定或人工設定）
  route_log                    路徑查詢紀錄（去識別化：只存分鐘時間戳、起點節點、目的出口、模式）
  event_log                    系統事件稽核紀錄
"""
import json
import os
import sqlite3
import threading
import time

from . import station

SCHEMA = """
CREATE TABLE IF NOT EXISTS map (
  map_id TEXT PRIMARY KEY, name TEXT NOT NULL, width REAL, height REAL, meta_json TEXT
);
CREATE TABLE IF NOT EXISTS node (
  node_id TEXT PRIMARY KEY, map_id TEXT NOT NULL REFERENCES map(map_id),
  name TEXT, x REAL, y REAL, level TEXT, node_type TEXT, area REAL
);
CREATE TABLE IF NOT EXISTS edge (
  edge_id TEXT PRIMARY KEY, map_id TEXT NOT NULL REFERENCES map(map_id),
  node_a TEXT NOT NULL REFERENCES node(node_id), node_b TEXT NOT NULL REFERENCES node(node_id),
  edge_type TEXT, width REAL, length REAL
);
CREATE TABLE IF NOT EXISTS sensor (
  sensor_id TEXT PRIMARY KEY, node_id TEXT NOT NULL REFERENCES node(node_id),
  sensor_type TEXT NOT NULL, last_seen REAL
);
CREATE TABLE IF NOT EXISTS sensor_reading (
  reading_id INTEGER PRIMARY KEY AUTOINCREMENT, sensor_id TEXT NOT NULL REFERENCES sensor(sensor_id),
  ts REAL NOT NULL, value_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS danger_zone (
  danger_id INTEGER PRIMARY KEY AUTOINCREMENT, node_id TEXT NOT NULL REFERENCES node(node_id),
  level TEXT NOT NULL, danger_type TEXT, source TEXT, score REAL,
  status TEXT NOT NULL DEFAULT 'active', created_at REAL, cleared_at REAL
);
CREATE TABLE IF NOT EXISTS route_log (
  log_id INTEGER PRIMARY KEY AUTOINCREMENT, ts_minute INTEGER NOT NULL,
  from_node TEXT NOT NULL REFERENCES node(node_id), target_node TEXT REFERENCES node(node_id),
  mode TEXT, computed_by TEXT, eta_s REAL
);
CREATE TABLE IF NOT EXISTS event_log (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL NOT NULL, kind TEXT, message TEXT, detail_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_reading_sensor ON sensor_reading(sensor_id, ts);
CREATE INDEX IF NOT EXISTS idx_route_min ON route_log(ts_minute);
"""


class DB:
    def __init__(self, path, mp=None):
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        self.conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA synchronous=NORMAL")
        self.lock = threading.Lock()
        self.conn.executescript(SCHEMA)
        self.seed(mp)

    def seed(self, mp=None):
        mp = mp or station.map_payload()
        m = mp["meta"]
        with self.lock:
            c = self.conn
            c.execute("INSERT OR REPLACE INTO map VALUES (?,?,?,?,?)",
                      (m["map_id"], m["name"], m["width"], m["height"], json.dumps(m, ensure_ascii=False)))
            for n in mp["nodes"]:
                c.execute("INSERT OR REPLACE INTO node VALUES (?,?,?,?,?,?,?,?)",
                          (n["id"], m["map_id"], n["name"], n["x"], n["y"], n["level"], n["type"], n["area"]))
            for e in mp["edges"]:
                c.execute("INSERT OR REPLACE INTO edge VALUES (?,?,?,?,?,?,?)",
                          (e["id"], m["map_id"], e["a"], e["b"], e["type"], e["width"], e["length"]))

    def ensure_sensor(self, sensor_id, node_id, stype, ts):
        with self.lock:
            self.conn.execute(
                "INSERT INTO sensor VALUES (?,?,?,?) ON CONFLICT(sensor_id) DO UPDATE SET last_seen=excluded.last_seen",
                (sensor_id, node_id, stype, ts))

    def add_readings(self, rows):
        """rows: [(sensor_id, ts, value_dict)]"""
        with self.lock:
            self.conn.executemany("INSERT INTO sensor_reading(sensor_id, ts, value_json) VALUES (?,?,?)",
                                  [(s, t, json.dumps(v)) for s, t, v in rows])

    def set_danger(self, node, level, dtype, source, score):
        now = time.time()
        with self.lock:
            self.conn.execute("UPDATE danger_zone SET status='cleared', cleared_at=? WHERE node_id=? AND status='active'",
                              (now, node))
            if level:
                self.conn.execute(
                    "INSERT INTO danger_zone(node_id, level, danger_type, source, score, created_at) VALUES (?,?,?,?,?,?)",
                    (node, level, dtype, source, score, now))

    def clear_all_danger(self):
        with self.lock:
            self.conn.execute("UPDATE danger_zone SET status='cleared', cleared_at=? WHERE status='active'", (time.time(),))

    def log_routes(self, rows):
        with self.lock:
            self.conn.executemany(
                "INSERT INTO route_log(ts_minute, from_node, target_node, mode, computed_by, eta_s) VALUES (?,?,?,?,?,?)",
                rows)

    def log_event(self, kind, message, detail=None):
        with self.lock:
            self.conn.execute("INSERT INTO event_log(ts, kind, message, detail_json) VALUES (?,?,?,?)",
                              (time.time(), kind, message, json.dumps(detail or {}, ensure_ascii=False)))

    def recent_events(self, limit=50):
        with self.lock:
            cur = self.conn.execute("SELECT ts, kind, message FROM event_log ORDER BY event_id DESC LIMIT ?", (limit,))
            return [{"ts": r[0], "kind": r[1], "message": r[2]} for r in cur.fetchall()]

    def heatmap(self, since_minutes=60, k=5):
        """去識別化匯出：以『起點節點 × 目的出口』彙總，少於 k 筆的組合不揭露（k-匿名）"""
        since = int(time.time() // 60) - since_minutes
        with self.lock:
            cur = self.conn.execute(
                "SELECT from_node, target_node, COUNT(*) FROM route_log WHERE ts_minute>=? GROUP BY from_node, target_node",
                (since,))
            rows = cur.fetchall()
        shown = [{"from": a, "target": b, "count": c} for a, b, c in rows if c >= k]
        hidden = sum(c for _a, _b, c in rows if c < k)
        return {"window_minutes": since_minutes, "k_anonymity": k, "rows": shown, "suppressed_count": hidden}
