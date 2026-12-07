"""
把 server/station.py 的場域數位地圖匯出成 cloud/src/station.json，供雲端版（Cloudflare Workers）使用。
修改 station.py 後重新執行一次即可：  python cloud/build_data.py
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from server import station  # noqa: E402

out = os.path.join(ROOT, "cloud", "src", "station.json")
with open(out, "w", encoding="utf-8") as f:
    json.dump(station.map_payload(), f, ensure_ascii=False, indent=1)
print("已輸出", out)
