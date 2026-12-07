"""
多感測器資料融合（影像 + 煙霧 + 溫度）與危險判定

各來源先轉為 0~1 的「事件機率」，再以 Noisy-OR 融合：
    P(fire) = 1 − Π(1 − w_i · p_i)
並加入「交叉驗證」規則以降低單一感測器誤報：
    P ≥ 0.70 且 ≥ 2 個獨立來源 p_i > 0.3  → danger（確認火災/濃煙，自路網剔除）
    P ≥ 0.70 但僅 1 個來源                → warning（待確認，路徑成本提高）
    0.40 ≤ P < 0.70                       → warning
影像威脅（YOLO 偵測持械/異常行為信心值）：≥0.80 → danger；0.50~0.80 → warning
人流密度：YOLO 人數 / 監視範圍面積（人/m²），提供給路徑演算作擁擠加權。
感測資料超過 STALE_S 秒未更新 → 視為離線，不參與融合並回報設備異常（容錯）。
"""
import time

STALE_S = 30

W_CAM_FIRE, W_CAM_SMOKE = 0.9, 0.8


def clamp01(x):
    return max(0.0, min(1.0, x))


def smoke_prob(obscuration):
    """光電式偵煙器減光率 (%/m)：2 以下正常，8 以上視為確定濃煙"""
    return clamp01((obscuration - 2.0) / 6.0)


def temp_prob(temp_c):
    """定溫/差動式概念：40°C 以下正常，70°C 以上視為確定火源"""
    return clamp01((temp_c - 40.0) / 30.0)


def fuse_node(readings, now=None, area=100.0):
    """
    readings: {"camera": {...,"ts":..}, "smoke": {"obscuration":..,"ts":..}, "temp": {"celsius":..,"ts":..}}
    回傳 dict(level, type, score, sources, density, offline)
    """
    now = now or time.time()
    offline, probs = [], {}
    density = None
    threat = 0.0
    cam = readings.get("camera")
    if cam:
        if now - cam.get("ts", now) > STALE_S:
            offline.append("camera")
        else:
            probs["camera_fire"] = W_CAM_FIRE * clamp01(cam.get("fire_conf", 0))
            probs["camera_smoke"] = W_CAM_SMOKE * clamp01(cam.get("smoke_conf", 0))
            threat = clamp01(cam.get("threat_conf", 0))
            if cam.get("person_count") is not None:
                density = round(cam["person_count"] / max(area, 1.0), 2)
    sm = readings.get("smoke")
    if sm:
        if now - sm.get("ts", now) > STALE_S:
            offline.append("smoke")
        else:
            probs["smoke_detector"] = smoke_prob(sm.get("obscuration", 0))
    tp = readings.get("temp")
    if tp:
        if now - tp.get("ts", now) > STALE_S:
            offline.append("temp")
        else:
            probs["temperature"] = temp_prob(tp.get("celsius", 25))

    # 影像的火焰與煙霧同屬一支攝影機，交叉驗證時只算一個獨立來源
    indep = {
        "camera": max(probs.get("camera_fire", 0), probs.get("camera_smoke", 0)),
        "smoke_detector": probs.get("smoke_detector", 0),
        "temperature": probs.get("temperature", 0),
    }
    p_not = 1.0
    for p in probs.values():
        p_not *= (1 - p)
    score = round(1 - p_not, 3)
    agreeing = [k for k, v in indep.items() if v > 0.3]

    level, htype, note = None, None, ""
    if score >= 0.7 and len(agreeing) >= 2:
        level, htype, note = "danger", "fire", "多感測器交叉確認"
    elif score >= 0.7:
        level, htype, note = "warning", "fire", "單一來源觸發，待交叉確認"
    elif score >= 0.4:
        level, htype, note = "warning", "smoke", "疑似煙霧"
    if threat >= 0.8:
        level, htype, note = "danger", "threat", "影像偵測威脅（持械/異常行為）"
    elif threat >= 0.5 and level is None:
        level, htype, note = "warning", "threat", "影像疑似威脅"
    return {
        "level": level, "type": htype, "score": score, "threat": round(threat, 3),
        "sources": agreeing, "density": density, "offline": offline, "note": note,
    }
