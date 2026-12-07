/* 場域平面圖 SVG 繪製（民眾端、管制後台、模擬實驗共用） */
(function (root) {
  const NS = "http://www.w3.org/2000/svg";
  const TYPE_COLOR = {
    corridor: "var(--edge)", gate: "var(--edge)", ramp: "var(--safe)",
    stairs: "var(--stairs)", escalator: "var(--stairs)", elevator: "var(--elev)",
  };
  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    Object.entries(attrs || {}).forEach(([k, v]) => e.setAttribute(k, v));
    if (parent) parent.appendChild(e);
    return e;
  }

  /**
   * opts: { state, route, levels, you, onNodeClick, selected, labels, flow (next-hop map), floor }
   * floor：只畫該樓層（台北車站各層在平面上重疊，必須分層顯示）；未指定則全部畫出（示範站各層不重疊）
   */
  function render(svg, map, opts = {}) {
    const S = 4; // 每公尺 4 單位
    svg.innerHTML = "";
    const nodes = {}; map.nodes.forEach(n => nodes[n.id] = n);
    const floor = opts.floor || null;
    const onFloor = n => !floor || n.level === floor;
    const vis = map.nodes.filter(onFloor);
    const levels = opts.levels || {};
    const hz = (opts.state && opts.state.hazards) || {};
    const dens = (opts.state && opts.state.density) || {};

    // 視窗範圍：示範站畫整張圖；分層顯示時縮放到該層的範圍
    let x0 = 0, y0 = 0, x1 = map.meta.width, y1 = map.meta.height;
    if (floor && vis.length) {
      x0 = Math.min(...vis.map(n => n.x)) - 12; x1 = Math.max(...vis.map(n => n.x)) + 12;
      y0 = Math.min(...vis.map(n => n.y)) - 12; y1 = Math.max(...vis.map(n => n.y)) + 12;
      // 樓層很小時（例如 B2 只有 4 個節點）避免放得過大：最少顯示 160 × 70 公尺
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, hw = Math.max(80, (x1 - x0) / 2), hh = Math.max(35, (y1 - y0) / 2);
      x0 = mx - hw; x1 = mx + hw; y0 = my - hh; y1 = my + hh;
    }
    svg.setAttribute("viewBox", `${x0 * S - 10} ${y0 * S - 10} ${(x1 - x0) * S + 20} ${(y1 - y0) * S + 20}`);
    const big = vis.length > 40;   // 節點很多時縮小圖示、只標主要區域

    // 樓層底色（示範站）
    (map.meta.bands || []).forEach(([b0, b1, text, cls]) => {
      el("rect", { x: 0, y: b0 * S, width: map.meta.width * S, height: (b1 - b0) * S, rx: 10, class: "band " + cls }, svg);
      const t = el("text", { x: map.meta.width * S - 8, y: b0 * S + 16, class: "band-label", "text-anchor": "end" }, svg); t.textContent = text;
    });
    if (map.meta.bands) el("line", { x1: 20 * S, y1: 46 * S, x2: 125 * S, y2: 46 * S, class: "gate-line" }, svg);
    if (floor) {
      const lv = (map.meta.levels || []).find(l => l.id === floor);
      const t = el("text", { x: x0 * S, y: y0 * S + 6, class: "band-label" }, svg);
      t.textContent = `${floor} ${lv ? (lv.short || lv.name) : ""}`;
    }

    // 危險緩衝區光暈
    Object.entries(levels).forEach(([id, lv]) => {
      const n = nodes[id]; if (!n || !onFloor(n)) return;
      const r = lv === "danger" ? 44 : lv === "warning" ? 36 : 30;
      el("circle", { cx: n.x * S, cy: n.y * S, r, class: "halo halo-" + lv }, svg);
    });
    // 人流密度
    Object.entries(dens).forEach(([id, d]) => {
      const n = nodes[id]; if (!n || !d || !onFloor(n)) return;
      const r = 10 + Math.min(d, 4) * 10;
      el("circle", { cx: n.x * S, cy: n.y * S, r, class: "crowd", opacity: Math.min(0.15 + d / 4, 0.7) }, svg);
    });

    // 邊（跨樓層的樓梯／電扶梯／電梯在分層顯示時以端點小圖示表示）
    const vertMarks = {};
    map.edges.forEach(e => {
      const a = nodes[e.a], b = nodes[e.b];
      if (!onFloor(a) && !onFloor(b)) return;
      if (floor && (!onFloor(a) || !onFloor(b))) {
        const here = onFloor(a) ? a : b;
        vertMarks[here.id] = (vertMarks[here.id] || new Set()).add(e.type);
        return;
      }
      const dup = map.edges.filter(x => (x.a === e.a && x.b === e.b)).indexOf(e);
      const off = dup * 7;
      const line = el("line", {
        x1: a.x * S + off, y1: a.y * S, x2: b.x * S + off, y2: b.y * S,
        stroke: TYPE_COLOR[e.type], "stroke-width": Math.max(3, e.width * 1.6),
        class: "edge edge-" + e.type, "stroke-linecap": "round",
      }, svg);
      if (["stairs", "escalator"].includes(e.type)) line.setAttribute("stroke-dasharray", "4 4");
      if (e.type === "elevator") line.setAttribute("stroke-dasharray", "1 5");
      const t = el("title", {}, line); t.textContent = `${e.id} ${e.type} 寬 ${e.width}m 長 ${e.length}m`;
    });

    // 全站指引流向（管制後台）
    if (opts.flow) {
      Object.entries(opts.flow).forEach(([from, to]) => {
        if (!to) return;
        const a = nodes[from], b = nodes[to];
        if (!onFloor(a) || !onFloor(b)) return;
        const mx = (a.x * 0.45 + b.x * 0.55) * S, my = (a.y * 0.45 + b.y * 0.55) * S;
        const ang = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
        el("path", { d: "M -7 -6 L 5 0 L -7 6 Z", class: "flow-arrow",
          transform: `translate(${mx},${my}) rotate(${ang})` }, svg);
      });
    }

    // 路線（分層顯示時只畫本層的路段）
    if (opts.route && opts.route.path && opts.route.path.length > 1) {
      const segs = [];
      let curSeg = [];
      opts.route.path.forEach(id => {
        const n = nodes[id];
        if (onFloor(n)) curSeg.push(`${n.x * S},${n.y * S}`);
        else { if (curSeg.length > 1) segs.push(curSeg); curSeg = []; }
      });
      if (curSeg.length > 1) segs.push(curSeg);
      segs.forEach(s => {
        el("polyline", { points: s.join(" "), class: "route-glow" }, svg);
        el("polyline", { points: s.join(" "), class: "route-line" }, svg);
      });
    }

    // 節點
    vis.forEach(n => {
      const g = el("g", { class: "node node-" + n.type + (opts.selected === n.id ? " selected" : ""),
        transform: `translate(${n.x * S},${n.y * S})`, "data-id": n.id }, svg);
      const lv = levels[n.id];
      const code = n.code || n.id;
      const short = String(code).replace(/^(B\d|G)_/, "");   // 分層顯示時去掉樓層前綴
      if (n.type === "exit") {
        const w = Math.max(32, code.length * 9 + 10);
        el("rect", { x: -w / 2, y: -12, width: w, height: 24, rx: 5, class: "exit-box" + (lv === "danger" ? " closed" : "") }, g);
        const t = el("text", { y: 5, class: "exit-text" }, g); t.textContent = code;
      } else {
        el("circle", { r: n.type === "refuge" ? 9 : big && n.kind === "junction" ? 5 : 7, class: "node-dot" + (lv ? " lv-" + lv : "") }, g);
      }
      if (vertMarks[n.id]) {
        const t = el("text", { x: 10, y: -8, class: "vert-mark" }, g);
        t.textContent = vertMarks[n.id].has("elevator") ? "⇅🛗" : "⇅";
      }
      if (hz[n.id] && hz[n.id].level) {
        const icon = { fire: "🔥", smoke: "💨", threat: "⚠️" }[hz[n.id].type] || "⛔";
        const t = el("text", { y: -14, class: "hz-icon" }, g); t.textContent = icon;
      }
      const showLabel = opts.labels !== false && n.type !== "exit" && !(big && n.kind === "junction");
      if (showLabel) {
        const t = el("text", { y: 22, class: "node-label" }, g); t.textContent = big ? n.name : short;
      }
      if (opts.onNodeClick) { g.style.cursor = "pointer"; g.addEventListener("click", () => opts.onNodeClick(n.id)); }
      const tt = el("title", {}, g); tt.textContent = `${code} ${n.name}`;
    });

    // 目前位置
    if (opts.you && nodes[opts.you] && onFloor(nodes[opts.you])) {
      const n = nodes[opts.you];
      const g = el("g", { transform: `translate(${n.x * S},${n.y * S})` }, svg);
      el("circle", { r: 16, class: "you-pulse" }, g);
      el("circle", { r: 8, class: "you-dot" }, g);
    }
    return { S };
  }

  root.EscapeMap = { render, el, NS };
})(this);
