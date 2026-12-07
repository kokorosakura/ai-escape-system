"""
疏散模擬實驗：比較「傳統靜態逃生指引」與「AI 智能運算動態指引」

代理人（agent）模型，時間步長 0.5 秒：
- 行走速度依通道類型（SFPE 自由流速度）並隨該通道人流密度下降（v = k(1 − 0.266D)）
- 每條通道入口依「寬度 × 單位寬度流率」限制每秒可進入人數（瓶頸排隊）
- 傳統組：依固定逃生標示走「距離最近的出口」，不知道危險位置；走到危險點旁才發現，
          需停頓 HESITATE_S 秒（尋路延遲）後改走其他路線；不使用電梯。
- 動態組：每 REPLAN_S 秒依即時危險區、人流密度與出口負載重新規劃（與線上系統相同的演算法）。
指標：全員疏散時間、平均/P90 疏散時間、暴露於煙霧/危險緩衝區的人·秒、各出口使用人數、最大節點密度。
"""
import math
import random

from . import station
from .routing import build_graph, solve, crowd_factor, DANGER, BUFFER, WARNING, node_levels

DT = 0.5
HESITATE_S = 8.0
REPLAN_S = 2.0
MAX_T = 900.0

SCENARIOS = {
    "fire_paid_concourse": {
        "name": "情境一：付費區東側火災（電扶梯口），60 秒後濃煙蔓延至月台中央",
        "timeline": [(0, "D3", DANGER, "fire"), (60, "P3", DANGER, "smoke")],
        "fire": True, "agents": 400,
    },
    "attack_concourse": {
        "name": "情境二：大廳中央發生隨機攻擊事件",
        "timeline": [(0, "C3", DANGER, "threat")],
        "fire": False, "agents": 400,
    },
    "peak_exit_closed": {
        "name": "情境三：尖峰人潮，出口1 樓梯口起火封閉",
        "timeline": [(0, "E1", DANGER, "fire")],
        "fire": True, "agents": 700,
    },
}


def scenarios_for(mp):
    """場域資料有定義模擬情境（台北車站）就用場域的，否則用示範站的 SCENARIOS"""
    sc = mp.get("meta", {}).get("scenarios")
    if not sc:
        return SCENARIOS
    return {k: dict(v, timeline=[tuple(x) for x in v["timeline"]]) for k, v in sc.items()}


def _map_for(scenario, mp):
    if mp is not None:
        return mp
    return station.map_payload("demo") if scenario in SCENARIOS else station.map_payload()


def _spawn(graph, n, rng):
    plat = [k for k, v in graph["nodes"].items() if v["type"] == "platform"]
    conc = [k for k, v in graph["nodes"].items() if v["type"] in ("concourse", "gate", "passage")]
    out = []
    for i in range(n):
        out.append(rng.choice(plat) if rng.random() < 0.6 else rng.choice(conc))
    return out


class Agent:
    __slots__ = ("id", "node", "edge", "to", "prog", "done_t", "wait_until", "known", "exposure",
                 "smoked", "target")

    def __init__(self, i, node):
        self.id, self.node, self.edge, self.to, self.prog = i, node, None, None, 0.0
        self.done_t, self.wait_until, self.known = None, 0.0, set()
        self.exposure, self.smoked, self.target = 0.0, False, None


