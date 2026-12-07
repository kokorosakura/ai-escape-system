/* 展示模式：左邊手機畫面（真的民眾端），右邊說明＋展示腳本＋即時事件解說 */
(() => {
  const $ = id => document.getElementById(id);
  const frame = $("phoneFrame");
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let map = null, step = 0, nodes = {};
  // 展示起點：B3 淡水信義線大廳北段——B2 大廳起火時，路線會從 M4 明顯改道到 M8，最適合展示「即時改道」
  const DEMO_LOC = "AREA_B3_R_CONCOURSE_NORTH";

  async function api(path, body) {
    const r = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
    return r.json();
  }
  const phone = (cmd, extra) => frame.contentWindow && frame.contentWindow.postMessage(Object.assign({ source: "ae-demo", cmd }, extra || {}), location.origin);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  async function cleanSlate() {
    await api("/api/admin/offline", { on: false });
    await api("/api/reset", {});
    phone("offline", { on: false }); phone("acc", { on: false }); phone("ar", { on: false }); phone("reset");
    phone("loc", { id: DEMO_LOC });
  }
  const pn = k => (map && map.meta.preset_names && map.meta.preset_names[k]) || "";

  /* ---------- 展示腳本 ---------- */
  const STEPS = [
    {
      t: "掃碼開啟逃生導引", i: "pin",
      lead: "民眾在月台掃描柱子上的 QR Code，免下載 App，手機立刻顯示目前位置與最近的安全出口。",
      points: ["地下空間收不到 GPS，改用「柱位 QR Code」定位，不需額外硬體", "大箭頭＋一句話告訴民眾下一步，3D 地圖畫出整條路線", "展示位置：B3 淡水信義線大廳（台北車站，組員 SafePath 3D 模型）"],
      actions: [{ label: "重置並開始", i: "play", run: cleanSlate }],
    },
    {
      t: "發生火災：即時推播與改道", i: "flame",
      lead: () => `站內 ${pn("fire") || "B2 大廳"} 的攝影機、偵煙器、溫度計同時回報異常，系統確認火災，手機約 1 秒內跳出警報並重新規劃路線。`,
      points: ["三種感測器以 Noisy-OR 融合，至少 2 個來源同意才判定「危險」", "危險區自路網剔除，旁邊一圈自動列為緩衝區", "長輪詢推播，不用重新整理；手機同時震動與語音提醒"],
      actions: [{ label: "觸發火災", i: "flame", cls: "danger", run: async () => { await cleanSlate(); await wait(600); await api("/api/preset", { name: "fire" }); } }],
    },
    {
      t: "誤報不會亂封路", i: "smoke",
      lead: "只有一個偵煙器響（例如有人抽菸），系統只列為「警戒」：路線會盡量避開，但不會封鎖，避免誤報造成恐慌。",
      points: ["交叉驗證：單一來源最多判定為 warning", "警戒區路徑成本 ×3，但仍可通行", "對照上一步：多感測器同時異常才會封路"],
      actions: [{ label: "觸發單一偵煙器誤報", i: "smoke", cls: "warn", run: async () => { await cleanSlate(); await wait(600); await api("/api/preset", { name: "false_alarm" }); } }],
    },
    {
      t: "無障礙路線", i: "wheelchair",
      lead: "輪椅族開啟無障礙模式，路線改走電梯與有電梯的出口（M2、M4）。發生火災時電梯停用，系統改提示就地等待並通報站務人員協助。",
      points: ["樓梯、電扶梯在無障礙模式下不可通行", "依消防原則，火災時電梯自路網移除", "沒有安全路線時不會亂指路，而是請民眾就地等待救援"],
      actions: [
        { label: "開啟無障礙", i: "wheelchair", run: async () => { await cleanSlate(); await wait(600); phone("acc", { on: true }); } },
        { label: "再加上火災", i: "flame", cls: "danger", run: async () => { phone("acc", { on: true }); await api("/api/preset", { name: "fire" }); } },
      ],
    },
    {
      t: "伺服器斷線也能導引", i: "wifiOff",
      lead: "火災造成機房或網路中斷時，手機會自動切換成「邊緣運算模式」：用已存在手機裡的地圖與最後的危險狀態，自己計算逃生路線。",
      points: ["三層降級：伺服器 → 手機本機運算 → 最後有效路徑 → 靜態指引", "手機與伺服器使用同一套演算法（自動化測試驗證結果一致）", "網路恢復後自動切回即時運算"],
      actions: [
        { label: "火災＋伺服器斷線", i: "wifiOff", cls: "danger", run: async () => { await cleanSlate(); await wait(500); await api("/api/preset", { name: "fire" }); await wait(1200); await api("/api/admin/offline", { on: true }); } },
        { label: "恢復連線", i: "wifi", run: () => api("/api/admin/offline", { on: false }) },
      ],
    },
    {
      t: "語音與 AR：看不清楚也能逃", i: "camera",
      lead: "濃煙中看不清螢幕、或視障者使用時，可開啟語音逐步唸出指示；AR 模式打開相機，直接在畫面上疊出該走的方向箭頭。",
      points: ["語音：瀏覽器內建語音合成，不需安裝 App", "AR：手機羅盤判斷面向，箭頭隨轉身即時旋轉", "震動提示：改道或接近危險區時震動提醒"],
      actions: [
        { label: "開啟語音", i: "volume", run: () => phone("voice", { on: true }) },
        { label: "開啟 AR", i: "camera", run: () => phone("ar", { on: true }) },
        { label: "關閉 AR", i: "x", run: () => phone("ar", { on: false }) },
      ],
    },
    {
      t: "模擬實驗佐證成效", i: "chart",
      lead: "以代理人模型比較「傳統逃生標示」與「本系統動態指引」，在台北車站三種情境各重複 5 次取平均：",
      points: ["B2 大廳火災：全員疏散快 10%，濃煙暴露減少 30%", "B1 穿堂攻擊：全員疏散快 45%（出口分流效果）", "尖峰時段 M1／M2 起火：傳統標示平均 56 人 15 分鐘內出不去；動態指引全員疏散、快 20%"],
      actions: [{ label: "開啟模擬實驗", i: "flask", run: () => window.open("sim.html", "_blank") }],
    },
  ];

  function renderSteps() {
    $("stepsList").innerHTML = STEPS.map((s, k) => `<li class="${k === step ? "cur" : k < step ? "done" : ""}" data-k="${k}">
      <span class="sn">${k + 1}</span><span class="st">${AEUI.icon(s.i, 16)}${esc(s.t)}</span></li>`).join("");
    $("stepsList").querySelectorAll("li").forEach(li => li.addEventListener("click", () => goStep(+li.dataset.k)));
    $("prevStep").disabled = step === 0;
    $("nextStep").disabled = step === STEPS.length - 1;
  }
  function narrateStep() {
    const s = STEPS[step];
    $("narrTag").innerHTML = `${AEUI.icon("presentation", 14)}展示步驟 ${step + 1} / ${STEPS.length}`;
    $("narr").className = "card narr accent-teal";
    $("narrBody").innerHTML = `
      <div class="nb-title"><span class="nb-ic">${AEUI.icon(s.i, 26)}</span><h2>${esc(s.t)}</h2></div>
      <p class="nb-lead">${esc(typeof s.lead === "function" ? s.lead() : s.lead)}</p>
      <ul class="nb-points">${s.points.map(p => `<li>${esc(p)}</li>`).join("")}</ul>
      <div class="nb-actions">${s.actions.map((a, k) => `<button class="${a.cls || (k === 0 ? "primary" : "")}" data-a="${k}">${AEUI.icon(a.i)}${esc(a.label)}</button>`).join("")}</div>`;
    $("narrBody").querySelectorAll("[data-a]").forEach(b => b.addEventListener("click", async () => {
      b.disabled = true;
      try { await s.actions[+b.dataset.a].run(); } catch (e) { addFeed("alert", "操作失敗", e.message); }
      b.disabled = false;
    }));
  }
  function goStep(k) { step = Math.max(0, Math.min(STEPS.length - 1, k)); renderSteps(); narrateStep(); }
  $("prevStep").addEventListener("click", () => goStep(step - 1));
  $("nextStep").addEventListener("click", () => goStep(step + 1));
  document.addEventListener("keydown", e => {
    if (e.target.closest("input,select,textarea")) return;
    if (e.key === "ArrowRight") goStep(step + 1);
    if (e.key === "ArrowLeft") goStep(step - 1);
  });

  /* ---------- 手機傳來的訊息：點了哪個功能、發生了什麼事 ---------- */
  function narrateHelp(key) {
    const h = AEUI.HELP[key]; if (!h) return;
    $("narrTag").innerHTML = `${AEUI.icon("eye", 14)}你剛剛點的是`;
    $("narr").className = "card narr accent-blue";
    $("narrBody").innerHTML = `
      <div class="nb-title"><span class="nb-ic">${AEUI.icon(h.i || "info", 26)}</span><h2>${esc(h.t)}</h2></div>
      <div class="nb-split">
        <div><span class="nb-k">可以做什麼</span><p>${esc(h.what)}</p></div>
        ${h.how ? `<div class="how"><span class="nb-k">背後怎麼運作</span><p>${esc(h.how)}</p></div>` : ""}
      </div>
      ${(h.tags || []).length ? `<div class="hd-tags">${h.tags.map(t => `<em>${esc(t)}</em>`).join("")}</div>` : ""}
      <div class="nb-actions"><button data-back>${AEUI.icon("arrowL")}回到展示步驟 ${step + 1}</button></div>`;
    $("narrBody").querySelector("[data-back]").addEventListener("click", narrateStep);
  }
  function addFeed(icon, title, text, cls) {
    const box = $("feed");
    if (box.querySelector(".muted")) box.innerHTML = "";
    const d = document.createElement("div");
    d.className = "fe " + (cls || "");
    d.innerHTML = `<span class="fe-ic">${AEUI.icon(icon, 16)}</span><div><b>${esc(title)}</b><p>${esc(text)}</p><time>${new Date().toLocaleTimeString("zh-TW", { hour12: false })}</time></div>`;
    box.prepend(d);
    while (box.children.length > 8) box.lastChild.remove();
  }
  let prev = {};
  function onPhoneState(s) {
    const name = id => (nodes[id] && nodes[id].name) || id;
    if (s.danger && s.danger !== prev.danger) addFeed("flame", "手機收到緊急警報", `危險區域：${s.danger.split(",").map(name).join("、")}。警報在狀態改變後約 0.1 秒推播到手機。`, "danger");
    if (!s.danger && prev.danger) addFeed("check", "危險解除", "所有危險區已解除，路線恢復最近出口。", "ok");
    if (s.rerouted) addFeed("route", "路線已重新規劃", `避開危險區，改往 ${s.target_name || s.target}。${s.first ? "第一步：" + s.first : ""}`, "warn");
    if (s.conn === "edge" && prev.conn !== "edge") addFeed("wifiOff", "切換為邊緣運算模式", "手機連不到伺服器，改用手機本機儲存的地圖與危險狀態自己計算路線，導引沒有中斷。", "warn");
    if (s.conn === "server" && prev.conn && prev.conn !== "server") addFeed("wifi", "恢復即時運算", "重新連上伺服器，改回伺服器即時運算（含出口分流）。", "ok");
    if (s.mode !== prev.mode && prev.mode) addFeed("wheelchair", s.mode === "accessible" ? "已開啟無障礙模式" : "已關閉無障礙模式", s.mode === "accessible" ? `路線避開樓梯與電扶梯${s.ok ? `，改往 ${s.target_name}` : ""}。` : "恢復一般路線。");
    if (s.mode === "accessible" && !s.ok && prev.ok !== false) addFeed("elevator", "電梯停用：請就地等待協助", "火災時電梯停用、找不到無障礙安全路線，手機提示就地等待，並通報站務人員前往協助。", "danger");
    prev = s;
  }
  window.addEventListener("message", e => {
    if (e.origin !== location.origin || !e.data) return;
    if (e.data.source === "ae-ui" && e.data.type === "help") narrateHelp(e.data.key);
    if (e.data.source === "ae-user" && e.data.type === "state") onPhoneState(e.data);
  });

  /* ---------- 系統即時狀態 ---------- */
  function chips(st) {
    const hz = Object.values(st.hazards || {});
    const d = hz.filter(h => h.level === "danger").length, w = hz.filter(h => h.level === "warning").length;
    $("liveChips").innerHTML = `
      <span class="chip ${d ? "c-danger" : ""}">${AEUI.icon("flame", 14)}危險 ${d}</span>
      <span class="chip ${w ? "c-warn" : ""}">${AEUI.icon("smoke", 14)}警戒 ${w}</span>
      <span class="chip">${AEUI.icon("users", 14)}導引中 ${Object.values(st.exit_load || {}).reduce((a, b) => a + b, 0)}</span>
      <span class="chip ${st.offline ? "c-warn" : "c-ok"}">${AEUI.icon(st.offline ? "wifiOff" : "wifi", 14)}${st.offline ? "伺服器斷線中" : "伺服器正常"}</span>`;
  }
  async function liveLoop() {
    let v = 0;
    for (;;) {
      try {
        const r = await fetch(`/api/state?since=${v}&wait=15`, { cache: "no-store" });
        if (r.status === 503) {
          chips({ offline: true }); $("conn").className = "pill edge"; $("connText").textContent = "伺服器斷線模擬中";
          await wait(1500); continue;
        }
        const st = await r.json(); v = st.version;
        chips(st); $("conn").className = "pill ok"; $("connText").textContent = "即時連線";
      } catch (e) { $("conn").className = "pill down"; $("connText").textContent = "無法連線"; await wait(2500); }
    }
  }

  /* ---------- 手機縮放：整支手機塞進視窗高度 ---------- */
  function fit() {
    const W = 410, H = 864;
    const avail = Math.max(460, window.innerHeight - 140);
    const narrow = window.innerWidth < 1000;
    // 大螢幕允許放大到 1.2 倍，投影時手機畫面更清楚
    const s = Math.min(narrow ? 1 : 1.2, narrow ? (window.innerWidth - 40) / W : avail / H, narrow ? 9 : (window.innerWidth * 0.42) / W);
    $("phone").style.transform = `scale(${s})`;
    $("phoneWrap").style.width = W * s + "px";
    $("phoneWrap").style.height = H * s + "px";
  }
  window.addEventListener("resize", fit);

  (async () => {
    fit();
    try { map = await api("/api/map"); map.nodes.forEach(n => { nodes[n.id] = n; }); } catch (e) { /* 地圖載入失敗仍可展示 */ }
    goStep(0);
    liveLoop();
  })();
})();
