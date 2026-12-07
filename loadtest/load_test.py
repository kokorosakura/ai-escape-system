"""
壓力測試（Python 標準函式庫版，與 JMeter 測試計畫 escape_system_test.jmx 情境相同）

模擬 N 位民眾同時使用：每位虛擬使用者持續送出
  80% GET /api/route?from=<隨機位置>&sid=<匿名ID>   （取得逃生路線）
  20% GET /api/state                                 （取得即時狀態）
並在測試中途觸發火災，量測「危險狀態變更 → 長輪詢用戶收到更新」的推播延遲。

用法：python loadtest/load_test.py --base http://localhost:8000 --users 50 100 200 --duration 20
"""
import argparse
import http.client
import json
import random
import statistics
import threading
import time
import urllib.parse
import urllib.request

NODES = ["C1", "C2", "C3", "C4", "C5", "G1", "G2", "D1", "D2", "D3", "D4", "T1", "T2", "T3",
         "P1", "P2", "P3", "P4", "P5"]


def worker(host, port, stop, lat, errs, uid):
    conn = http.client.HTTPConnection(host, port, timeout=10)
    rng = random.Random(uid)
    sid = f"lt{uid:05d}"
    while not stop.is_set():
        if rng.random() < 0.8:
            path = f"/api/route?from={rng.choice(NODES)}&sid={sid}&mode={'accessible' if rng.random() < 0.05 else 'normal'}"
        else:
            path = "/api/state"
        t0 = time.perf_counter()
        try:
            conn.request("GET", path)
            r = conn.getresponse()
            r.read()
            if r.status != 200:
                errs.append(r.status)
            else:
                lat.append((time.perf_counter() - t0) * 1000)
        except Exception as e:  # noqa
            errs.append(type(e).__name__)
            conn.close()
            conn = http.client.HTTPConnection(host, port, timeout=10)
    conn.close()


def post(base, path, body):
    req = urllib.request.Request(base + path, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(req, timeout=10).read())


def push_latency(base, samples=5):
    """量測：送出危險狀態 → 長輪詢中的用戶端收到新版本 的時間"""
    out = []
    for i in range(samples):
        v = json.loads(urllib.request.urlopen(base + "/api/state", timeout=10).read())["version"]
        got = {}

        def waiter():
            s = json.loads(urllib.request.urlopen(f"{base}/api/state?since={v}&wait=10", timeout=15).read())
            got["t"] = time.perf_counter()
            got["v"] = s["version"]
        th = threading.Thread(target=waiter)
        th.start()
        time.sleep(0.2)
        t0 = time.perf_counter()
        post(base, "/api/hazard", {"node": "C3", "level": "danger" if i % 2 == 0 else "clear", "type": "threat"})
        th.join()
        out.append((got["t"] - t0) * 1000)
    post(base, "/api/hazard", {"node": "C3", "level": "auto"})
    return out


def run_level(base, users, duration):
    u = urllib.parse.urlparse(base)
    stop, lat, errs = threading.Event(), [], []
    ths = [threading.Thread(target=worker, args=(u.hostname, u.port or 80, stop, lat, errs, i), daemon=True)
           for i in range(users)]
    for t in ths:
        t.start()
    time.sleep(duration / 2)
    post(base, "/api/preset", {"name": "fire"})       # 中途觸發火災 → 路徑全面重算
    push = push_latency(base, 3)
    time.sleep(duration / 2)
    stop.set()
    for t in ths:
        t.join(timeout=15)
    post(base, "/api/reset", {})
    lat.sort()
    n = len(lat)
    pct = lambda p: round(lat[min(n - 1, int(p / 100 * n))], 1) if n else None  # noqa: E731
    return {
        "users": users, "duration_s": duration, "requests": n + len(errs),
        "throughput_rps": round((n + len(errs)) / duration, 1),
        "avg_ms": round(statistics.mean(lat), 1) if n else None,
        "p50_ms": pct(50), "p95_ms": pct(95), "p99_ms": pct(99), "max_ms": round(lat[-1], 1) if n else None,
        "error_rate_pct": round(len(errs) / max(1, n + len(errs)) * 100, 2),
        "push_latency_ms": [round(x, 1) for x in push],
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://localhost:8000")
    ap.add_argument("--users", type=int, nargs="+", default=[50, 100, 200])
    ap.add_argument("--duration", type=int, default=20)
    ap.add_argument("--out", default=None)
    a = ap.parse_args()
    post(a.base, "/api/reset", {})
    results = []
    for n in a.users:
        r = run_level(a.base, n, a.duration)
        results.append(r)
        print(json.dumps(r, ensure_ascii=False))
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            json.dump(results, f, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
