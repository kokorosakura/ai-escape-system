"""
動態逃生路徑演算（Dijkstra, 1959）

作法：以「所有可用出口」為多重起點做反向 Dijkstra，一次求得每個節點到最近「安全」出口
的最小成本與下一步（next hop）。成本單位為「預估行走秒數」，並依即時狀態動態加權：

  cost(edge) = base_time × 人流擁擠係數 × 危險係數 + 危險固定懲罰
    base_time   : 長度 / 行進速度（樓梯較慢；電梯為固定等候+搭乘時間）
    人流擁擠係數 : 依 SFPE 速度-密度關係 v = k(1 − 0.266D) 換算（D 為人/m²）
    危險係數     : warning ×3 +30 秒；buffer（危險點相鄰區，煙霧/人群擴散緩衝）×1.5 +15 秒
    danger 節點  : 直接自路網剔除（絕不會被引導經過）
  出口負載懲罰 : 已被指派至該出口的人數 / 出口流率（人/秒），用於分散人流

此演算法在前端 web/js/graph.js 有完全相同的 JavaScript 版本，作為「邊緣端降級運算」使用。
"""
import heapq
import math

from . import station

DANGER, WARNING, BUFFER = "danger", "warning", "buffer"


def crowd_factor(d):
    """人流密度 (人/m²) -> 行走時間倍率。0.54 以下為自由流。"""
    if d is None or d <= 0.54:
        return 1.0
    ref = 1 - 0.266 * 0.54
    v = (1 - 0.266 * d) / ref
    return min(10.0, 1.0 / max(v, 0.1))


def node_levels(graph, hazards):
    """回傳每個節點的危險等級（含自動推算的緩衝區）。"""
    levels = {}
    for n, h in hazards.items():
        if h.get("level") in (DANGER, WARNING):
            levels[n] = h["level"]
    for n, lv in list(levels.items()):
        if lv == DANGER:
            for nb, _e in graph["adj"].get(n, []):
                if nb not in levels:
                    levels[nb] = BUFFER
    return levels


def build_graph(map_payload):
    nodes = {n["id"]: n for n in map_payload["nodes"]}
    adj = {nid: [] for nid in nodes}
    edges = {}
    for e in map_payload["edges"]:
        edges[e["id"]] = e
        adj[e["a"]].append((e["b"], e))
        adj[e["b"]].append((e["a"], e))
    levels = map_payload.get("meta", {}).get("levels") or DEFAULT_LEVELS
    return {"nodes": nodes, "edges": edges, "adj": adj, "params": map_payload["params"], "levels": levels}


DEFAULT_LEVELS = [{"id": "B2", "name": "月台層"}, {"id": "B1", "name": "大廳層"}, {"id": "G", "name": "地面"}]


def edge_cost(graph, e, a, b, state, levels, mode):
    p = graph["params"]
    t = e["type"]
    if mode == "accessible" and t in p["non_accessible"]:
        return None
    if t == "elevator" and (mode != "accessible" or not state.get("elevators_enabled", True)):
        # 依消防避難原則，一般民眾疏散不使用電梯；電梯僅保留給無障礙模式，且火災時停用
        return None
    if levels.get(a) == DANGER or levels.get(b) == DANGER:
        return None
    base = p["elevator_cost"] if t == "elevator" else e["length"] / p["speed"][t]
    dens = state.get("density", {})
    cf = crowd_factor(max(dens.get(a, 0) or 0, dens.get(b, 0) or 0))
    worst = WARNING if WARNING in (levels.get(a), levels.get(b)) else (
        BUFFER if BUFFER in (levels.get(a), levels.get(b)) else None)
    if worst == WARNING:
        return base * cf * 3 + 30
    if worst == BUFFER:
        return base * cf * 1.5 + 15
    return base * cf


def exit_capacity(graph, exit_id):
    """出口流率（人/秒）= Σ 連接邊寬度 × 單位寬度流率"""
    sf = graph["params"]["specific_flow"]
    return sum(e["width"] * sf[e["type"]] for _nb, e in graph["adj"][exit_id]) or 1.0


def solve(graph, state, mode="normal"):
    """反向多源 Dijkstra。回傳 (dist, next_hop, next_edge, target_kind)"""
    levels = node_levels(graph, state.get("hazards", {}))
    exit_load = state.get("exit_load", {})
    targets = [n for n, v in graph["nodes"].items() if v["type"] == "exit" and levels.get(n) != DANGER]
    kind = "exit"
    dist, nxt, nedge = _dijkstra(graph, state, levels, mode, targets, exit_load)
    if mode == "accessible":
        # 無障礙模式：若部分節點無法抵達任何出口（例如火災時電梯停用），改引導至緊急待援區
        refuges = [n for n, v in graph["nodes"].items() if v["type"] == "refuge" and levels.get(n) != DANGER]
        d2, n2, e2 = _dijkstra(graph, state, levels, mode, refuges, {})
        for n in graph["nodes"]:
            if n not in dist and n in d2:
                dist[n], nxt[n], nedge[n] = d2[n] + 10000, n2[n], e2[n]  # +10000 標記為待援
        kind = "exit+refuge"
    return dist, nxt, nedge, levels, kind


