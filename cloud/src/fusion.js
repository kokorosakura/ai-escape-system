/*
 * 多感測器資料融合（影像 + 煙霧 + 溫度）與危險判定 — server/fusion.py 的 JavaScript 版
 *
 * 各來源先轉為 0~1 的「事件機率」，再以 Noisy-OR 融合：P(fire) = 1 − Π(1 − w_i · p_i)
 * 交叉驗證：P ≥ 0.70 且 ≥ 2 個獨立來源 p_i > 0.3 → danger；只有 1 個來源 → warning；0.40 ≤ P < 0.70 → warning
 * 影像威脅：≥ 0.80 → danger；0.50 ~ 0.80 → warning
 * 感測資料超過 STALE_S 秒未更新 → 視為離線，不參與融合
 */
export const STALE_S = 30;
const W_CAM_FIRE = 0.9, W_CAM_SMOKE = 0.8;

const clamp01 = x => Math.max(0, Math.min(1, x));
const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
const smokeProb = obs => clamp01((obs - 2.0) / 6.0);   // 減光率 %/m：2 以下正常，8 以上確定濃煙
const tempProb = c => clamp01((c - 40.0) / 30.0);       // 40°C 以下正常，70°C 以上確定火源

export function fuseNode(readings, now, area = 100) {
  now = now || Date.now() / 1000;
  const offline = [], probs = {};
  let density = null, threat = 0;
  const cam = readings.camera;
  if (cam) {
    if (now - (cam.ts ?? now) > STALE_S) offline.push("camera");
    else {
      probs.camera_fire = W_CAM_FIRE * clamp01(cam.fire_conf || 0);
      probs.camera_smoke = W_CAM_SMOKE * clamp01(cam.smoke_conf || 0);
      threat = clamp01(cam.threat_conf || 0);
      if (cam.person_count != null) density = round(cam.person_count / Math.max(area, 1), 2);
    }
  }
  const sm = readings.smoke;
  if (sm) {
    if (now - (sm.ts ?? now) > STALE_S) offline.push("smoke");
    else probs.smoke_detector = smokeProb(sm.obscuration || 0);
  }
  const tp = readings.temp;
  if (tp) {
    if (now - (tp.ts ?? now) > STALE_S) offline.push("temp");
    else probs.temperature = tempProb(tp.celsius ?? 25);
  }

  // 影像的火焰與煙霧同屬一支攝影機，交叉驗證時只算一個獨立來源
  const indep = {
    camera: Math.max(probs.camera_fire || 0, probs.camera_smoke || 0),
    smoke_detector: probs.smoke_detector || 0,
    temperature: probs.temperature || 0,
  };
  let pNot = 1;
  Object.values(probs).forEach(p => { pNot *= (1 - p); });
  const score = round(1 - pNot, 3);
  const agreeing = Object.keys(indep).filter(k => indep[k] > 0.3);

  let level = null, type = null, note = "";
  if (score >= 0.7 && agreeing.length >= 2) [level, type, note] = ["danger", "fire", "多感測器交叉確認"];
  else if (score >= 0.7) [level, type, note] = ["warning", "fire", "單一來源觸發，待交叉確認"];
  else if (score >= 0.4) [level, type, note] = ["warning", "smoke", "疑似煙霧"];
  if (threat >= 0.8) [level, type, note] = ["danger", "threat", "影像偵測威脅（持械/異常行為）"];
  else if (threat >= 0.5 && level == null) [level, type, note] = ["warning", "threat", "影像疑似威脅"];
  return { level, type, score, threat: round(threat, 3), sources: agreeing, density, offline, note };
}
