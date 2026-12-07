/*
 * 雲端版核心引擎（Cloudflare Durable Object）— 對應 server/app.py 的 Engine
 *
 * 全站只有一個 Engine 實例（idFromName("station")），所有民眾端與管制後台共用同一份即時狀態：
 *   感測融合 → 危險區域 → 路徑運算（與 web/js/graph.js 同一套演算法）→ 長輪詢推播
 * 事件紀錄與路徑紀錄寫入 Durable Object 內建的 SQLite；即時狀態放在記憶體，
 * 長時間無人使用時 Cloudflare 會回收實例，狀態即自動重置（展示用途足夠）。
 */
import { DurableObject } from "cloudflare:workers";
import EscapeGraph from "../../web/js/graph.js";
import { fuseNode } from "./fusion.js";
import MAP from "./station.json";

const SESSION_TTL = 90;      // 秒；超過未回報的使用者不計入出口負載
const WATCHDOG_MS = 5000;    // 感測器逾時檢查週期
const MAX_EVENTS = 2000;

const SCENARIO_PRESETS = {
  fire: [["D3", "camera", { fire_conf: 0.86, smoke_conf: 0.7, person_count: 30 }],
    ["D3", "smoke", { obscuration: 9.5 }], ["D3", "temp", { celsius: 78 }]],
  false_alarm: [["C1", "smoke", { obscuration: 12 }]],
  attack: [["C3", "camera", { threat_conf: 0.92, person_count: 45 }]],
  crowd: [["P1", "camera", { person_count: 330 }], ["D1", "camera", { person_count: 260 }],
    ["C1", "camera", { person_count: 300 }]],
};

// 場域資料有定義情境預設（台北車站）就用場域的，否則用示範站的
const PRESETS = (MAP.meta && MAP.meta.presets) || SCENARIO_PRESETS;

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const now = () => Date.now() / 1000;
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" },
});

