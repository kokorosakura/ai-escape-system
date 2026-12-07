"""
示範場域：模擬地下捷運轉乘站（地面出口 / B1 大廳層 / B2 月台層 / 轉乘通道）

座標單位為公尺（平面圖投影），y 軸向下。此檔為「場域數位地圖」的資料來源，
實際導入時可由站體竣工圖（CAD）轉換而來。

台北車站（預設場域）的資料在 server/stations/taipei.json，由組員 SafePath 專案的拓樸轉換而來
（見 server/stations/import_safepath.py）；本檔的示範站保留給自動化測試使用。
"""
import json
import os

MAP_META = {
    "map_id": "demo-station",
    "name": "示範地下轉乘站",
    "width": 225,
    "height": 102,
    "north_deg": 0,  # 平面圖上方為北方（AR 模式用）
}

# node: id -> (名稱, x, y, 樓層, 類型, 涵蓋面積 m²)
#   類型: exit 出口 / concourse 大廳 / gate 閘門區 / platform 月台 / passage 通道 / refuge 緊急待援區
NODES = {
    "E1": ("出口1", 12, 6, "G", "exit", 40),
    "E2": ("出口2（附無障礙電梯）", 70, 6, "G", "exit", 40),
    "E3": ("出口3", 130, 6, "G", "exit", 40),
    "E4": ("出口4（轉乘通道坡道）", 216, 46, "G", "exit", 40),

    "C1": ("大廳西側", 15, 30, "B1", "concourse", 120),
    "C2": ("大廳西中", 42, 30, "B1", "concourse", 120),
    "C3": ("大廳中央", 70, 30, "B1", "concourse", 150),
    "C4": ("大廳東中", 100, 30, "B1", "concourse", 120),
    "C5": ("大廳東側", 130, 30, "B1", "concourse", 120),

    "G1": ("西側閘門", 42, 46, "B1", "gate", 60),
    "G2": ("東側閘門", 100, 46, "B1", "gate", 60),

    "D1": ("付費區西", 20, 62, "B1", "concourse", 100),
    "D2": ("付費區西中", 55, 62, "B1", "concourse", 100),
    "D3": ("付費區東中", 85, 62, "B1", "concourse", 100),
    "D4": ("付費區東", 118, 62, "B1", "concourse", 100),

    "T1": ("轉乘通道A", 160, 30, "B1", "passage", 60),
    "T2": ("轉乘通道B", 188, 30, "B1", "passage", 60),
    "T3": ("轉乘通道C", 206, 42, "B1", "passage", 50),

    "P1": ("月台西端", 18, 94, "B2", "platform", 110),
    "P2": ("月台西中", 50, 94, "B2", "platform", 110),
    "P3": ("月台中央", 82, 94, "B2", "platform", 110),
    "P4": ("月台東中", 108, 94, "B2", "platform", 110),
    "P5": ("月台東端", 132, 94, "B2", "platform", 110),

    "R1": ("月台緊急待援區", 4, 82, "B2", "refuge", 20),
}

# edge: (id, a, b, 類型, 寬度 m, 長度 m 或 None=依座標計算)
#   類型: corridor 走道 / stairs 樓梯 / escalator 電扶梯(停用視同樓梯) / elevator 電梯 / gate 閘門 / ramp 坡道
EDGES = [
    # 地面出口
    ("e_c1_e1", "C1", "E1", "stairs", 3.0, 22),
    ("e_c3_e2s", "C3", "E2", "stairs", 3.0, 22),
    ("e_c3_e2e", "C3", "E2", "elevator", 1.6, 8),
    ("e_c5_e3", "C5", "E3", "stairs", 3.0, 22),
    ("e_t3_e4", "T3", "E4", "ramp", 4.0, None),
    # 非付費大廳
    ("e_c1_c2", "C1", "C2", "corridor", 8.0, None),
    ("e_c2_c3", "C2", "C3", "corridor", 8.0, None),
    ("e_c3_c4", "C3", "C4", "corridor", 8.0, None),
    ("e_c4_c5", "C4", "C5", "corridor", 8.0, None),
    # 轉乘通道（寬度較窄，為潛在瓶頸）
    ("e_c5_t1", "C5", "T1", "corridor", 4.0, None),
    ("e_t1_t2", "T1", "T2", "corridor", 4.0, None),
    ("e_t2_t3", "T2", "T3", "corridor", 4.0, None),
    # 閘門（緊急時閘門全開）
    ("e_c2_g1", "C2", "G1", "corridor", 6.0, None),
    ("e_g1_d1", "G1", "D1", "gate", 5.0, None),
    ("e_g1_d2", "G1", "D2", "gate", 5.0, None),
    ("e_c4_g2", "C4", "G2", "corridor", 6.0, None),
    ("e_g2_d3", "G2", "D3", "gate", 5.0, None),
    ("e_g2_d4", "G2", "D4", "gate", 5.0, None),
    # 付費區大廳
    ("e_d1_d2", "D1", "D2", "corridor", 8.0, None),
    ("e_d2_d3", "D2", "D3", "corridor", 8.0, None),
    ("e_d3_d4", "D3", "D4", "corridor", 8.0, None),
    # 月台 ↔ 大廳
    ("e_p1_d1", "P1", "D1", "stairs", 2.5, 24),
    ("e_p2_d2", "P2", "D2", "elevator", 1.6, 8),
    ("e_p3_d3", "P3", "D3", "escalator", 2.0, 24),
    ("e_p5_d4", "P5", "D4", "stairs", 2.5, 24),
    # 月台
    ("e_p1_p2", "P1", "P2", "corridor", 6.0, None),
    ("e_p2_p3", "P2", "P3", "corridor", 6.0, None),
    ("e_p3_p4", "P3", "P4", "corridor", 6.0, None),
    ("e_p4_p5", "P4", "P5", "corridor", 6.0, None),
    # 緊急待援區
    ("e_p1_r1", "P1", "R1", "corridor", 3.0, None),
]

