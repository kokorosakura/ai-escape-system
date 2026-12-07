"""
站內邊緣節點（Edge Node）

職責：
 1. 讀取攝影機影像，以 YOLOv8 偵測人數／火焰／煙霧（需另行安裝 ultralytics 與訓練好的權重）；
    若未安裝或無攝影機，改用「模擬模式」產生感測資料，方便展示。
 2. 在本地先做多感測融合判斷（與伺服器相同的 fusion 模組），危險時立即觸發本地警報，
    不必等待雲端回應 → 縮短反應時間。
 3. 將結構化結果（非原始影像）上傳核心伺服器；若網路中斷，暫存於本地佇列，恢復後補傳（容錯）。
    上傳內容僅包含人數與信心值，不傳送影像畫面，符合個資最小化原則。

用法：
  python -m edge.edge_node --node C3 --simulate fire
  python -m edge.edge_node --node P3 --camera 0 --weights fire_smoke_yolov8n.pt
"""
import argparse
import json
import math
import os
import random
import sys
import time
import urllib.error
import urllib.request
from collections import deque

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from server import fusion  # noqa: E402

QUEUE_MAX = 500


class YoloSource:
    """YOLOv8 影像來源（選用）。person 類別來自 COCO 預訓練權重；fire/smoke 需自訂資料集訓練。"""

    def __init__(self, camera, weights):
        from ultralytics import YOLO  # 延遲匯入：未安裝時自動退回模擬模式
        import cv2
        self.cv2 = cv2
        self.person_model = YOLO("yolov8n.pt")
        self.fire_model = YOLO(weights) if weights else None
        self.cap = cv2.VideoCapture(camera)

    def read(self):
        ok, frame = self.cap.read()
        if not ok:
            raise RuntimeError("camera read failed")
        r = self.person_model(frame, classes=[0], verbose=False)[0]
        people = len(r.boxes)
        fire = smoke = 0.0
        if self.fire_model:
            fr = self.fire_model(frame, verbose=False)[0]
            for b in fr.boxes:
                name = fr.names[int(b.cls)]
                if name == "fire":
                    fire = max(fire, float(b.conf))
                elif name == "smoke":
                    smoke = max(smoke, float(b.conf))
        return {"person_count": people, "fire_conf": round(fire, 3), "smoke_conf": round(smoke, 3), "threat_conf": 0.0}


class SimSource:
    """模擬感測資料：normal / fire / crowd / attack"""

    def __init__(self, scenario, seed=0):
        self.s, self.t0, self.rng = scenario, time.time(), random.Random(seed)

    def read(self):
        t = time.time() - self.t0
        n = lambda s: self.rng.gauss(0, s)  # noqa: E731
        cam = {"person_count": max(0, int(40 + n(5))), "fire_conf": 0.0, "smoke_conf": 0.0, "threat_conf": 0.0}
        smoke, temp = max(0.0, 0.5 + n(0.2)), 26 + n(0.5)
        if self.s == "fire" and t > 5:
            k = min(1.0, (t - 5) / 20)          # 20 秒內火勢逐步成長
            cam.update(fire_conf=round(0.9 * k, 2), smoke_conf=round(0.8 * k, 2))
            smoke, temp = 1 + 10 * k, 26 + 55 * k
        elif self.s == "crowd":
            cam["person_count"] = int(80 + 200 * (0.5 + 0.5 * math.sin(t / 10)))
        elif self.s == "attack" and t > 5:
            cam.update(threat_conf=0.9, person_count=int(60 + n(10)))
        return cam, {"obscuration": round(smoke, 2)}, {"celsius": round(temp, 1)}


def post(server, payload, timeout=2):
    req = urllib.request.Request(server + "/api/sensor", data=json.dumps(payload).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def main():
    ap = argparse.ArgumentParser(description="AI智能運算逃生系統 邊緣節點")
    ap.add_argument("--server", default="http://localhost:8000")
    ap.add_argument("--node", required=True, help="此節點負責的場域節點編號，例如 C3")
    ap.add_argument("--interval", type=float, default=1.0)
    ap.add_argument("--camera", default=None, help="攝影機編號或 RTSP 網址（使用 YOLOv8）")
    ap.add_argument("--weights", default=None, help="火焰/煙霧 YOLOv8 權重檔")
    ap.add_argument("--simulate", default="normal", choices=["normal", "fire", "crowd", "attack"])
    ap.add_argument("--area", type=float, default=100.0, help="攝影機監視範圍面積 m²")
    a = ap.parse_args()

    src = None
    if a.camera is not None:
        try:
            cam = int(a.camera) if str(a.camera).isdigit() else a.camera
            src = YoloSource(cam, a.weights)
            print("[edge] 使用 YOLOv8 影像辨識")
        except Exception as e:  # noqa
            print(f"[edge] 無法啟用 YOLOv8（{e}），改用模擬模式")
    sim = SimSource(a.simulate) if src is None else None
    queue = deque(maxlen=QUEUE_MAX)
    last_level = None
    print(f"[edge] 節點 {a.node} 啟動，上傳至 {a.server}")

    while True:
        ts = time.time()
        if src:
            cam = src.read()
            smoke, temp = {"obscuration": 0.0}, {"celsius": 25.0}  # 實務上改接 Modbus/BACnet 偵煙器
        else:
            cam, smoke, temp = sim.read()
        batch = [
            {"node": a.node, "sensor": "camera", "values": dict(cam, ts=ts)},
            {"node": a.node, "sensor": "smoke", "values": dict(smoke, ts=ts)},
            {"node": a.node, "sensor": "temp", "values": dict(temp, ts=ts)},
        ]
        # 1) 本地融合判斷 → 立即本地警報（不依賴網路）
        local = fusion.fuse_node({"camera": batch[0]["values"], "smoke": batch[1]["values"],
                                  "temp": batch[2]["values"]}, now=ts, area=a.area)
        if local["level"] != last_level:
            tag = {"danger": "🚨 本地警報", "warning": "⚠ 本地警戒", None: "✓ 恢復正常"}[local["level"]]
            print(f"[edge] {tag}：{local['type'] or ''} 分數 {local['score']} {local['note']}")
            last_level = local["level"]
        # 2) 上傳；失敗則暫存，恢復後補傳
        queue.extend(batch)
        try:
            items = list(queue)
            post(a.server, items)
            queue.clear()
        except (urllib.error.URLError, OSError, TimeoutError):
            print(f"[edge] 核心伺服器無法連線，暫存 {len(queue)} 筆，改由本地判斷維持警報")
        time.sleep(a.interval)


if __name__ == "__main__":
    main()