def run(scenario="fire_paid_concourse", policy="dynamic", agents=None, seed=7, record=False, mp=None):
    mp = _map_for(scenario, mp)
    sc = scenarios_for(mp)[scenario]
    g = build_graph(mp)
    rng = random.Random(seed)
    n = agents or sc["agents"]
    starts = _spawn(g, n, rng)
    A = [Agent(i, s) for i, s in enumerate(starts)]
    hazards = {}
    timeline = sorted(sc["timeline"])
    tokens = {}  # (edge_id, from) -> 可進入人數額度
    on_edge = {}  # edge_id -> count
    static_cache = {}
    dyn_solved, last_plan = None, -1e9
    frames, exit_use = [], {}
    max_density, t = 0.0, 0.0
    elevators_ok_dynamic = not sc["fire"]

    def static_solution(known):
        key = frozenset(known)
        if key not in static_cache:
            st = {"hazards": {k: {"level": DANGER} for k in known}, "density": {},
                  "elevators_enabled": False}
            # 傳統組只知道固定逃生標示：不考慮人流，走預估時間最短（最近）的出口
            static_cache[key] = solve(g, st, "normal")
        return static_cache[key]

    while t < MAX_T:
        while timeline and timeline[0][0] <= t:
            _, node, lv, ty = timeline.pop(0)
            hazards[node] = {"level": lv, "type": ty}
        levels = node_levels(g, hazards)

        # 節點密度（人/m²）
        at_node = {}
        for a in A:
            if a.done_t is None and a.edge is None:
                at_node[a.node] = at_node.get(a.node, 0) + 1
        density = {k: at_node.get(k, 0) / g["nodes"][k]["area"] for k in g["nodes"]}
        max_density = max(max_density, max(density.values()))

        if policy == "dynamic" and t - last_plan >= REPLAN_S:
            load = {}
            for a in A:
                if a.done_t is None and a.target:
                    load[a.target] = load.get(a.target, 0) + 1
            st = {"hazards": hazards, "density": density, "elevators_enabled": elevators_ok_dynamic,
                  "exit_load": load}
            dyn_solved = solve(g, st, "normal")
            last_plan = t

        # 通道流率額度
        for eid, e in g["edges"].items():
            cap = e["width"] * g["params"]["specific_flow"][e["type"]]
            for side in (e["a"], e["b"]):
                k = (eid, side)
                tokens[k] = min(max(cap, 1.0), tokens.get(k, 0.0) + cap * DT)

        remaining = 0
        order = list(A)
        rng.shuffle(order)
        for a in order:
            if a.done_t is not None:
                continue
            remaining += 1
            # 暴露量
            cur_nodes = (a.node,) if a.edge is None else (a.node, a.to)
            if any(levels.get(x) in (BUFFER, WARNING, DANGER) for x in cur_nodes):
                a.exposure += DT
                a.smoked = True
            if a.edge is not None:
                e = g["edges"][a.edge]
                ed = on_edge.get(a.edge, 0) / max(e["length"] * e["width"], 1.0)
                if e["type"] == "elevator":
                    sp = e["length"] / g["params"]["elevator_cost"]
                else:
                    sp = g["params"]["speed"][e["type"]] / crowd_factor(ed)
                a.prog += sp * DT
                if a.prog >= e["length"]:
                    on_edge[a.edge] -= 1
                    a.node, a.edge, a.to, a.prog = a.to, None, None, 0.0
                    if g["nodes"][a.node]["type"] == "exit":
                        a.done_t = t
                        exit_use[a.node] = exit_use.get(a.node, 0) + 1
                continue
            if t < a.wait_until:
                continue
            # 在節點上：決定下一步
            if policy == "dynamic":
                dist, nxt, nedge, _lv, _k = dyn_solved
                nx, ne = _next_step(g, a.node, dist, nxt, nedge, levels, hazards, elevators_ok_dynamic)
                a.target = _target_of(nxt, a.node, nx)
            else:
                dist, nxt, nedge, _lv, _k = static_solution(a.known)
                nx, ne = _next_step(g, a.node, dist, nxt, nedge, {k: DANGER for k in a.known}, {}, False)
                if nx is not None and levels.get(nx) == DANGER:
                    # 走到危險點旁才發現 → 停頓（尋路延遲）後改道
                    a.known.add(nx)
                    a.wait_until = t + HESITATE_S
                    continue
            if nx is None:
                continue
            k = (ne["id"], a.node)
            if tokens.get(k, 0) >= 1.0:
                tokens[k] -= 1.0
                a.edge, a.to, a.prog = ne["id"], nx, 0.0
                on_edge[a.edge] = on_edge.get(a.edge, 0) + 1

        if record and (abs(t - round(t)) < 1e-9):
            frames.append([_pos(g, a) for a in A])
        if remaining == 0:
            break
        t += DT

    times = sorted(a.done_t for a in A if a.done_t is not None)
    ev = len(times)
    res = {
        "scenario": scenario, "scenario_name": sc["name"], "policy": policy, "agents": n, "seed": seed,
        "evacuated": ev, "not_evacuated": n - ev,
        "total_time_s": round(times[-1], 1) if times else None,
        "mean_time_s": round(sum(times) / ev, 1) if ev else None,
        "p90_time_s": round(times[int(0.9 * (ev - 1))], 1) if ev else None,
        "exposure_person_s": round(sum(a.exposure for a in A), 1),
        "exposed_people": sum(1 for a in A if a.smoked),
        "exit_use": exit_use,
        "max_density": round(max_density, 2),
    }
    if record:
        res["frames"] = frames
        res["timeline"] = sc["timeline"]
    return res


def _target_of(nxt, start, first):
    cur, guard = first, 0
    if cur is None:
        return None
    while nxt.get(cur) is not None and guard < 200:
        cur = nxt[cur]
        guard += 1
    return cur


def _next_step(g, node, dist, nxt, nedge, levels, hazards, elev_ok):
    if node in dist and nxt.get(node) is not None and levels.get(node) != DANGER:
        return nxt[node], nedge[node]
    # 身處危險點或不在解中：選擇可行且總成本最低的鄰居
    best = None
    for nb, e in g["adj"][node]:
        if nb not in dist or levels.get(nb) == DANGER:
            continue
        if e["type"] == "elevator" and not elev_ok:
            continue
        c = e["length"] + dist[nb]
        if best is None or c < best[0]:
            best = (c, nb, e)
    return (best[1], best[2]) if best else (None, None)


def _pos(g, a):
    if a.done_t is not None:
        return None
    n = g["nodes"][a.node]
    if a.edge is None:
        # 加一點抖動，避免動畫中重疊成一點
        j = (a.id * 7919) % 100 / 100.0
        return [round(n["x"] + (j - 0.5) * 6, 1), round(n["y"] + (((a.id * 104729) % 100) / 100.0 - 0.5) * 6, 1)]
    m = g["nodes"][a.to]
    e = g["edges"][a.edge]
    r = min(1.0, a.prog / max(e["length"], 0.1))
    return [round(n["x"] + (m["x"] - n["x"]) * r, 1), round(n["y"] + (m["y"] - n["y"]) * r, 1)]


def compare(scenario, agents=None, seeds=(1, 2, 3, 4, 5), mp=None):
    """多次亂數種子重複實驗，回傳兩組平均值"""
    mp = _map_for(scenario, mp)
    scs = scenarios_for(mp)
    out = {}
    for pol in ("traditional", "dynamic"):
        rs = [run(scenario, pol, agents, s, mp=mp) for s in seeds]
        keys = ["total_time_s", "mean_time_s", "p90_time_s", "exposure_person_s", "exposed_people",
                "not_evacuated", "max_density"]
        out[pol] = {k: round(sum((r[k] or 0) for r in rs) / len(rs), 1) for k in keys}
        eu = {}
        for r in rs:
            for k, v in r["exit_use"].items():
                eu[k] = eu.get(k, 0) + v / len(rs)
        out[pol]["exit_use"] = {k: round(v) for k, v in sorted(eu.items())}
    return {"scenario": scenario, "scenario_name": scs[scenario]["name"], "seeds": list(seeds),
            "agents": agents or scs[scenario]["agents"], "result": out}
