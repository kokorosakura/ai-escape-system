/*
 * 疏散模擬實驗（JavaScript 版，於瀏覽器內執行）
 * 與 server/simulation.py 為相同模型：雲端版（Cloudflare Workers）單次運算時間有限，
 * 因此模擬改在使用者的瀏覽器計算；本機版也共用此檔，兩邊行為一致。
 *
 * 代理人（agent）模型，時間步長 0.5 秒：
 * - 行走速度依通道類型（SFPE 自由流速度）並隨該通道人流密度下降（v = k(1 − 0.266D)）
 * - 每條通道入口依「寬度 × 單位寬度流率」限制每秒可進入人數（瓶頸排隊）
 * - 傳統組：依固定逃生標示走最近出口，走到危險點旁才發現，停頓 HESITATE_S 秒後改道；不使用電梯
 * - 動態組：每 REPLAN_S 秒依即時危險區、人流密度與出口負載重新規劃（與線上系統相同的演算法）
 */
(function (root) {
  const G = root.EscapeGraph;
  const { DANGER, WARNING, BUFFER } = G;
  const DT = 0.5, HESITATE_S = 8.0, REPLAN_S = 2.0, MAX_T = 900.0;

  const SCENARIOS = {
    fire_paid_concourse: {
      name: "情境一：付費區東側火災（電扶梯口），60 秒後濃煙蔓延至月台中央",
      timeline: [[0, "D3", DANGER, "fire"], [60, "P3", DANGER, "smoke"]], fire: true, agents: 400,
    },
    attack_concourse: {
      name: "情境二：大廳中央發生隨機攻擊事件",
      timeline: [[0, "C3", DANGER, "threat"]], fire: false, agents: 400,
    },
    peak_exit_closed: {
      name: "情境三：尖峰人潮，出口1 樓梯口起火封閉",
      timeline: [[0, "E1", DANGER, "fire"]], fire: true, agents: 700,
    },
  };

  // 場域資料有定義模擬情境（台北車站）就用場域的，否則用示範站的
  function scenariosFor(map) { return (map && map.meta && map.meta.scenarios) || SCENARIOS; }

  // 可重現的亂數（mulberry32）
  function rngOf(seed) {
    let a = (seed >>> 0) || 1;
    const random = () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
      random,
      choice: arr => arr[Math.floor(random() * arr.length)],
      shuffle(arr) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } },
    };
  }

  function nextStep(g, node, s, levels, elevOk) {
    const { dist, nxt, nedge } = s;
    if (node in dist && nxt[node] != null && levels[node] !== DANGER) return [nxt[node], nedge[node]];
    // 身處危險點或不在解中：選擇可行且總成本最低的鄰居
    let best = null;
    g.adj[node].forEach(([nb, e]) => {
      if (!(nb in dist) || levels[nb] === DANGER) return;
      if (e.type === "elevator" && !elevOk) return;
      const c = e.length + dist[nb];
      if (!best || c < best[0]) best = [c, nb, e];
    });
    return best ? [best[1], best[2]] : [null, null];
  }

  function targetOf(nxt, first) {
    let cur = first, guard = 0;
    if (cur == null) return null;
    while (nxt[cur] != null && guard++ < 200) cur = nxt[cur];
    return cur;
  }

  const r1 = v => Math.round(v * 10) / 10;

  function pos(g, a) {
    if (a.done_t != null) return null;
    const n = g.nodes[a.node];
    if (a.edge == null) {
      // 加一點抖動，避免動畫中重疊成一點
      const j = (a.id * 7919) % 100 / 100, k = (a.id * 104729) % 100 / 100;
      return [r1(n.x + (j - 0.5) * 6), r1(n.y + (k - 0.5) * 6)];
    }
    const m = g.nodes[a.to], e = g.edges[a.edge];
    const r = Math.min(1, a.prog / Math.max(e.length, 0.1));
    return [r1(n.x + (m.x - n.x) * r), r1(n.y + (m.y - n.y) * r)];
  }

  function run(map, scenario, policy, agents, seed, record) {
    const sc = scenariosFor(map)[scenario];
    const g = G.buildGraph(map);
    const rng = rngOf(seed == null ? 7 : seed);
    const n = agents || sc.agents;
    const plat = Object.values(g.nodes).filter(v => v.type === "platform").map(v => v.id);
    const conc = Object.values(g.nodes).filter(v => ["concourse", "gate", "passage"].includes(v.type)).map(v => v.id);
    const A = [];
    for (let i = 0; i < n; i++) {
      const start = rng.random() < 0.6 ? rng.choice(plat) : rng.choice(conc);
      A.push({ id: i, node: start, edge: null, to: null, prog: 0, done_t: null, wait_until: 0, known: new Set(), exposure: 0, smoked: false, target: null });
    }
    const hazards = {};
    const timeline = sc.timeline.slice().sort((x, y) => x[0] - y[0]);
    const tokens = {}, onEdge = {}, staticCache = {};
    let dynSolved = null, lastPlan = -1e9;
    const frames = [], exitUse = {};
    let maxDensity = 0, t = 0;
    const elevOkDynamic = !sc.fire;
    const edges = Object.values(g.edges);
    const sf = g.params.specific_flow;

    function staticSolution(known) {
      const key = [...known].sort().join(",");
      if (!staticCache[key]) {
        const hz = {}; known.forEach(k => { hz[k] = { level: DANGER }; });
        // 傳統組只知道固定逃生標示：不考慮人流，走預估時間最短（最近）的出口
        staticCache[key] = G.solve(g, { hazards: hz, density: {}, elevators_enabled: false }, "normal");
      }
      return staticCache[key];
    }

    while (t < MAX_T) {
      while (timeline.length && timeline[0][0] <= t) {
        const [, node, lv, ty] = timeline.shift();
        hazards[node] = { level: lv, type: ty };
      }
      const levels = G.nodeLevels(g, hazards);

      // 節點密度（人/m²）
      const atNode = {};
      A.forEach(a => { if (a.done_t == null && a.edge == null) atNode[a.node] = (atNode[a.node] || 0) + 1; });
      const density = {};
      Object.keys(g.nodes).forEach(k => { density[k] = (atNode[k] || 0) / g.nodes[k].area; maxDensity = Math.max(maxDensity, density[k]); });

      if (policy === "dynamic" && t - lastPlan >= REPLAN_S) {
        const load = {};
        A.forEach(a => { if (a.done_t == null && a.target) load[a.target] = (load[a.target] || 0) + 1; });
        dynSolved = G.solve(g, { hazards, density, elevators_enabled: elevOkDynamic, exit_load: load }, "normal");
        lastPlan = t;
      }

      // 通道流率額度
      edges.forEach(e => {
        const cap = e.width * sf[e.type];
        [e.a, e.b].forEach(side => {
          const k = e.id + "|" + side;
          tokens[k] = Math.min(Math.max(cap, 1), (tokens[k] || 0) + cap * DT);
        });
      });

      let remaining = 0;
      const order = A.slice();
      rng.shuffle(order);
      for (const a of order) {
        if (a.done_t != null) continue;
        remaining++;
        const cur = a.edge == null ? [a.node] : [a.node, a.to];
        if (cur.some(x => [BUFFER, WARNING, DANGER].includes(levels[x]))) { a.exposure += DT; a.smoked = true; }
        if (a.edge != null) {
          const e = g.edges[a.edge];
          const ed = (onEdge[a.edge] || 0) / Math.max(e.length * e.width, 1);
          const sp = e.type === "elevator" ? e.length / g.params.elevator_cost : g.params.speed[e.type] / G.crowdFactor(ed);
          a.prog += sp * DT;
          if (a.prog >= e.length) {
            onEdge[a.edge]--;
            a.node = a.to; a.edge = null; a.to = null; a.prog = 0;
            if (g.nodes[a.node].type === "exit") { a.done_t = t; exitUse[a.node] = (exitUse[a.node] || 0) + 1; }
          }
          continue;
        }
        if (t < a.wait_until) continue;
        let nx, ne;
        if (policy === "dynamic") {
          [nx, ne] = nextStep(g, a.node, dynSolved, levels, elevOkDynamic);
          a.target = targetOf(dynSolved.nxt, nx);
        } else {
          const known = {}; a.known.forEach(k => { known[k] = DANGER; });
          [nx, ne] = nextStep(g, a.node, staticSolution(a.known), known, false);
          if (nx != null && levels[nx] === DANGER) {
            // 走到危險點旁才發現 → 停頓（尋路延遲）後改道
            a.known.add(nx); a.wait_until = t + HESITATE_S;
            continue;
          }
        }
        if (nx == null) continue;
        const k = ne.id + "|" + a.node;
        if ((tokens[k] || 0) >= 1) {
          tokens[k] -= 1;
          a.edge = ne.id; a.to = nx; a.prog = 0;
          onEdge[a.edge] = (onEdge[a.edge] || 0) + 1;
        }
      }
      if (record && Math.abs(t - Math.round(t)) < 1e-9) frames.push(A.map(a => pos(g, a)));
      if (remaining === 0) break;
      t += DT;
    }

    const times = A.filter(a => a.done_t != null).map(a => a.done_t).sort((x, y) => x - y);
    const ev = times.length;
    const res = {
      scenario, scenario_name: sc.name, policy, agents: n, seed,
      evacuated: ev, not_evacuated: n - ev,
      total_time_s: ev ? r1(times[ev - 1]) : null,
      mean_time_s: ev ? r1(times.reduce((s, x) => s + x, 0) / ev) : null,
      p90_time_s: ev ? r1(times[Math.floor(0.9 * (ev - 1))]) : null,
      exposure_person_s: r1(A.reduce((s, a) => s + a.exposure, 0)),
      exposed_people: A.filter(a => a.smoked).length,
      exit_use: exitUse,
      max_density: Math.round(maxDensity * 100) / 100,
    };
    if (record) { res.frames = frames; res.timeline = sc.timeline; }
    return res;
  }

  function compare(map, scenario, agents, seeds = [1, 2, 3, 4, 5]) {
    const out = {};
    const keys = ["total_time_s", "mean_time_s", "p90_time_s", "exposure_person_s", "exposed_people", "not_evacuated", "max_density"];
    ["traditional", "dynamic"].forEach(pol => {
      const rs = seeds.map(s => run(map, scenario, pol, agents, s, false));
      out[pol] = {};
      keys.forEach(k => { out[pol][k] = r1(rs.reduce((s, r) => s + (r[k] || 0), 0) / rs.length); });
      const eu = {};
      rs.forEach(r => Object.entries(r.exit_use).forEach(([k, v]) => { eu[k] = (eu[k] || 0) + v / rs.length; }));
      out[pol].exit_use = {};
      Object.keys(eu).sort().forEach(k => { out[pol].exit_use[k] = Math.round(eu[k]); });
    });
    const scs = scenariosFor(map);
    return { scenario, scenario_name: scs[scenario].name, seeds, agents: agents || scs[scenario].agents, result: out };
  }

  const api = { SCENARIOS, scenariosFor, run, compare };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.EscapeSim = api;
})(this);
