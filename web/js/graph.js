/*
 * 動態逃生路徑演算（JavaScript 版）
 * 與 server/routing.py 為相同演算法，用於「邊緣端降級運算」：
 * 當核心伺服器無法連線時，手機以最後一次取得的地圖與危險狀態在本機計算路線。
 */
(function (root) {
  const DANGER = "danger", WARNING = "warning", BUFFER = "buffer";

  function crowdFactor(d) {
    if (d == null || d <= 0.54) return 1.0;
    const ref = 1 - 0.266 * 0.54;
    const v = (1 - 0.266 * d) / ref;
    return Math.min(10.0, 1.0 / Math.max(v, 0.1));
  }

  function buildGraph(map) {
    const nodes = {}, adj = {}, edges = {};
    map.nodes.forEach(n => { nodes[n.id] = n; adj[n.id] = []; });
    map.edges.forEach(e => {
      edges[e.id] = e;
      adj[e.a].push([e.b, e]);
      adj[e.b].push([e.a, e]);
    });
    return { nodes, adj, edges, params: map.params, levels: (map.meta && map.meta.levels) || null };
  }

  function nodeLevels(g, hazards) {
    const lv = {};
    Object.entries(hazards || {}).forEach(([n, h]) => {
      if (h && (h.level === DANGER || h.level === WARNING)) lv[n] = h.level;
    });
    Object.entries({ ...lv }).forEach(([n, l]) => {
      if (l === DANGER) (g.adj[n] || []).forEach(([nb]) => { if (!(nb in lv)) lv[nb] = BUFFER; });
    });
    return lv;
  }

  function edgeCost(g, e, a, b, state, levels, mode) {
    const p = g.params, t = e.type;
    if (mode === "accessible" && p.non_accessible.includes(t)) return null;
    if (t === "elevator" && (mode !== "accessible" || state.elevators_enabled === false)) return null;
    if (levels[a] === DANGER || levels[b] === DANGER) return null;
    const base = t === "elevator" ? p.elevator_cost : e.length / p.speed[t];
    const dens = state.density || {};
    const cf = crowdFactor(Math.max(dens[a] || 0, dens[b] || 0));
    const la = levels[a], lb = levels[b];
    if (la === WARNING || lb === WARNING) return base * cf * 3 + 30;
    if (la === BUFFER || lb === BUFFER) return base * cf * 1.5 + 15;
    return base * cf;
  }

  function exitCapacity(g, id) {
    const sf = g.params.specific_flow;
    let s = 0;
    g.adj[id].forEach(([, e]) => { s += e.width * sf[e.type]; });
    return s || 1;
  }

  // 簡易二元堆積
  // 與 Python heapq 相同：成本相同時以節點 ID 字串排序，確保兩邊選到同一個出口
  const lt = (x, y) => x[0] < y[0] || (x[0] === y[0] && x[1] < y[1]);
  class Heap {
    constructor() { this.a = []; }
    push(x) { const a = this.a; a.push(x); let i = a.length - 1;
      while (i > 0) { const p = (i - 1) >> 1; if (!lt(a[i], a[p])) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
    pop() { const a = this.a; const top = a[0]; const last = a.pop();
      if (a.length) { a[0] = last; let i = 0;
        for (;;) { const l = 2 * i + 1, r = l + 1; let m = i;
          if (l < a.length && lt(a[l], a[m])) m = l;
          if (r < a.length && lt(a[r], a[m])) m = r;
          if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } }
      return top; }
    get size() { return this.a.length; }
  }

  function dijkstra(g, state, levels, mode, targets, exitLoad) {
    const dist = {}, nxt = {}, nedge = {}, pq = new Heap(), done = new Set();
    targets.forEach(t => {
      const pen = exitLoad ? (exitLoad[t] || 0) / exitCapacity(g, t) : 0;
      dist[t] = pen; nxt[t] = null; nedge[t] = null; pq.push([pen, t]);
    });
    while (pq.size) {
      const [d, u] = pq.pop();
      if (done.has(u)) continue;
      done.add(u);
      g.adj[u].forEach(([v, e]) => {
        const c = edgeCost(g, e, v, u, state, levels, mode);
        if (c == null) return;
        const nd = d + c;
        if (!(v in dist) || nd < dist[v] - 1e-9) { dist[v] = nd; nxt[v] = u; nedge[v] = e; pq.push([nd, v]); }
      });
    }
    return { dist, nxt, nedge };
  }

  function solve(g, state, mode) {
    const levels = nodeLevels(g, state.hazards);
    const targets = Object.values(g.nodes).filter(n => n.type === "exit" && levels[n.id] !== DANGER).map(n => n.id);
    const r = dijkstra(g, state, levels, mode, targets, state.exit_load || {});
    if (mode === "accessible") {
      const refuges = Object.values(g.nodes).filter(n => n.type === "refuge" && levels[n.id] !== DANGER).map(n => n.id);
      const r2 = dijkstra(g, state, levels, mode, refuges, {});
      Object.keys(g.nodes).forEach(n => {
        if (!(n in r.dist) && n in r2.dist) { r.dist[n] = r2.dist[n] + 10000; r.nxt[n] = r2.nxt[n]; r.nedge[n] = r2.nedge[n]; }
      });
    }
    r.levels = levels;
    return r;
  }

  function bearing(a, b) {
    return ((Math.atan2(b.x - a.x, -(b.y - a.y)) * 180 / Math.PI) + 360) % 360;
  }

  const DEFAULT_LEVELS = [{ id: "B2", name: "月台層" }, { id: "B1", name: "大廳層" }, { id: "G", name: "地面" }];

  function instructions(g, path, edges, levels) {
    const lvList = g.levels || DEFAULT_LEVELS;
    const order = lvList.map(l => l.id);   // 由下往上
    const lvName = {}; lvList.forEach(l => { lvName[l.id] = l.id === "G" ? "地面" : l.name; });
    const steps = []; let prev = null;
    edges.forEach((e, i) => {
      const a = g.nodes[path[i]], b = g.nodes[path[i + 1]];
      const br = bearing(a, b); let turn, text;
      const vertical = ["stairs", "escalator", "elevator"].includes(e.type);
      if (vertical && a.level !== b.level) {
        const up = order.indexOf(b.level) > order.indexOf(a.level);
        const verb = { stairs: "走樓梯", escalator: "走電扶梯（停止時當樓梯使用）", elevator: "搭乘電梯" }[e.type];
        const dest = b.type === "exit" ? b.name : (lvName[b.level] || b.level);
        text = `${verb}${up ? "上" : "下"}至${dest}`; turn = up ? "up" : "down";
      } else if (vertical) {
        turn = "straight"; text = `經樓梯前往${b.name}`;
      } else if (prev == null) { turn = "straight"; text = `往${b.name}方向前進`; }
      else {
        const diff = ((br - prev + 540) % 360) - 180;
        if (Math.abs(diff) < 35) { turn = "straight"; text = `直行至${b.name}`; }
        else if (Math.abs(diff) < 65) { turn = diff > 0 ? "slight_right" : "slight_left"; text = `稍向${diff > 0 ? "右" : "左"}前進至${b.name}`; }
        else if (diff > 0) { turn = "right"; text = `右轉，前往${b.name}`; }
        else { turn = "left"; text = `左轉，前往${b.name}`; }
      }
      steps.push({ from: a.id, to: b.id, edge: e.id, type: e.type, bearing: Math.round(br * 10) / 10, turn,
        distance_m: e.length, text: `${text}（約 ${Math.round(e.length)} 公尺）`,
        caution: [WARNING, BUFFER].includes(levels[b.id]) });
      prev = br;
    });
    return steps;
  }

  function routeFrom(g, state, start, mode, solved) {
    const s = solved || solve(g, state, mode);
    const { dist, nxt, nedge, levels } = s;
    const path = [start], edges = [];
    let total, cur;
    const inDanger = levels[start] === DANGER;
    if (inDanger) {
      let best = null;
      g.adj[start].forEach(([nb, e]) => {
        if (!(nb in dist)) return;
        const lv = { ...levels, [start]: null };
        const c = edgeCost(g, e, start, nb, state, lv, mode);
        if (c == null) return;
        if (!best || c + dist[nb] < best[0]) best = [c + dist[nb], nb, e];
      });
      if (!best) return noRoute(start, levels);
      total = best[0]; path.push(best[1]); edges.push(best[2]); cur = best[1];
    } else {
      if (!(start in dist)) return noRoute(start, levels);
      total = dist[start]; cur = start;
    }
    let guard = 0;
    while (nxt[cur] != null && guard++ < 500) { edges.push(nedge[cur]); cur = nxt[cur]; path.push(cur); }
    const tgt = g.nodes[cur], needHelp = tgt.type === "refuge";
    return {
      ok: true, from: start, target: cur, target_name: tgt.name, target_type: tgt.type,
      need_assistance: needHelp, start_in_danger: inDanger, path, edges: edges.map(e => e.id),
      distance_m: Math.round(edges.reduce((s, e) => s + e.length, 0) * 10) / 10,
      eta_s: Math.round((total - (needHelp ? 10000 : 0)) * 10) / 10,
      steps: instructions(g, path, edges, levels), mode,
    };
  }

  function noRoute(start, levels) {
    return { ok: false, from: start, reason: "目前無可用安全路線，請就地尋找掩蔽並等待救援人員。",
      path: [start], edges: [], steps: [], level: levels[start] };
  }

  const api = { crowdFactor, buildGraph, nodeLevels, solve, routeFrom, bearing, DANGER, WARNING, BUFFER };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.EscapeGraph = api;
})(this);