def _dijkstra(graph, state, levels, mode, targets, exit_load):
    dist, nxt, nedge, pq = {}, {}, {}, []
    for t in targets:
        pen = exit_load.get(t, 0) / exit_capacity(graph, t) if exit_load else 0.0
        dist[t] = pen
        nxt[t] = None
        nedge[t] = None
        heapq.heappush(pq, (pen, t))
    done = set()
    while pq:
        d, u = heapq.heappop(pq)
        if u in done:
            continue
        done.add(u)
        for v, e in graph["adj"][u]:
            c = edge_cost(graph, e, v, u, state, levels, mode)
            if c is None:
                continue
            nd = d + c
            if nd < dist.get(v, math.inf) - 1e-9:
                dist[v], nxt[v], nedge[v] = nd, u, e
                heapq.heappush(pq, (nd, v))
    return dist, nxt, nedge


def route_from(graph, state, start, mode="normal", solved=None):
    if start not in graph["nodes"]:
        raise KeyError(start)
    dist, nxt, nedge, levels, _kind = solved or solve(graph, state, mode)
    path, edges = [start], []
    start_in_danger = levels.get(start) == DANGER
    if start_in_danger:
        # 使用者就在危險區：選擇「離開危險區後」成本最低的相鄰節點
        best = None
        for nb, e in graph["adj"][start]:
            if nb not in dist:
                continue
            lvl_state = dict(levels)
            lvl_state[start] = None
            c = edge_cost(graph, e, start, nb, state, lvl_state, mode)
            if c is None:
                continue
            if best is None or c + dist[nb] < best[0]:
                best = (c + dist[nb], nb, e)
        if best is None:
            return _no_route(start, levels)
        total = best[0]
        path.append(best[1])
        edges.append(best[2])
        cur = best[1]
    else:
        if start not in dist:
            return _no_route(start, levels)
        total = dist[start]
        cur = start
    guard = 0
    while nxt.get(cur) is not None and guard < 500:
        edges.append(nedge[cur])
        cur = nxt[cur]
        path.append(cur)
        guard += 1
    target = graph["nodes"][cur]
    need_help = target["type"] == "refuge"
    distance = round(sum(e["length"] for e in edges), 1)
    return {
        "ok": True,
        "from": start,
        "target": cur,
        "target_name": target["name"],
        "target_type": target["type"],
        "need_assistance": need_help,
        "start_in_danger": start_in_danger,
        "path": path,
        "edges": [e["id"] for e in edges],
        "distance_m": distance,
        "eta_s": round(total - (10000 if need_help else 0), 1),
        "steps": instructions(graph, path, edges, levels),
        "mode": mode,
    }


def _no_route(start, levels):
    return {"ok": False, "from": start, "reason": "目前無可用安全路線，請就地尋找掩蔽並等待救援人員。",
            "path": [start], "edges": [], "steps": [], "level": levels.get(start)}


def bearing(a, b):
    """平面圖方位角（0=北/上，順時針）"""
    return (math.degrees(math.atan2(b["x"] - a["x"], -(b["y"] - a["y"]))) + 360) % 360


def instructions(graph, path, edges, levels):
    nodes = graph["nodes"]
    lv_list = graph.get("levels") or DEFAULT_LEVELS
    order = [l["id"] for l in lv_list]                       # 由下往上
    lv_name = {l["id"]: ("地面" if l["id"] == "G" else l["name"]) for l in lv_list}
    steps, prev_b = [], None
    for i, e in enumerate(edges):
        a, b = nodes[path[i]], nodes[path[i + 1]]
        br = bearing(a, b)
        t = e["type"]
        if t in ("stairs", "escalator", "elevator") and a["level"] != b["level"]:
            up = order.index(b["level"]) > order.index(a["level"])
            verb = {"stairs": "走樓梯", "escalator": "走電扶梯（停止時當樓梯使用）", "elevator": "搭乘電梯"}[t]
            dest = b["name"] if b["type"] == "exit" else lv_name.get(b["level"], b["level"])
            text = f"{verb}{'上' if up else '下'}至{dest}"
            turn = "up" if up else "down"
        elif t in ("stairs", "escalator", "elevator"):
            turn, text = "straight", f"經樓梯前往{b['name']}"
        else:
            if prev_b is None:
                turn, text = "straight", f"往{b['name']}方向前進"
            else:
                diff = (br - prev_b + 540) % 360 - 180
                if abs(diff) < 35:
                    turn, text = "straight", f"直行至{b['name']}"
                elif abs(diff) < 65:
                    turn = "slight_right" if diff > 0 else "slight_left"
                    text = f"稍向{'右' if diff > 0 else '左'}前進至{b['name']}"
                elif diff > 0:
                    turn, text = "right", f"右轉，前往{b['name']}"
                else:
                    turn, text = "left", f"左轉，前往{b['name']}"
        warn = levels.get(b["id"]) in (WARNING, BUFFER)
        steps.append({
            "from": a["id"], "to": b["id"], "edge": e["id"], "type": t,
            "bearing": round(br, 1), "turn": turn,
            "distance_m": e["length"], "text": text + f"（約 {round(e['length'])} 公尺）",
            "caution": warn,
        })
        prev_b = br
    return steps
