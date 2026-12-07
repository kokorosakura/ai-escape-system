"""
把組員 SafePath 專案的台北車站拓樸（safepath_topology.json）轉成本系統的場域數位地圖（taipei.json）。

  python -m server.stations.import_safepath

對應方式：
  - 樓層：GROUND→G、B1~B4 照舊；高程取自 SafePath（每層 6 單位）
  - 節點：地下層的核心／區域／通道／交會點／外部連通口 + 地面出口；街道與二二八公園不納入路網
          （本系統以「抵達地面出口」為疏散完成；SafePath 的室外安全區仍保留在 3D 模型中）
  - 座標：SafePath 為 X 東、Y 北；本系統平面圖 y 軸向下，因此 y' = −Y，再平移到從 0 開始
  - 通道：corridor / same_area 與 3 號電梯地面端的地面連結 → 走道；verticalConnections → 樓梯／電扶梯／電梯
  - 3D 模型：web/models/taipei_station.glb（SafePath building.glb，網格名稱與節點 ID 相同）
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "safepath_topology.json")
OUT = os.path.join(HERE, "taipei.json")

LEVEL_ID = {"GROUND": "G", "B1": "B1", "B2": "B2", "B3": "B3", "B4": "B4"}
LEVEL_NAME = {"G": "地面層", "B1": "地下連通層", "B2": "板南線大廳", "B3": "板南線月台／淡水信義線大廳", "B4": "淡水信義線月台"}
LEVEL_SHORT = {"G": "地面", "B1": "連通層", "B2": "板南線大廳", "B3": "板南線月台", "B4": "淡水信義線月台"}
VERT_TYPE = {"stair": "stairs", "escalator": "escalator", "elevator": "elevator"}
VERT_WIDTH = {"stairs": 3.0, "escalator": 2.0, "elevator": 1.6}
MARGIN = 12


def node_type(n):
    t, nid = n["type"], n["id"]
    if t == "exit" or (n["floor"] == "GROUND" and t == "node"):
        return "exit"
    if "PLATFORM" in nid:
        return "platform"
    if t in ("core", "area"):
        return "concourse"
    if t == "external_link":
        return "link"
    return "passage"   # passage / junction


def short_name(n):
    lab = (n.get("label") or n["id"]).split("（")[0].strip()
    return lab


def code_of(nid):
    for p in ("EXIT_", "JUNCTION_", "PASSAGE_", "AREA_", "LINK_", "GROUND_"):
        if nid.startswith(p):
            return nid[len(p):]
    return nid


def convert():
    T = json.load(open(SRC, encoding="utf-8"))
    src_nodes = {n["id"]: n for n in T["nodes"]}

    # ---- 通道 ----
    edges = []
    for e in T["edges"]:
        a, b = src_nodes[e["from"]], src_nodes[e["to"]]
        if e["type"] == "ground" and not (node_type(a) == "exit" and node_type(b) == "exit"):
            continue   # 街道／公園之間的地面動線不納入（疏散以抵達出口為完成）
        if e["status"] != "open":
            continue
        wa = min(a.get("size") or [6, 6]); wb = min(b.get("size") or [6, 6])
        edges.append({"id": e["id"], "a": e["from"], "b": e["to"], "type": "corridor",
                      "width": round(max(3.0, min(8.0, wa, wb)), 1), "length": float(e.get("modelDistance") or e["baseCost"])})
    for v in T["verticalConnections"]:
        if v["status"] != "open":
            continue
        t = VERT_TYPE[v["type"]]
        w = 2.5 if v["id"].startswith("ACCESS_") else VERT_WIDTH[t]
        edges.append({"id": v["id"], "a": v["from"], "b": v["to"], "type": t, "width": w,
                      "length": float(v.get("modelDistance") or v["baseCost"])})

    used = {x for e in edges for x in (e["a"], e["b"])}
    keep = [n for n in T["nodes"] if n["id"] in used and n["type"] not in ("street", "safe_area")]
    keep_ids = {n["id"] for n in keep}
    edges = [e for e in edges if e["a"] in keep_ids and e["b"] in keep_ids]

    xs = [n["position"][0] for n in keep]
    ys = [-n["position"][1] for n in keep]
    ox, oz = min(xs) - MARGIN, min(ys) - MARGIN
    width, height = round(max(xs) - ox + MARGIN, 1), round(max(ys) - oz + MARGIN, 1)

    nodes = []
    for n in keep:
        lv = LEVEL_ID[n["floor"]]
        size = n.get("size") or [6, 6]
        nodes.append({
            "id": n["id"], "code": code_of(n["id"]), "name": short_name(n), "label": n.get("label", ""),
            "x": round(n["position"][0] - ox, 2), "y": round(-n["position"][1] - oz, 2),
            "level": lv, "type": node_type(n), "kind": n["type"],
            "area": round(max(20.0, size[0] * size[1]), 1), "size": size,
        })

    floors = {f["id"]: f for f in T["floors"]}
    levels = []
    for fid in ("B4", "B3", "B2", "B1", "GROUND"):   # 由下往上
        lv = LEVEL_ID[fid]
        levels.append({"id": lv, "name": LEVEL_NAME[lv], "short": LEVEL_SHORT[lv], "elevation": floors[fid]["elevation"],
                       "model_group": fid})

    meta = {
        "map_id": "taipei-main-station",
        "name": "台北車站",
        "width": width, "height": height, "north_deg": 0,
        "levels": levels,
        "origin": [ox, oz],
        "model": {"url": "models/taipei_station.glb", "credit": "3D 模型與拓樸：SafePath（本組組員製作）"},
        "default_loc": "AREA_B3_BL_PLATFORM",
        "default_floor": "B1",
        "disclaimer": T["metadata"].get("disclaimer", ""),
        # 管制後台「情境預設」：送入融合模組的模擬感測資料
        "presets": {
            "fire": [["AREA_B2_CONCOURSE", "camera", {"fire_conf": 0.86, "smoke_conf": 0.7, "person_count": 60}],
                     ["AREA_B2_CONCOURSE", "smoke", {"obscuration": 9.5}], ["AREA_B2_CONCOURSE", "temp", {"celsius": 78}]],
            "false_alarm": [["AREA_B1_K_MALL", "smoke", {"obscuration": 12}]],
            "attack": [["AREA_B1_CORE", "camera", {"threat_conf": 0.92, "person_count": 120}]],
            "crowd": [["AREA_B3_BL_PLATFORM", "camera", {"person_count": 900}],
                      ["AREA_B1_CORE", "camera", {"person_count": 2500}],
                      ["JUNCTION_B2_WEST", "camera", {"person_count": 300}]],
        },
        "preset_names": {"fire": "板南線 B2 大廳火災", "false_alarm": "K 區地下街單一偵煙器誤報",
                         "attack": "B1 台鐵穿堂攻擊事件", "crowd": "尖峰人潮（月台／穿堂）"},
        # 疏散模擬情境
        "scenarios": {
            "fire_b2_concourse": {
                "name": "情境一：板南線 B2 大廳中央火災，60 秒後濃煙蔓延至大廳東側",
                "timeline": [[0, "AREA_B2_CONCOURSE", "danger", "fire"], [60, "JUNCTION_B2_EAST", "danger", "smoke"]],
                "fire": True, "agents": 500},
            "attack_b1_core": {
                "name": "情境二：B1 台鐵／高鐵穿堂核心發生隨機攻擊事件",
                "timeline": [[0, "AREA_B1_CORE", "danger", "threat"]],
                "fire": False, "agents": 500},
            "peak_exit_closed": {
                "name": "情境三：尖峰人潮，M1／M2 出口下方（Y 區東端）起火封閉",
                "timeline": [[0, "JUNCTION_B1_Y_R", "danger", "fire"]],
                "fire": True, "agents": 800},
        },
    }
    return {"meta": meta, "nodes": nodes, "edges": edges}


if __name__ == "__main__":
    data = convert()
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    lv = {}
    for n in data["nodes"]:
        lv[n["level"]] = lv.get(n["level"], 0) + 1
    print(f"已輸出 {OUT}：{len(data['nodes'])} 個節點、{len(data['edges'])} 條通道，各層 {lv}")
