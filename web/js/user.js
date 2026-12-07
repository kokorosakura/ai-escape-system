/* 民眾端逃生導引 */
(() => {
  const $ = id => document.getElementById(id);
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 私密模式等情況忽略 */ } },
  };
  const HZ_NAME = { fire: "火災", smoke: "濃煙", threat: "暴力/威脅事件" };
  const TURN_ROT = { straight: 0, slight_right: 45, slight_left: -45, right: 90, left: -90, up: 0, down: 180 };

  let sid = store.get("ae_sid");
  if (!sid) { sid = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)).replace(/-/g, ""); store.set("ae_sid", sid); }
  $("sidText").textContent = sid.slice(0, 8) + "…";

  let map = store.get("ae_map"), graph = map ? EscapeGraph.buildGraph(map) : null;
  let state = store.get("ae_state"), version = 0;
  let route = store.get("ae_route"), mode = store.get("ae_mode") || "normal";
  let source = "none", voiceOn = false, lastSpoken = "", heading = null;
  const params = new URLSearchParams(location.search);
  let loc = params.get("loc") || store.get("ae_loc") || null;

  // ---------- 網路 ----------
  async function getJSON(url, timeout = 3000) {
    if ($("simOffline").checked) throw new Error("simulated offline");
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeout);
    try {
      const r = await fetch(url, { signal: ctl.signal, cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function setConn(kind, text) {
    const p = $("conn");
    p.className = "pill " + kind;
    $("connText").textContent = text;
  }

  // ---------- 路徑 ----------
  async function refreshRoute(reason) {
    try {
      const r = await getJSON(`/api/route?from=${encodeURIComponent(loc)}&mode=${mode}&sid=${sid}`);
      source = "server";
      setConn("ok", "連線正常・即時運算");
      show(r, reason);
    } catch (e) {
      localRoute(reason);
    }
  }

  function localRoute(reason) {
    if (graph && state) {
      // 邊緣端降級運算：以最後一次取得的危險狀態在手機本機計算（不含出口負載）
      const st = { ...state, exit_load: {} };
      const r = EscapeGraph.routeFrom(graph, st, loc, mode);
      source = "edge";
      const age = Math.round((Date.now() / 1000 - (state.ts || 0)));
      setConn("edge", `邊緣運算模式（狀態 ${age > 3600 ? "較舊" : age + " 秒前"}）`);
      show(r, reason);
    } else if (route) {
      source = "cache";
      setConn("down", "離線：使用最後有效路徑");
      show(route, reason);
    } else {
      source = "none";
      setConn("down", "離線");
      $("dirText").textContent = "無法取得路線，請依現場綠色出口標示及站務人員指示疏散";
    }
  }

  function show(r, reason) {
    const prev = route;
    route = r;
    if (r.ok) store.set("ae_route", r);
    const changed = prev && prev.ok && r.ok && prev.from === r.from && (prev.target !== r.target || prev.edges.join() !== r.edges.join());
    renderAlerts(r, changed);
    renderDirection(r);
    renderMap();
    renderSteps(r);
    notifyParent(r, changed);
    if (changed) {
      vibrate([300, 120, 300, 120, 300]);
      speak(`路線已更新，請改往${r.target_name}。${r.steps[0] ? r.steps[0].text : ""}`, true);
    } else if (r.ok && r.steps[0]) {
      speak(r.steps[0].text);
      if (r.steps[0].caution) vibrate([500, 200, 500]);
    }
    updateAR();
  }

  // ---------- 展示模式：把重要事件告訴外層頁面（demo.html），由旁邊的說明面板解說 ----------
  const embedded = window.parent !== window;
  let lastNotice = "";
  function notifyParent(r, changed) {
    if (!embedded) return;
    const hz = (state && state.hazards) || {};
    const danger = Object.keys(hz).filter(k => hz[k].level === "danger").sort().join(",");
    const key = [source, changed ? "re" : "", danger, mode, r.need_assistance ? "help" : "", r.ok ? "" : "noroute"].join("|");
    if (key === lastNotice) return;
    lastNotice = key;
    window.parent.postMessage({
      source: "ae-user", type: "state", conn: source, rerouted: !!changed, danger, mode,
      target: r.target || null, target_name: r.target_name || null, need_assistance: !!r.need_assistance, ok: !!r.ok,
      first: r.steps && r.steps[0] ? r.steps[0].text : null,
    }, location.origin);
  }
  // 外層展示頁面的操作指令（只接受同網域）
  window.addEventListener("message", e => {
    if (e.origin !== location.origin || !e.data || e.data.source !== "ae-demo") return;
    const d = e.data;
    if (d.cmd === "acc" && (mode === "accessible") !== !!d.on) $("btnAcc").click();
    if (d.cmd === "offline") { $("simOffline").checked = !!d.on; refreshRoute("net"); }
    if (d.cmd === "loc" && d.id && map && map.nodes.find(n => n.id === d.id)) setLoc(d.id);
    if (d.cmd === "ar") { if (d.on) openAR(); else closeAR(); }
    if (d.cmd === "voice" && voiceOn !== !!d.on) $("btnVoice").click();
    if (d.cmd === "reset") { lastNotice = ""; route = null; }
  });

  // ---------- 畫面 ----------
  function renderAlerts(r, changed) {
    const box = $("alerts"); box.innerHTML = "";
    const add = (cls, html) => { const d = document.createElement("div"); d.className = "alert " + cls; d.innerHTML = html; box.appendChild(d); };
    const hz = (state && state.hazards) || {};
    const list = Object.entries(hz).filter(([, h]) => h.level === "danger");
    if (list.length) {
      add("", "⚠ 緊急狀況：" + list.map(([n, h]) => `${graph ? graph.nodes[n].name : n} ${HZ_NAME[h.type] || "危險"}`).join("、") + "。請保持冷靜，依指引避開危險區。");
    }
    const warns = Object.entries(hz).filter(([, h]) => h.level === "warning");
    if (warns.length) add("warn", "注意：" + warns.map(([n, h]) => `${graph ? graph.nodes[n].name : n} 疑似${HZ_NAME[h.type] || "異常"}`).join("、"));
    if (changed) add("warn", `🔄 現場狀況改變，路線已重新規劃：改往 <b>${r.target_name}</b>`);
    if (r.start_in_danger) add("", "您目前位於危險區域內，請立即依箭頭方向離開！");
    if (r.need_assistance) add("warn", "♿ 目前無可用的無障礙出口（火災時電梯停用）。請前往「緊急待援區」等候，系統已通報站務人員前往協助。");
    if (!r.ok) add("", r.reason);
    if (source === "edge") add("info", "📶 網路中斷：已改由手機本機（邊緣端）依最後狀態計算路線，恢復連線後將自動更新。");
    if (state && state.elevators_enabled === false && mode === "accessible") add("info", "火災期間電梯已停用。");
  }

  function renderDirection(r) {
    const card = $("dir");
    // 沒有安全路線：不顯示前進箭頭（避免誤導），改為紅色「就地等待」
    card.classList.toggle("noroute", !r.ok);
    if (!r.ok || !r.steps.length) {
      card.classList.remove("caution");
      $("arrow").style.transform = "rotate(0deg)";
      $("dirText").textContent = r.ok ? `您已抵達 ${r.target_name}` : "請就地掩蔽，等待救援";
      $("dirSub").textContent = r.ok && r.target_type === "exit" ? "請遠離出口處，勿逗留。"
        : mode === "accessible" ? "電梯已停用，系統已通報站務人員前往協助。請留在原地、遠離煙霧，並以口鼻掩護。"
        : "請遠離危險區、以口鼻掩護，並聽從站務人員指示。";
      $("sDist").textContent = "0"; $("sEta").textContent = "—"; $("sExit").textContent = exitCode(r.target) || "—";
      return;
    }
    const s = r.steps[0];
    card.classList.toggle("caution", !!s.caution);
    $("arrow").style.transform = `rotate(${TURN_ROT[s.turn] || 0}deg)`;
    $("dirText").textContent = s.text;
    $("dirSub").textContent = `目標：${r.target_name}${s.caution ? "｜⚠ 途經危險緩衝區，請加快通過並以口鼻掩護" : ""}`;
    $("sDist").textContent = Math.round(r.distance_m);
    $("sEta").textContent = r.eta_s < 60 ? Math.round(r.eta_s) + " 秒" : Math.round(r.eta_s / 60 * 10) / 10 + " 分";
    $("sExit").textContent = exitCode(r.target);
  }

  // 出口顯示代號（台北車站 EXIT_M4 → M4）
  const exitCode = id => (id && graph && graph.nodes[id] && graph.nodes[id].code) || id;

  function renderSteps(r) {
    const ol = $("steps"); ol.innerHTML = "";
    (r.steps || []).forEach((s, i) => {
      const li = document.createElement("li");
      li.textContent = s.text;
      if (i === 0) li.className = "cur";
      if (s.caution) li.className += " caution";
      ol.appendChild(li);
    });
    if (r.ok && r.target_name) {
      const li = document.createElement("li");
      li.textContent = `抵達 ${r.target_name}`;
      ol.appendChild(li);
    }
  }

  let view = null;
  function renderMap() {
    if (!map) return;
    if (!view) {
      view = EscapeMapView.create($("map"), map, {
        cameras: ["follow", "overview", "top"], view: "follow", touchAction: "pan-y", ariaLabel: "逃生路線圖",
        hint: "拖曳旋轉・雙指縮放・點區域可改變位置",
        onNodeClick: id => { if (map.nodes.find(n => n.id === id).type !== "exit") setLoc(id); },
      });
    }
    const levels = graph ? EscapeGraph.nodeLevels(graph, (state && state.hazards) || {}) : {};
    view.update({ state, route, levels, you: loc, labels: false });
  }

  function fillLocations() {
    const sel = $("loc"); sel.innerHTML = "";
    // 依樓層分組（由上往下），台北車站節點多，分組比較好找
    const lvs = (map.meta.levels || []).slice().reverse();
    const groups = lvs.length ? lvs : [{ id: null }];
    groups.forEach(lv => {
      const ns = map.nodes.filter(n => n.type !== "exit" && (!lv.id || n.level === lv.id));
      if (!ns.length) return;
      const parent = lv.id ? Object.assign(document.createElement("optgroup"), { label: `${lv.id} ${lv.short || lv.name}` }) : sel;
      ns.forEach(n => {
        const o = document.createElement("option"); o.value = n.id;
        o.textContent = n.code ? n.name : `${n.id}｜${n.name}`;
        parent.appendChild(o);
      });
      if (parent !== sel) sel.appendChild(parent);
    });
    sel.value = loc;
  }

  function setLoc(id) {
    loc = id; store.set("ae_loc", id); $("loc").value = id;
    refreshRoute("move").then(() => { if (view) view.view("follow"); });
  }

  // ---------- 非視覺導引 ----------
  function speak(text, force) {
    if (!voiceOn || !("speechSynthesis" in window)) return;
    if (!force && text === lastSpoken) return;
    lastSpoken = text;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "zh-TW"; u.rate = 1.0;
    speechSynthesis.speak(u);
  }
  function vibrate(p) { if (navigator.vibrate) try { navigator.vibrate(p); } catch (e) { /* 部分瀏覽器不支援 */ } }

  // ---------- AR ----------
  let stream = null;
  async function openAR() {
    $("ar").classList.add("show");
    try {
      if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === "function") {
        await DeviceOrientationEvent.requestPermission().catch(() => {});
      }
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      $("arVideo").srcObject = stream; $("arNoCam").style.display = "none";
    } catch (e) {
      $("arNoCam").style.display = "block";
      $("arSub").textContent = "（無法開啟相機：需 HTTPS 或 localhost，並允許相機權限。仍可依箭頭前進）";
    }
    updateAR();
  }
  function closeAR() {
    $("ar").classList.remove("show");
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null;
  }
  window.addEventListener("deviceorientationabsolute", onOri, true);
  window.addEventListener("deviceorientation", onOri, true);
  function onOri(e) {
    if (e.webkitCompassHeading != null) heading = e.webkitCompassHeading;
    else if (e.absolute && e.alpha != null) heading = (360 - e.alpha) % 360;
    if ($("ar").classList.contains("show")) updateAR();
  }
  function updateAR() {
    if (!$("ar").classList.contains("show") || !route) return;
    const s = route.ok && route.steps[0];
    if (!s) { $("arText").textContent = route.ok ? "已抵達出口" : route.reason; return; }
    let rot;
    if (heading != null && !["up", "down"].includes(s.turn)) {
      const north = (map && map.meta.north_deg) || 0;
      rot = ((s.bearing + north - heading + 540) % 360) - 180;   // 相對於手機朝向的方向
    } else rot = TURN_ROT[s.turn] || 0;
    $("arArrow").style.transform = `rotate(${rot}deg)`;
    document.querySelector(".ar-floor").style.transform =
      `translateX(-50%) perspective(420px) rotateX(58deg) rotateZ(${Math.max(-70, Math.min(70, rot))}deg)`;
    $("arText").textContent = s.text;
    if (!$("arSub").textContent.startsWith("（")) $("arSub").textContent = `前往 ${route.target_name}`;
    $("arDist").textContent = `距出口 ${Math.round(route.distance_m)} m`;
    $("arWarn").style.display = s.caution ? "block" : "none";
  }

  // ---------- 事件 ----------
  $("loc").addEventListener("change", e => setLoc(e.target.value));
  $("btnAcc").addEventListener("click", () => {
    mode = mode === "accessible" ? "normal" : "accessible"; store.set("ae_mode", mode);
    $("btnAcc").classList.toggle("on", mode === "accessible");
    refreshRoute("mode");
  });
  $("btnVoice").addEventListener("click", () => {
    voiceOn = !voiceOn; $("btnVoice").classList.toggle("on", voiceOn);
    $("btnVoice").querySelector("span").textContent = voiceOn ? "語音開" : "語音關";
    if (voiceOn && route && route.ok && route.steps[0]) speak(route.steps[0].text, true);
    vibrate(80);
  });
  $("btnNext").addEventListener("click", () => {
    if (route && route.ok && route.path.length > 1) {
      const nx = route.path[1];
      if (map.nodes.find(n => n.id === nx).type === "exit") {
        $("dirText").textContent = `您已安全抵達 ${route.target_name}，請遠離站體出入口。`;
        speak("您已安全抵達出口，請遠離出入口，勿逗留。", true); vibrate([100, 50, 100]);
        return;
      }
      setLoc(nx);
    }
  });
  $("btnAR").addEventListener("click", openAR);
  $("arClose").addEventListener("click", closeAR);
  $("simOffline").addEventListener("change", () => refreshRoute("net"));
  $("btnAcc").classList.toggle("on", mode === "accessible");

  // ---------- 主迴圈：長輪詢即時狀態 ----------
  async function boot() {
    try {
      map = await getJSON("/api/map", 5000); store.set("ae_map", map); graph = EscapeGraph.buildGraph(map);
    } catch (e) { /* 使用快取地圖 */ }
    if (!map) { localRoute(); setTimeout(boot, 3000); return; }
    if (!map.nodes.find(n => n.id === loc && n.type !== "exit")) loc = map.meta.default_loc || map.nodes.find(n => n.type !== "exit").id;
    fillLocations(); renderMap();
    await refreshRoute("boot");
    for (;;) {
      try {
        const s = await getJSON(`/api/state?since=${version}&wait=15`, 20000);
        const was = source;
        if (s.version !== version || was !== "server") {
          version = s.version; state = s; store.set("ae_state", s);
          await refreshRoute("state");
        }
      } catch (e) {
        if (source === "server") localRoute("net");
        await sleep(3000);
      }
    }
  }
  boot();
})();
