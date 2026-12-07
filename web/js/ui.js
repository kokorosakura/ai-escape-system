/*
 * 共用介面：線條圖示 + 「點了就說明」的功能說明系統
 *
 * 圖示：<i data-i="flame"></i> 會被換成 SVG（線條風格，顏色跟隨文字色）
 * 說明：任何元素加上 data-help="key"，點擊時會顯示該功能「可以做什麼／背後怎麼運作」
 *   - 獨立開啟頁面：右下角說明面板（右上角「說明」按鈕可開關，預設電腦版開啟、手機版關閉）
 *   - 嵌在展示模式（demo.html）的手機框裡：改把說明送給外層頁面顯示在手機旁邊
 */
(function (root) {
  const P = {
    flame: '<path d="M12 2c1 3 4 5 4 9a4 4 0 0 1-8 0c0-1.5.5-2.5 1.5-3.5C9 9 10 10 10.5 10 10 7 11 4 12 2z"/><path d="M12 22a6 6 0 0 0 6-6c0-2-1-3.5-2-4.5"/><path d="M6 16a6 6 0 0 0 6 6"/>',
    smoke: '<path d="M4 10h11a3 3 0 1 0-3-3"/><path d="M3 14h15a3 3 0 1 1-3 3"/><path d="M5 18h6"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9"/><path d="M16 3.1a4 4 0 0 1 0 7.8"/>',
    reset: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
    wifiOff: '<path d="M2 2l20 20"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M5 12.9a10 10 0 0 1 5.2-2.8"/><path d="M19 12.9a10 10 0 0 0-2.3-1.6"/><path d="M2 8.8a15 15 0 0 1 4.2-2.6"/><path d="M22 8.8A15 15 0 0 0 11 4.6"/><path d="M12 20h.01"/>',
    wifi: '<path d="M5 12.9a10 10 0 0 1 14 0"/><path d="M8.5 16.4a5 5 0 0 1 7 0"/><path d="M2 8.8a15 15 0 0 1 20 0"/><path d="M12 20h.01"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/>',
    pin: '<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    wheelchair: '<circle cx="15" cy="4.5" r="1.5"/><path d="M14 9h-4l1 5h5l2 5"/><path d="M8.5 11.5a5.5 5.5 0 1 0 6.9 6.9"/>',
    volume: '<path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>',
    camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3.5"/>',
    check: '<path d="M22 11.1V12a10 10 0 1 1-5.9-9.1"/><path d="M22 4 12 14l-3-3"/>',
    nav: '<path d="M3 11l19-9-9 19-2-8-8-2z"/>',
    building: '<path d="M3 21h18"/><path d="M5 21V7l7-4 7 4v14"/><path d="M9 21v-6h6v6"/><path d="M9 10h.01M15 10h.01"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    layers: '<path d="M12 2 2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    play: '<path d="M6 4l14 8-14 8V4z"/>',
    chart: '<path d="M3 3v18h18"/><path d="M7 16v-5M12 16V8M17 16v-8"/>',
    phone: '<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/>',
    radio: '<circle cx="12" cy="12" r="2"/><path d="M16.2 7.8a6 6 0 0 1 0 8.4"/><path d="M7.8 16.2a6 6 0 0 1 0-8.4"/><path d="M19.1 4.9a10 10 0 0 1 0 14.2"/><path d="M4.9 19.1a10 10 0 0 1 0-14.2"/>',
    zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
    elevator: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M9 9l-2 2h4L9 9zM15 15l2-2h-4l2 2z"/>',
    route: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
    target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M1 14h6M9 8h6M17 16h6"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
    arrowR: '<path d="M5 12h14"/><path d="M12 5l7 7-7 7"/>',
    arrowL: '<path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/>',
    sparkles: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"/>',
    presentation: '<path d="M2 3h20"/><path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3"/><path d="M7 21l5-5 5 5"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    flask: '<path d="M9 3h6"/><path d="M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2h12.4a1.5 1.5 0 0 0 1.3-2L14 9V3"/><path d="M7 15h10"/>',
    console: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/><path d="M6 8l3 2-3 2M11 12h4"/>',
  };
  function icon(name, size) {
    const s = size || 18;
    return `<svg class="ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || P.info}</svg>`;
  }
  function hydrate(scope) {
    (scope || document).querySelectorAll("i[data-i]").forEach(el => {
      el.outerHTML = icon(el.dataset.i, +el.dataset.s || undefined);
    });
  }

  /* ---------- 功能說明內容 ---------- */
  // what：這個功能可以做什麼（給一般觀眾）；how：背後怎麼運作（給教授／評審）
  const HELP = {
    // 民眾端
    "u-conn": { i: "wifi", t: "連線狀態", what: "顯示手機目前用哪一層機制在計算路線。綠色＝伺服器即時運算；黃色＝網路斷了，改由手機自己算；紅色＝連地圖都沒有，只能顯示最後一次的路線。", how: "三層降級（L0 伺服器 → L1 邊緣運算 → L2 最後有效路徑 → L3 靜態指引）。手機會把地圖與最新危險狀態存在本機，斷線時用同一套 Dijkstra 演算法（graph.js）自己計算。", tags: ["容錯", "邊緣運算"] },
    "u-alerts": { i: "alert", t: "緊急警報", what: "站內發生火災、濃煙或暴力事件時，最上方會立刻跳出紅色警報，並告訴您危險位置；路線改變時也會提醒。", how: "手機用「長輪詢」等待伺服器推播，狀態一改變約 0.1 秒內送達，不需要一直重新整理。路線改變時會同時震動與語音提醒。", tags: ["即時推播", "長輪詢"] },
    "u-loc": { i: "pin", t: "目前位置", what: "顯示您現在在車站的哪個區域。實際導入時，民眾只要掃描柱子上的 QR Code 就會自動帶入位置，不需要 GPS。", how: "地下空間 GPS 收不到，因此以「柱位 QR Code」完成室內定位：每個 QR Code 對應數位地圖上的一個節點，零額外硬體成本。", tags: ["室內定位", "QR Code"] },
    "u-acc": { i: "wheelchair", t: "無障礙模式", what: "給輪椅、推嬰兒車或行動不便的人：路線會避開樓梯與電扶梯，改走電梯與有電梯的出口（台北車站為 M2、M4）。", how: "路徑演算時把樓梯／電扶梯成本設為不可通行。依消防原則，火災時電梯停用；沒有安全路線時會提示就地等待，並自動通報站務人員前往協助。", tags: ["無障礙", "通用設計"] },
    "u-dir": { i: "nav", t: "下一步方向", what: "用大箭頭與一句話告訴您「現在該往哪走」，例如「走電扶梯上至板南線大廳」。經過危險緩衝區時會變成黃色提醒。", how: "伺服器以「反向多源 Dijkstra」一次算出所有位置到最近安全出口的最佳下一步，再轉成左轉／右轉／上下樓的自然語言指示。", tags: ["Dijkstra", "動態路徑"] },
    "u-stats": { i: "target", t: "距離・時間・出口", what: "剩下多遠、大約要走多久、要去哪個出口。", how: "預估時間依通道類型的步行速度計算（走道 1.2 m/s、樓梯 0.6 m/s，參考 SFPE 消防工程手冊），並依人潮密度自動放慢。", tags: ["SFPE"] },
    "u-map": { i: "layers", t: "3D 逃生路線圖", what: "立體顯示台北車站各樓層，綠色光帶是您的逃生路線、藍點是您的位置、紅色是危險區。可切換「合起來／總覽／單一樓層」與平面圖，點區域可改變位置。", how: "3D 模型由組員 SafePath 專案製作（GLB），本系統在模型上即時疊加危險區、火焰煙霧粒子、路線與人流；手機不支援 3D 時自動改用平面圖。", tags: ["Three.js", "數位分身"] },
    "u-steps": { i: "list", t: "逐步指引", what: "整條路線拆成一步一步，目前這一步會標成綠色。", how: "路線上的每一段通道都會轉成一句指示，並標出經過警戒區的路段。", tags: [] },
    "u-voice": { i: "volume", t: "語音導引", what: "開啟後會用中文唸出下一步，濃煙中看不清楚螢幕、或視障者也能使用。", how: "使用瀏覽器內建的語音合成（Web Speech API），不需安裝 App；路線改變時會優先插播。", tags: ["非視覺導引"] },
    "u-ar": { i: "camera", t: "AR 實境導引", what: "打開相機，畫面上會疊一個箭頭直接指出該走的方向，在煙霧或陌生環境中更直覺。", how: "用手機電子羅盤得知面向，與路線方位角相減後旋轉箭頭；相機需 HTTPS（雲端版已支援）。", tags: ["AR", "電子羅盤"] },
    "u-next": { i: "check", t: "已到下一點", what: "走到下一個轉折點時按一下，系統會更新您的位置並給出接下來的指示。", how: "實際場域可改由沿途 QR Code 或藍牙信標自動更新位置。", tags: [] },
    "u-offline": { i: "wifiOff", t: "模擬手機斷線", what: "展示用：假裝手機沒有網路，看看系統是否還能導引。", how: "勾選後所有網路請求都會失敗，手機改用本機儲存的地圖與危險狀態自行計算路線（邊緣運算）。", tags: ["展示工具"] },
    // 管制後台
    "a-kpi-danger": { i: "flame", t: "危險區數量", what: "目前被判定為「危險」、已從路網剔除的區域數量。", how: "多感測器融合結果為 danger（或人工設定）的節點，路徑演算法絕不會引導民眾經過。", tags: [] },
    "a-kpi-users": { i: "users", t: "使用中民眾端", what: "最近 90 秒內有在使用導引的手機數量（匿名）。", how: "每支手機只有一組隨機匿名碼，不收集任何個資；用於計算各出口的分流人數。", tags: ["隱私"] },
    "a-kpi-elev": { i: "elevator", t: "電梯狀態", what: "電梯平時只給無障礙模式使用；發生火災或濃煙時自動停用。", how: "依消防避難原則，一般民眾疏散不使用電梯；危險類型為火災／濃煙時，電梯邊自路網移除。", tags: [] },
    "a-kpi-ver": { i: "zap", t: "狀態版本／推播延遲", what: "每次狀態改變版本號 +1；後面的毫秒數是「狀態改變 → 畫面更新」的延遲。", how: "長輪詢：瀏覽器把請求掛在伺服器，狀態一變立即回應，實測延遲通常在 0.1 秒以內。", tags: ["長輪詢"] },
    "a-preset-fire": { i: "flame", t: "情境：火災", what: "模擬 B2 板南線大廳中央發生火災：攝影機、偵煙器、溫度計同時回報異常。", how: "三個獨立來源以 Noisy-OR 融合，分數 ≥ 0.7 且 ≥ 2 個來源同意 → 確認為危險、封鎖該區並重新規劃全站路線。", tags: ["多感測器融合"] },
    "a-preset-false": { i: "smoke", t: "情境：單一偵煙器誤報", what: "只有一個偵煙器響（例如有人抽菸），系統只會列為「警戒」，不會封路。", how: "交叉驗證：單一來源即使分數很高，也只判定為 warning（路徑成本提高但仍可通行），避免誤報造成恐慌。", tags: ["交叉驗證", "降低誤報"] },
    "a-preset-attack": { i: "alert", t: "情境：攻擊事件", what: "模擬 B1 台鐵穿堂發生隨機攻擊，影像辨識偵測到持械或異常行為。", how: "YOLO 影像辨識威脅信心值 ≥ 0.8 → 危險；0.5～0.8 → 警戒。", tags: ["影像辨識"] },
    "a-preset-crowd": { i: "users", t: "情境：尖峰人潮", what: "模擬月台與穿堂人潮擁擠，看路線如何自動避開人多的地方。", how: "人流密度＝影像人數 ÷ 監視面積（人/m²），依 SFPE 速度—密度關係換算成行走時間倍率，擁擠處成本自動提高。", tags: ["人流分流"] },
    "a-reset": { i: "reset", t: "重置", what: "清除所有危險狀態與感測資料，回到正常狀態。", how: "", tags: [] },
    "a-offline": { i: "wifiOff", t: "模擬核心伺服器斷線", what: "假裝伺服器壞掉，觀察民眾端是否仍能導引。", how: "伺服器對路線與狀態請求回應 503；民眾端偵測到後自動切換為「邊緣運算模式」，用手機本機的演算法繼續計算。", tags: ["容錯", "邊緣運算"] },
    "a-export": { i: "download", t: "去識別化統計匯出", what: "匯出「從哪裡出發 → 走哪個出口」的統計，供站方事後檢討動線。", how: "只存分鐘時間戳、起點區域與出口，不含任何個人識別；少於 k 筆的組合不揭露（k-匿名，預設 k=5）。", tags: ["隱私", "k-匿名"] },
    "a-map": { i: "layers", t: "3D 數位分身", what: "即時呈現全站狀態：紅色危險區（含火焰煙霧）、黃色警戒、橘色緩衝區、綠色箭頭為各區疏散方向。點任一區域可在右側檢視與設定。", how: "模型來自組員 SafePath（GLB），網格名稱與路網節點一致，因此可逐區上色；全站指引流向與民眾端使用同一套演算法即時計算。", tags: ["Three.js", "數位分身"] },
    "a-pv": { i: "route", t: "路線預覽", what: "站務人員可以查詢「從某個位置出發，系統會怎麼引導」，路線會顯示在地圖上。", how: "與民眾端相同的路徑運算，可切換一般／無障礙模式。", tags: [] },
    "a-exitload": { i: "chart", t: "出口負載（分流）", what: "目前各出口被分配到多少位正在導引的民眾，避免所有人擠向同一個出口。", how: "出口負載懲罰＝已指派人數 ÷ 出口流率（寬度 × 單位寬度流率），計入路徑成本，人多的出口會自動把後來的人導到別處。", tags: ["分流"] },
    "a-sel": { i: "eye", t: "節點檢視／人工設定", what: "顯示所選區域的狀態、融合分數與人流；站務人員可直接設定火災、威脅、警戒，或解除。", how: "人工設定優先於感測器判定；按「交回感測器判定」可恢復自動。", tags: ["人機協作"] },
    "a-sensor": { i: "sliders", t: "模擬感測資料", what: "用滑桿模擬攝影機（火焰、煙霧、威脅、人數）、偵煙器與溫度計的讀值，送出後看系統怎麼判定。", how: "送出後立即進行多感測器融合；感測器超過 30 秒沒有新資料會被視為離線，不參與判定（容錯）。", tags: ["Noisy-OR"] },
    "a-log": { i: "list", t: "事件紀錄", what: "所有警報、人工操作、設備離線都會記錄，供事後稽核。", how: "寫入資料庫 event_log 資料表；紅點＝危險、黃點＝警戒、綠點＝解除。", tags: ["稽核"] },
    // 模擬實驗
    "s-sc": { i: "flask", t: "模擬情境", what: "選擇要比較的災害情境（台北車站三種）。", how: "代理人模型：每 0.5 秒模擬每個人的移動，通道有寬度限制會排隊，人多會走慢。", tags: ["代理人模型"] },
    "s-run": { i: "play", t: "執行並播放", what: "同一批人、同一場災害，左邊用傳統逃生標示、右邊用本系統動態指引，同時播放比較。", how: "傳統組走最近出口，走到危險點旁才發現並停頓 8 秒改道；動態組每 2 秒依危險區、人流與出口負載重新規劃。", tags: [] },
    "s-cmp": { i: "chart", t: "重複 5 次統計", what: "換 5 組亂數種子各跑一次取平均，結果比單次播放更可信。", how: "", tags: ["統計"] },
    "s-result": { i: "chart", t: "實驗結果", what: "比較全員疏散時間、平均與 P90 時間、濃煙暴露量、各出口使用人數。", how: "綠色數字代表動態指引較好；「改善」欄為相對傳統指引的百分比。", tags: [] },
  };

  /* ---------- 說明面板 ---------- */
  const embedded = window.parent !== window;
  const KEY = "ae_help_on";
  let dock = null, on = false;

  function render(h) {
    return `<div class="hd-head"><span class="hd-ic">${icon(h.i || "info", 20)}</span><b>${h.t}</b></div>
      <div class="hd-sec"><span>可以做什麼</span><p>${h.what}</p></div>
      ${h.how ? `<div class="hd-sec how"><span>背後怎麼運作</span><p>${h.how}</p></div>` : ""}
      ${(h.tags || []).length ? `<div class="hd-tags">${h.tags.map(t => `<em>${t}</em>`).join("")}</div>` : ""}`;
  }
  function show(key) {
    const h = HELP[key]; if (!h) return;
    if (embedded) { root.parent.postMessage({ source: "ae-ui", type: "help", key }, location.origin); return; }
    if (!on || !dock) return;
    dock.querySelector(".hd-body").innerHTML = render(h);
    dock.classList.add("show", "flash");
    setTimeout(() => dock.classList.remove("flash"), 400);
  }
  function setOn(v, persist) {
    on = v;
    // 只有使用者自己按開關才記住；各頁的預設值不寫入，避免互相影響
    if (persist) try { localStorage.setItem(KEY, v ? "1" : "0"); } catch (e) { /* 忽略 */ }
    document.body.classList.toggle("help-on", v);
    if (dock) dock.classList.toggle("show", v);
    document.querySelectorAll("[data-help-toggle]").forEach(b => b.classList.toggle("on", v));
  }
  function initDock() {
    if (embedded) { document.body.classList.add("embedded"); return; }
    dock = document.createElement("aside");
    dock.className = "help-dock";
    dock.setAttribute("aria-live", "polite");
    dock.innerHTML = `<button class="hd-close" aria-label="關閉說明">${icon("x", 16)}</button>
      <div class="hd-body"><div class="hd-head"><span class="hd-ic">${icon("help", 20)}</span><b>功能說明</b></div>
      <div class="hd-sec"><p>點畫面上任何功能（有虛線框的地方），這裡會說明它<b>可以做什麼</b>，以及<b>背後怎麼運作</b>。</p></div></div>`;
    document.body.appendChild(dock);
    dock.querySelector(".hd-close").addEventListener("click", () => setOn(false, true));
    let saved = null;
    try { saved = localStorage.getItem(KEY); } catch (e) { /* 忽略 */ }
    const defOn = document.body.dataset.helpDefault === "on" && window.innerWidth >= 1100;
    setOn(saved == null ? defOn : saved === "1");
  }

  document.addEventListener("click", e => {
    const t = e.target.closest("[data-help-toggle]");
    if (t) { setOn(!on, true); return; }
    // 只回應使用者真的點擊（程式觸發的 click 例如展示腳本切換無障礙，不跳說明）
    const h = e.isTrusted && e.target.closest("[data-help]");
    if (h) show(h.dataset.help);
  }, true);

  function boot() { hydrate(); initDock(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();

  root.AEUI = { icon, hydrate, HELP, show, render, embedded };
})(this);
