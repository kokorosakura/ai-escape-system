/* 站務管制後台 */
(() => {
  const $ = id => document.getElementById(id);
  const HZ = { fire: "火災", smoke: "濃煙", threat: "威脅" };
  const LV_NAME = { danger: "危險", warning: "警戒", buffer: "緩衝區" };
  const TYPE_NAME = { concourse: "大廳／區域", gate: "閘門區", platform: "月台", passage: "通道／交會點", refuge: "緊急待援區", exit: "出口", link: "外部連通口" };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let map, graph, state, version = 0, selected = null, preview = null, view = null;

  async function api(path, body) {
    const r = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body) } : { cache: "no-store" });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
    return r.json();
  }

  function flowField() {
    // 以與伺服器相同的演算法計算「每個節點的下一步」，繪製全站疏散流向
    const s = EscapeGraph.solve(graph, { ...state, exit_load: state.exit_load }, "normal");
    return s.nxt;
  }

  function render() {
    if (!map || !state) return;
    const levels = EscapeGraph.nodeLevels(graph, state.hazards || {});
    view.update({ state, levels, flow: state.hazards ? flowField() : null, route: preview, selected, labels: true });
    const hz = Object.values(state.hazards || {});
    const nDanger = hz.filter(h => h.level === "danger").length;
    $("kDanger").textContent = nDanger;
    $("kDangerCard").classList.toggle("hot", nDanger > 0);
    $("kUsers").textContent = Object.values(state.exit_load || {}).reduce((a, b) => a + b, 0);
    $("kElev").textContent = state.elevators_enabled === false ? "火災停用" : "可用（僅無障礙）";
    // 狀態變更到畫面更新的延遲（展示長輪詢推播速度）
    $("kVer").textContent = state.version != null
      ? `v${state.version} / ${Math.max(0, Math.round((Date.now() / 1000 - state.ts) * 1000))} ms` : "—";

    const loads = state.exit_load || {};
    const exits = map.nodes.filter(n => n.type === "exit");
    const maxLoad = Math.max(1, ...exits.map(n => loads[n.id] || 0));
    // 出口很多（台北車站 41 個）：只列有人導引中或封閉的出口，依人數排序
    const shownExits = exits.length <= 6 ? exits : exits.filter(n => (loads[n.id] || 0) > 0 || levels[n.id] === "danger")
      .sort((a, b) => (loads[b.id] || 0) - (loads[a.id] || 0)).slice(0, 10);
    $("exitLoad").innerHTML = (shownExits.length ? "" : `<div class="muted" style="font-size:13px">目前沒有導引中的民眾。民眾端開始導引後，這裡會即時顯示各出口的分流人數。</div>`) + shownExits.map(n => {
      const c = loads[n.id] || 0, closed = levels[n.id] === "danger";
      return `<div class="exit-row${closed ? " closed" : ""}">
        <span class="tag">${esc(n.code || n.id)}</span>
        <div class="bar"><i style="width:${Math.round(c / maxLoad * 100)}%"></i></div>
        <span class="v">${closed ? "⛔ 封閉" : c + " 人"}</span>
        <span class="nm">${esc(n.name)}</span></div>`;
    }).join("");
    if (selected) showSel();
    $("btnOffline").classList.toggle("on", !!state.offline);
    $("btnOffline").innerHTML = AEUI.icon(state.offline ? "wifi" : "wifiOff") + `<span>${state.offline ? "恢復核心伺服器" : "模擬核心伺服器斷線"}</span>`;
  }

  function select(id) {
    selected = id;
    const n = graph.nodes[id];
    $("selTitle").textContent = `${n.code || n.id}｜${n.name}`;
    $("selCtl").style.display = n.type === "exit" ? "none" : "block";
    render();
  }

  function showSel() {
    const n = graph.nodes[selected], h = (state.hazards || {})[selected], s = (state.sensors || {})[selected];
    const d = (state.density || {})[selected];
    const lv = EscapeGraph.nodeLevels(graph, state.hazards || {})[selected];
    const rows = [
      ["狀態", `<span class="status-tag ${lv || "normal"}">${lv ? LV_NAME[lv] : "正常"}</span>` +
        (h ? ` <span class="muted">${HZ[h.type] || ""}・來源 ${esc(h.source)}</span>` : "")],
      ["樓層 / 類型", `${n.level}・${TYPE_NAME[n.type] || n.type}`],
      ...(n.label && n.label !== n.name ? [["說明", esc(n.label)]] : []),
      ["監視面積", `${n.area} m²`],
    ];
    if (h && h.note) rows.push(["說明", esc(h.note)]);
    if (s) rows.push(["融合分數", `火災 <b>${s.score}</b>・威脅 <b>${s.threat}</b>`]);
    if (s && s.offline.length) rows.push(["離線感測器", `<span style="color:var(--warning)">⚠ ${esc(s.offline.join(", "))}</span>`]);
    if (d != null) rows.push(["人流密度", `${d} 人/m²（${d < 0.54 ? "自由流" : d < 2 ? "擁擠" : "高度擁擠"}）`]);
    if (!s && n.type !== "exit") rows.push(["感測資料", '<span class="muted">尚無</span>']);
    $("selInfo").innerHTML = `<dl class="sel-meta">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
  }

  // 滑桿數值顯示
  document.querySelectorAll("label.field input").forEach(i => {
    const o = i.parentElement.querySelector("output");
    const up = () => o.textContent = i.value; i.addEventListener("input", up); up();
  });

  document.querySelectorAll("[data-hz]").forEach(b => b.addEventListener("click", async () => {
    if (!selected) return;
    const [level, type] = b.dataset.hz.split(":");
    await api("/api/hazard", { node: selected, level, type });
  }));

  $("btnSend").addEventListener("click", async () => {
    if (!selected) return;
    await api("/api/sensor", [
      { node: selected, sensor: "camera", values: { fire_conf: +$("fFire").value, smoke_conf: +$("fSmokeCam").value,
        threat_conf: +$("fThreat").value, person_count: +$("fPeople").value } },
      { node: selected, sensor: "smoke", values: { obscuration: +$("fObs").value } },
      { node: selected, sensor: "temp", values: { celsius: +$("fTemp").value } },
    ]);
  });

  document.querySelectorAll("[data-preset]").forEach(b => b.addEventListener("click", () =>
    api("/api/preset", { name: b.dataset.preset })));
  $("btnReset").addEventListener("click", () => { preview = null; $("pvOut").textContent = "選擇起點後按「計算」，路線會顯示在地圖上。"; api("/api/reset", {}); });
  $("btnOffline").addEventListener("click", () => api("/api/admin/offline", { on: !state.offline }));

  $("btnPv").addEventListener("click", async () => {
    try {
      const r = await api(`/api/route?from=${$("pvFrom").value}&mode=${$("pvMode").value}`);
      preview = r;
      $("pvOut").innerHTML = r.ok
        ? `<div>→ <b style="color:var(--safe)">${esc(r.target_name)}</b>・${r.distance_m} m・約 ${Math.round(r.eta_s)} 秒${r.need_assistance ? "（待援）" : ""}</div>` +
          `<div class="chain">${r.path.map(id => `<span>${esc(graph.nodes[id].code || id)}</span>`).join("")}</div>`
        : esc(r.reason);
    } catch (e) { $("pvOut").textContent = "伺服器無法連線：" + e.message; }
    render();
  });

  function kindOf(e) {
    const m = e.message || "";
    if (/danger|火災|威脅|攻擊|待援/.test(m)) return "k-danger";
    if (/warning|警戒|離線|斷線|smoke/.test(m)) return "k-warning";
    if (/解除|恢復|重置|啟動|clear|auto/.test(m)) return "k-ok";
    return "k-info";
  }
  async function logLoop() {
    for (;;) {
      try {
        const ev = await api("/api/events?limit=40");
        $("log").innerHTML = ev.map(e => `<div class="${kindOf(e)}"><time>${new Date(e.ts * 1000).toLocaleTimeString("zh-TW", { hour12: false })}</time><span>${esc(e.message)}</span></div>`).join("");
      } catch (e) { /* 忽略 */ }
      await new Promise(r => setTimeout(r, 2000));
    }
  }

  async function boot() {
    map = await api("/api/map"); graph = EscapeGraph.buildGraph(map);
    view = EscapeMapView.create($("map"), map, { onNodeClick: select, ariaLabel: "全站 3D 數位分身" });
    // 起點選單依樓層分組
    const lvs = (map.meta.levels || [{ id: null }]).slice().reverse();
    lvs.forEach(lv => {
      const ns = map.nodes.filter(n => n.type !== "exit" && (!lv.id || n.level === lv.id));
      if (!ns.length) return;
      const grp = lv.id ? Object.assign(document.createElement("optgroup"), { label: `${lv.id} ${lv.short || lv.name}` }) : $("pvFrom");
      ns.forEach(n => { const o = document.createElement("option"); o.value = n.id; o.textContent = n.code ? n.name : n.id + " " + n.name; grp.appendChild(o); });
      if (grp !== $("pvFrom")) $("pvFrom").appendChild(grp);
    });
    $("pvFrom").value = map.meta.default_loc || map.nodes.find(n => n.type !== "exit").id;
    // 情境預設按鈕：顯示這個場域實際觸發的位置
    const pn = map.meta.preset_names || {};
    document.querySelectorAll("[data-preset]").forEach(b => { if (pn[b.dataset.preset]) b.title = pn[b.dataset.preset]; });
    document.querySelectorAll("[data-pn]").forEach(s => { if (pn[s.dataset.pn]) s.textContent = pn[s.dataset.pn]; });
    if (map.meta.model && map.meta.model.credit) $("modelCredit").textContent = map.meta.model.credit;
    logLoop();
    for (;;) {
      try {
        // 後台不受「模擬斷線」影響：直接讀 health 判斷，state 透過長輪詢取得
        const s = await fetch(`/api/state?since=${version}&wait=15`, { cache: "no-store" });
        if (s.status === 503) {
          const h = await api("/api/health");
          state = { ...(state || {}), offline: h.offline, ts: Date.now() / 1000 };
          $("conn").className = "pill edge"; $("connText").textContent = "核心伺服器斷線模擬中（民眾端改邊緣運算）";
          render();
          await new Promise(r => setTimeout(r, 1500));
          continue;
        }
        const st = await s.json();
        version = st.version; state = st;
        $("conn").className = "pill ok"; $("connText").textContent = "即時連線";
        render();
      } catch (e) {
        $("conn").className = "pill down"; $("connText").textContent = "無法連線";
        await new Promise(r => setTimeout(r, 2000));
      }
    }
  }
  boot();
})();
