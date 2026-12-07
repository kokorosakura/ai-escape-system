/* 疏散模擬實驗播放與統計 */
(() => {
  const $ = id => document.getElementById(id);
  let map, graph, timer = null, vT = null, vD = null;
  const METRICS = [
    ["total_time_s", "全員疏散時間（秒）"], ["mean_time_s", "平均疏散時間（秒）"], ["p90_time_s", "P90 疏散時間（秒）"],
    ["exposure_person_s", "煙霧/危險緩衝區暴露（人·秒）"], ["exposed_people", "曾進入緩衝區人數"],
    ["max_density", "最大節點密度（人/m²）"], ["not_evacuated", "未能疏散人數"],
  ];
  const COL_T = 0x475569, COL_D = 0x16a34a;

  // 模擬在瀏覽器內執行（js/simulation.js）；先讓出一個畫面讓「模擬中…」顯示出來
  const nextFrame = () => new Promise(r => setTimeout(r, 30));
  async function simulate(body) {
    await nextFrame();
    const sc = body.scenario, n = Math.min(body.agents || EscapeSim.scenariosFor(map)[sc].agents, 1500);
    if (body.compare) return EscapeSim.compare(map, sc, n);
    const seed = body.seed == null ? 7 : body.seed;
    return { traditional: EscapeSim.run(map, sc, "traditional", n, seed, true), dynamic: EscapeSim.run(map, sc, "dynamic", n, seed, true) };
  }

  function hazardsAt(timeline, t) {
    const hz = {};
    timeline.forEach(([t0, node, level, type]) => { if (t0 <= t) hz[node] = { level, type }; });
    return hz;
  }

  function play(res) {
    clearInterval(timer);
    const T = res.traditional, D = res.dynamic;
    const n = Math.max(T.frames.length, D.frames.length);
    const panes = [[vT, T, $("remT"), COL_T], [vD, D, $("remD"), COL_D]];
    let hzKey = null, f = 0;
    const tick = () => {
      const hz = hazardsAt(T.timeline, f);
      const key = JSON.stringify(hz);
      if (key !== hzKey) {
        hzKey = key;
        const levels = EscapeGraph.nodeLevels(graph, hz);
        panes.forEach(([v]) => v.update({ state: { hazards: hz }, levels, labels: false }));
      }
      panes.forEach(([v, R, rem, col]) => {
        const done = f >= R.frames.length;
        const fr = done ? [] : R.frames[f];
        v.setAgents(done ? R.frames[0].map(() => null) : fr, col);
        const alive = done ? 0 : fr.filter(Boolean).length;
        rem.textContent = alive ? `場內 ${alive} 人` : `✓ 全員撤離（${R.frames.length} s）`;
      });
      $("clock").textContent = `t = ${f} s`;
      f++;
      if (f > n) clearInterval(timer);
    };
    tick();
    timer = setInterval(tick, 1000 / +$("speed").value);
  }

  function table(T, D, note) {
    const rows = METRICS.map(([k, label]) => {
      const a = T[k], b = D[k];
      const imp = a ? Math.round((a - b) / a * 1000) / 10 : 0;
      const badge = a ? (imp > 0 ? `<span class="imp up">↓ ${imp}%</span>` : imp < 0 ? `<span class="imp down">↑ ${-imp}%</span>` : "—") : "—";
      return `<tr><td>${label}</td><td>${a}</td><td class="${b < a ? "better" : ""}">${b}</td><td>${badge}</td></tr>`;
    }).join("");
    // 出口很多（台北車站 41 個）：依人數排序、顯示代號，只列前 8 名
    const code = id => (graph.nodes[id] && graph.nodes[id].code) || id;
    const eu = R => {
      const es = Object.entries(R.exit_use).sort((a, b) => b[1] - a[1]);
      const rest = es.slice(8).reduce((s, [, v]) => s + v, 0);
      return es.slice(0, 8).map(([k, v]) => `${code(k)}:${v}`).join("　") + (rest ? `　其他:${rest}` : "");
    };
    $("result").classList.remove("muted");
    $("result").innerHTML = `<div class="result-note"><span class="badge">${note}</span></div>
      <div style="overflow-x:auto"><table><tr><th>指標</th><th>傳統靜態指引</th><th>AI 動態指引</th><th>改善</th></tr>${rows}
      <tr><td>各出口使用人數</td><td>${eu(T)}</td><td>${eu(D)}</td><td></td></tr></table></div>`;
    chart(T, D);
  }

  function chart(T, D) {
    const svg = $("chart"); svg.innerHTML = ""; svg.style.display = "block";
    const el = (tag, a) => EscapeMap.el(tag, a, svg);
    const keys = METRICS.slice(0, 3);
    const W = 760, H = 280, L = 48, R = 16, top = 34, bottom = 44;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const max = Math.max(...keys.flatMap(([k]) => [T[k], D[k]]));
    const step = Math.pow(10, Math.floor(Math.log10(max || 1)));
    const nice = Math.ceil(max / step / 2) * 2 * step || 1;
    const y = v => top + (H - top - bottom) * (1 - v / nice);
    for (let i = 0; i <= 4; i++) {
      const v = nice * i / 4;
      el("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: "rgba(148,170,200,.13)" });
      el("text", { x: L - 8, y: y(v) + 4, fill: "#5d6c80", "font-size": 11, "text-anchor": "end" }).textContent = Math.round(v);
    }
    const gw = (W - L - R) / keys.length, bw = 54;
    keys.forEach(([k, label], i) => {
      const cx = L + gw * i + gw / 2;
      [[T[k], "#9aa7b4", -1], [D[k], "#22d68a", 1]].forEach(([v, c, s]) => {
        const x = cx + (s < 0 ? -bw - 4 : 4);
        el("rect", { x, y: y(v), width: bw, height: Math.max(0, y(0) - y(v)), fill: c, rx: 6, opacity: s < 0 ? .75 : 1 });
        el("text", { x: x + bw / 2, y: y(v) - 7, fill: "#e9eff7", "font-size": 13, "font-weight": 700, "text-anchor": "middle" }).textContent = v;
      });
      el("text", { x: cx, y: H - 16, fill: "#8494a8", "font-size": 13, "text-anchor": "middle" }).textContent = label;
    });
    [["傳統靜態指引", "#9aa7b4"], ["AI 動態指引", "#22d68a"]].forEach(([t, c], i) => {
      const x = W - R - 230 + i * 120;
      el("rect", { x, y: 8, width: 12, height: 12, rx: 3, fill: c });
      el("text", { x: x + 18, y: 18, fill: "#c3cedb", "font-size": 12.5 }).textContent = t;
    });
  }

  $("run").addEventListener("click", async () => {
    $("result").textContent = "模擬中…";
    $("run").disabled = true;
    try {
      const res = await simulate({ scenario: $("sc").value, agents: +$("agents").value, seed: +$("seed").value });
      play(res);
      table(res.traditional, res.dynamic, `${res.dynamic.scenario_name}｜${res.dynamic.agents} 人｜種子 ${res.dynamic.seed}`);
    } catch (e) { $("result").textContent = "錯誤：" + e.message; }
    $("run").disabled = false;
  });
  $("cmp").addEventListener("click", async () => {
    $("result").textContent = "重複實驗中（5 個亂數種子 × 2 組）…";
    $("cmp").disabled = true;
    try {
      const r = await simulate({ scenario: $("sc").value, agents: +$("agents").value, compare: true });
      table(r.result.traditional, r.result.dynamic, `${r.scenario_name}｜${r.agents} 人｜種子 ${r.seeds.join(",")} 平均`);
    } catch (e) { $("result").textContent = "錯誤：" + e.message; }
    $("cmp").disabled = false;
  });
  $("sc").addEventListener("change", async () => {
    $("agents").value = EscapeSim.scenariosFor(map)[$("sc").value].agents || 400;
  });

  (async () => {
    map = await (await fetch("/api/map")).json(); graph = EscapeGraph.buildGraph(map);
    const scs = EscapeSim.scenariosFor(map);
    Object.entries(scs).forEach(([k, v]) => { const o = document.createElement("option"); o.value = k; o.textContent = v.name; $("sc").appendChild(o); });
    $("agents").value = scs[$("sc").value].agents || 400;
    // 兩個畫面的 3D/平面圖模式與樓層配置同步切換
    vT = EscapeMapView.create($("mapT"), map, { onMode: m => vD.setMode(m), onLayout: l => vD.setLayout(l) });
    vD = EscapeMapView.create($("mapD"), map, { agentClass: "dyn", onMode: m => vT.setMode(m), onLayout: l => vT.setLayout(l) });
    [vT, vD].forEach(v => v.update({ labels: false }));
  })();
})();