# 行進速度（m/s），參考 SFPE Handbook 自由流速度：水平約 1.2 m/s、樓梯約 0.6 m/s
SPEED = {
    "corridor": 1.2,
    "gate": 1.0,
    "ramp": 1.0,
    "stairs": 0.6,
    "escalator": 0.6,
}
ELEVATOR_COST_S = 60.0          # 電梯等候 + 搭乘時間（秒）
# 單位寬度流率（人/公尺/秒），SFPE 建議：走道 1.3、樓梯 1.0
SPECIFIC_FLOW = {
    "corridor": 1.3, "gate": 1.1, "ramp": 1.3, "stairs": 1.0, "escalator": 1.0, "elevator": 0.15,
}
NON_ACCESSIBLE = {"stairs", "escalator"}   # 無障礙模式不可使用


def edge_length(e):
    _id, a, b, _t, _w, length = e
    if length is not None:
        return float(length)
    ax, ay = NODES[a][1], NODES[a][2]
    bx, by = NODES[b][1], NODES[b][2]
    return round(((ax - bx) ** 2 + (ay - by) ** 2) ** 0.5, 1)


DEMO_LEVELS = [
    {"id": "B2", "name": "月台層", "short": "月台層 B2", "elevation": -12},
    {"id": "B1", "name": "大廳層", "short": "大廳層 B1", "elevation": -6},
    {"id": "G", "name": "地面", "short": "地面 G", "elevation": 0},
]
# 平面圖上各樓層的帶狀底色（示範站的三層在平面上上下排列，不重疊）
DEMO_BANDS = [[0, 14, "地面 G", "band-g"], [18, 72, "大廳層 B1", "band-b1"], [78, 102, "月台層 B2", "band-b2"]]

STATIONS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "stations")
DEFAULT_STATION = "taipei"   # 系統預設場域：台北車站（SafePath 拓樸）；"demo" 為原示範站（自動化測試使用）
_cache = {}


def map_payload(name=None):
    """回傳場域數位地圖。name：'taipei'（預設，可用環境變數 AE_STATION 改）或 'demo'"""
    name = name or os.environ.get("AE_STATION") or DEFAULT_STATION
    if name == "demo":
        return demo_payload()
    if name not in _cache:
        path = os.path.join(STATIONS_DIR, f"{name}.json")
        with open(path, encoding="utf-8") as f:
            mp = json.load(f)
        mp["params"] = params_payload()
        _cache[name] = mp
    return json.loads(json.dumps(_cache[name]))   # 回傳副本，避免呼叫端修改快取


def params_payload():
    return {
        "speed": SPEED, "elevator_cost": ELEVATOR_COST_S,
        "specific_flow": SPECIFIC_FLOW, "non_accessible": sorted(NON_ACCESSIBLE),
    }


def demo_payload():
    return {
        "meta": dict(MAP_META, levels=DEMO_LEVELS, bands=DEMO_BANDS, default_loc="P3"),
        "nodes": [
            {"id": k, "name": v[0], "x": v[1], "y": v[2], "level": v[3], "type": v[4], "area": v[5]}
            for k, v in NODES.items()
        ],
        "edges": [
            {"id": e[0], "a": e[1], "b": e[2], "type": e[3], "width": e[4], "length": edge_length(e)}
            for e in EDGES
        ],
        "params": params_payload(),
    }