export class Engine extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS event_log (
      event_id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL NOT NULL, kind TEXT, message TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS route_log (
      log_id INTEGER PRIMARY KEY AUTOINCREMENT, ts_minute INTEGER NOT NULL, from_node TEXT NOT NULL,
      target_node TEXT, mode TEXT, computed_by TEXT, eta_s REAL)`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS idx_route_min ON route_log(ts_minute)");
    this.graph = EscapeGraph.buildGraph(MAP);
    this.readings = {};        // node -> {sensor_type: reading}
    this.fused = {};           // node -> fusion result
    this.manual = {};          // node -> {level, type, note}（level=null 代表人工解除）
    this.manualDensity = {};
    this.sessions = new Map(); // 匿名 session -> [target, ts]
    this.version = Math.floor(Date.now() / 1000) % 100000 * 10 + 1;  // 實例重啟後版本號不會倒退成舊值
    this.offline = false;
    this.waiters = new Set();
    this.cache = new Map();
    this.logEvent("system", "系統啟動（雲端）");
  }

  /* ---------- 狀態 ---------- */
  hazards() {
    const out = {};
    for (const n of Object.keys(this.graph.nodes)) {
      if (n in this.manual) {
        const m = this.manual[n];
        if (m.level) out[n] = { level: m.level, type: m.type, source: "manual", score: 1.0, note: m.note || "管制人員設定" };
        continue;
      }
      const f = this.fused[n];
      if (f && f.level) out[n] = { level: f.level, type: f.type, source: f.sources.join("+") || "camera", score: Math.max(f.score, f.threat), note: f.note };
    }
    return out;
  }
  density() {
    const d = {};
    Object.entries(this.fused).forEach(([n, f]) => { if (f.density != null) d[n] = f.density; });
    return Object.assign(d, this.manualDensity);
  }
  elevatorsEnabled(hz) {
    return !Object.values(hz || this.hazards()).some(h => h.type === "fire" || h.type === "smoke");
  }
  exitLoad() {
    const t = now(), load = {};
    for (const [sid, [tgt, ts]] of this.sessions) {
      if (t - ts > SESSION_TTL) this.sessions.delete(sid);
      else if (tgt) load[tgt] = (load[tgt] || 0) + 1;
    }
    return load;
  }
  snapshot() {
    const hz = this.hazards();
    const sensors = {};
    Object.entries(this.fused).forEach(([n, f]) => { sensors[n] = { offline: f.offline, score: f.score, threat: f.threat }; });
    return {
      version: this.version, ts: now(), hazards: hz, density: this.density(),
      elevators_enabled: this.elevatorsEnabled(hz), exit_load: this.exitLoad(), sensors, offline: this.offline,
    };
  }
  bump(reason) {
    this.version += 1;
    this.cache.clear();
    this.waiters.forEach(w => w());
    this.waiters.clear();
    this.logEvent("state", reason);
  }
  waitChange(since, timeoutS) {
    if (this.version !== since) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); this.waiters.delete(done); resolve(); };
      const timer = setTimeout(done, timeoutS * 1000);
      this.waiters.add(done);
    });
  }
  logEvent(kind, message) {
    this.sql.exec("INSERT INTO event_log(ts, kind, message) VALUES (?,?,?)", now(), kind, message);
    this.sql.exec("DELETE FROM event_log WHERE event_id <= (SELECT MAX(event_id) FROM event_log) - ?", MAX_EVENTS);
  }

  /* ---------- 感測 ---------- */
  async ingestMany(items) {
    for (const it of items) {
      if (!(it.node in this.graph.nodes)) throw new HttpError(404, `not found: '${it.node}'`);
      if (!["camera", "smoke", "temp"].includes(it.sensor)) throw new HttpError(400, "sensor 必須為 camera / smoke / temp");
    }
    const touched = [];
    for (const it of items) {
      const values = it.values || {};
      const ts = Number(values.ts) || now();
      const rec = Object.assign({}, values, { ts });
      const byType = this.readings[it.node] = this.readings[it.node] || {};
      const cur = byType[it.sensor];
      if (!cur || cur.ts <= ts) byType[it.sensor] = rec;   // 補傳的舊資料不覆蓋較新的讀值
      if (!touched.includes(it.node)) touched.push(it.node);
    }
    touched.forEach(n => this.refuse(n));
    // 感測器逾時檢查（取代本機版的 watchdog 執行緒）
    if (await this.ctx.storage.getAlarm() == null) await this.ctx.storage.setAlarm(Date.now() + WATCHDOG_MS);
  }
  refuse(node) {
    const old = this.fused[node] || {};
    const nw = fuseNode(this.readings[node] || {}, now(), this.graph.nodes[node].area);
    this.fused[node] = nw;
    const lvChanged = old.level !== nw.level || old.type !== nw.type;
    const densChanged = old.density !== nw.density;
    const offChanged = JSON.stringify(old.offline) !== JSON.stringify(nw.offline);
    if (lvChanged && !(node in this.manual)) {
      const name = this.graph.nodes[node].name;
      this.logEvent("fusion", `${name}：${nw.level || "解除"} ${nw.type || ""}（${nw.note}，分數 ${nw.score}）`);
    }
    if (offChanged && nw.offline.length) this.logEvent("device", `${this.graph.nodes[node].name} 感測器離線：${nw.offline.join(",")}`);
    if (lvChanged || densChanged || offChanged) this.bump(`感測更新 ${this.graph.nodes[node].name}`);
  }
  async alarm() {
    Object.keys(this.readings).forEach(n => this.refuse(n));
    // 仍有尚未逾時的讀值才繼續排程
    const t = now();
    const live = Object.values(this.readings).some(r => Object.values(r).some(v => t - v.ts <= 40));
    if (live) await this.ctx.storage.setAlarm(Date.now() + WATCHDOG_MS);
  }

  /* ---------- 人工設定 ---------- */
  setManual(node, level, type, note) {
    if (!(node in this.graph.nodes)) throw new HttpError(404, `not found: '${node}'`);
    if (level === "auto") delete this.manual[node];
    else {
      const lv = level == null || level === "clear" ? null : level;
      if (![null, "danger", "warning"].includes(lv)) throw new HttpError(400, "level 必須為 danger / warning / clear / auto");
      this.manual[node] = { level: lv, type: type || null, note: note || "管制人員設定" };
    }
    this.bump(`人工設定 ${this.graph.nodes[node].name} → ${level} ${type || ""}`);
  }
  setDensity(node, dens) {
    if (dens == null) delete this.manualDensity[node]; else this.manualDensity[node] = Number(dens);
    this.bump(`人流密度 ${node} = ${dens}`);
  }
  reset() {
    this.readings = {}; this.fused = {}; this.manual = {}; this.manualDensity = {};
    this.sessions.clear();
    this.bump("系統重置");
  }

  /* ---------- 路徑 ---------- */
  route(start, mode = "normal", sid) {
    if (!(start in this.graph.nodes)) throw new HttpError(404, `not found: '${start}'`);
    const load = this.exitLoad();
    const st = { hazards: this.hazards(), density: this.density(), exit_load: load };
    st.elevators_enabled = this.elevatorsEnabled(st.hazards);
    const key = `${this.version}|${mode}|${JSON.stringify(load)}`;
    let solved = this.cache.get(key);
    if (!solved) { solved = EscapeGraph.solve(this.graph, st, mode); this.cache.clear(); this.cache.set(key, solved); }
    const r = EscapeGraph.routeFrom(this.graph, st, start, mode, solved);
    r.version = this.version;
    r.computed_by = "server";
    if (sid) this.sessions.set(String(sid).slice(0, 64), [r.ok ? r.target : null, now()]);
    this.sql.exec("INSERT INTO route_log(ts_minute, from_node, target_node, mode, computed_by, eta_s) VALUES (?,?,?,?,?,?)",
      Math.floor(now() / 60), start, r.target || null, mode, "server", r.eta_s ?? null);
    if (r.need_assistance || (mode === "accessible" && !r.ok)) this.logEvent("assist", `無障礙待援通報：${this.graph.nodes[start].name} 有民眾需協助撤離`);
    return r;
  }
  heatmap(minutes, k) {
    const since = Math.floor(now() / 60) - minutes;
    const rows = this.sql.exec(
      "SELECT from_node, target_node, COUNT(*) AS c FROM route_log WHERE ts_minute>=? GROUP BY from_node, target_node", since).toArray();
    // 去識別化匯出：少於 k 筆的組合不揭露（k-匿名）
    return {
      window_minutes: minutes, k_anonymity: k,
      rows: rows.filter(r => r.c >= k).map(r => ({ from: r.from_node, target: r.target_node, count: r.c })),
      suppressed_count: rows.filter(r => r.c < k).reduce((s, r) => s + r.c, 0),
    };
  }

  /* ---------- HTTP ---------- */
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname, q = Object.fromEntries(url.searchParams);
    try {
      if (request.method === "GET") return await this.get(path, q);
      if (request.method === "POST") {
        const text = await request.text();
        if (text.length > 1_000_000) throw new HttpError(400, "payload too large");
        let body;
        try { body = text ? JSON.parse(text) : {}; } catch (e) { throw new HttpError(400, "invalid JSON"); }
        return await this.post(path, body);
      }
      return json({ error: "method not allowed" }, 405);
    } catch (e) {
      return json({ error: e.message }, e.status || 400);
    }
  }

  async get(path, q) {
    if (path === "/api/health") return json({ ok: true, version: this.version, offline: this.offline });
    if (this.offline && (path === "/api/route" || path === "/api/state")) return json({ error: "核心伺服器模擬斷線中" }, 503);
    if (path === "/api/map") return json(MAP);
    if (path === "/api/state") {
      const since = parseInt(q.since || "0", 10), wait = Math.min(parseFloat(q.wait || "0") || 0, 25);
      if (wait && since) await this.waitChange(since, wait);
      if (this.offline) return json({ error: "核心伺服器模擬斷線中" }, 503);
      return json(this.snapshot());
    }
    if (path === "/api/route") {
      if (!q.from) throw new HttpError(400, "missing from");
      return json(this.route(q.from, q.mode || "normal", q.sid));
    }
    if (path === "/api/events") {
      const limit = Math.max(1, Math.min(parseInt(q.limit || "50", 10) || 50, 500));
      return json(this.sql.exec("SELECT ts, kind, message FROM event_log ORDER BY event_id DESC LIMIT ?", limit).toArray());
    }
    if (path === "/api/export/heatmap") return json(this.heatmap(parseInt(q.minutes || "60", 10), parseInt(q.k || "5", 10)));
    if (path === "/api/session") return json({ sid: crypto.randomUUID().replace(/-/g, "") });
    return json({ error: "unknown endpoint" }, 404);
  }

  async post(path, body) {
    if (path === "/api/sensor") {
      await this.ingestMany(Array.isArray(body) ? body : [body]);
      return json({ ok: true, version: this.version });
    }
    if (path === "/api/hazard") {
      this.setManual(body.node, body.level, body.type, body.note);
      return json({ ok: true, version: this.version });
    }
    if (path === "/api/density") {
      this.setDensity(body.node, body.density);
      return json({ ok: true, version: this.version });
    }
    if (path === "/api/reset") { this.reset(); return json({ ok: true, version: this.version }); }
    if (path === "/api/preset") {
      const p = PRESETS[body.name];
      if (!p) throw new HttpError(404, `not found: '${body.name}'`);
      await this.ingestMany(p.map(([node, sensor, values]) => ({ node, sensor, values: Object.assign({}, values) })));
      return json({ ok: true, version: this.version });
    }
    if (path === "/api/admin/offline") {
      this.offline = !!body.on;
      this.logEvent("system", this.offline ? "模擬核心伺服器斷線" : "核心伺服器恢復連線");
      this.bump("offline 切換");
      return json({ ok: true, offline: this.offline });
    }
    if (path === "/api/simulate") return json({ error: "雲端版的疏散模擬在瀏覽器內執行，請使用模擬實驗頁面" }, 404);
    return json({ error: "unknown endpoint" }, 404);
  }
}
