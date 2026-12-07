# AI智能運算逃生系統（MVP 原型）

114 學年度第 2 學期 資訊管理學系專題 B04 組（許坤瓏、關秉程）

應用場域：**台北車站**（B1 地下連通層／Y、Z、K 區地下街、B2 板南線大廳、B3 板南線月台、B4 淡水信義線月台，共 41 個地面出口）。
台北車站的 3D 模型與拓樸資料來自本組組員製作的 **SafePath**（`web/models/taipei_station.glb`、`server/stations/safepath_topology.json`），
由 `python -m server.stations.import_safepath` 轉換成本系統路網（`server/stations/taipei.json`）。原「示範地下轉乘站」保留給自動化測試（`--station demo`）。
系統定位：**場域內部使用之輔助系統**，不直接串接公部門（110/119、細胞廣播）。

## 一、快速開始

只需要 **Python 3.9 以上**，不必安裝任何套件（全部使用 Python 標準函式庫）。

```bash
# Windows：雙擊 start.bat
# macOS / Linux：
./start.sh
# 或
python -m server.app --port 8000
```

開啟瀏覽器：

| 頁面 | 網址 | 用途 |
|---|---|---|
| 首頁 | http://localhost:8000/ | 功能入口、柱位 QR Code 定位連結 |
| **展示模式** | http://localhost:8000/demo.html | **專題展示用**：左邊可操作的手機畫面、右邊逐步展示腳本與說明；點手機上的功能，旁邊即時解說它能做什麼、背後怎麼運作 |
| 民眾端 | http://localhost:8000/user.html（預設位置：B3 板南線月台） | 手機逃生導引（箭頭 / AR / 語音 / 震動 / 無障礙） |
| 管制後台 | http://localhost:8000/admin.html | 感測融合、人工設定危險區、全站指引流向、事件紀錄 |
| 模擬實驗 | http://localhost:8000/sim.html | 傳統靜態指引 vs 動態指引 疏散模擬比較 |

**用手機展示**：手機與電腦連同一個 Wi-Fi，手機開 `http://<電腦IP>:8000/user.html`。
AR 相機需要 HTTPS 或 localhost 才能開啟；若用 IP 連線，AR 畫面會以無相機背景顯示箭頭（功能其餘皆正常）。
可用 `ngrok http 8000` 之類工具取得 HTTPS 網址展示相機 AR。

### 雲端版（Cloudflare Workers）

線上網址：https://ai-escape-system.ai-escape-system-cloud.workers.dev/

| 元件 | 本機版 | 雲端版 |
|---|---|---|
| 網頁 | `web/`（Python 提供） | 同一份 `web/`（Workers Static Assets） |
| 即時狀態、感測融合、路徑、長輪詢 | `server/app.py` | `cloud/src/engine.js`（Durable Object，全站共用一個實例） |
| 路徑演算法 | `server/routing.py` | `web/js/graph.js`（與 Python 版一致，測試會比對） |
| 疏散模擬 | 瀏覽器內執行 `web/js/simulation.js` | 同左 |
| 資料庫 | SQLite（`data/`） | Durable Object 內建 SQLite（事件、路徑紀錄） |

更新部署（需 Node.js）：

```bash
cd cloud
npm install                 # 第一次
python build_data.py        # 修改 server/station.py 後才需要
npx wrangler dev            # 本機測試 http://localhost:8787
npx wrangler deploy         # 部署到雲端（第一次需 npx wrangler login）
# 場域資料改了：python -m server.stations.import_safepath && python cloud/build_data.py
```

注意：雲端網址公開，任何人都能操作管制後台；長時間無人使用時即時狀態會自動重置。

## 二、建議展示流程（約 3 分鐘）

最簡單的方式：開啟 **展示模式**（`demo.html`），照右邊「展示腳本」1～7 步依序按「執行」，每一步都附說明；
也可以直接點手機畫面上的任何功能，右邊會說明用途。管制後台與模擬實驗頁右上角的「功能說明」打開後，點任何功能也會跳出說明。

手動展示流程：

1. 左邊開「管制後台」、右邊（或手機）開「民眾端」，位置用預設的 `B3 板南線月台`。
2. 後台按 **🔥 火災**（B2 板南線大廳中央）→ 民眾端約 1 秒內出現警報、「路線已重新規劃」，改走西側電扶梯上 B1、由 M4 出站（避開 B2 大廳中央）。
   3D 地圖左下角可切換「合起來／總覽／單一樓層」，按 B2 只看板南線大廳最清楚。
3. 後台按 **💨 單一偵煙器誤報** → 只列為「警戒（待交叉確認）」，不會封鎖路線 → 說明多感測器交叉驗證。
4. 民眾端開 **♿ 無障礙** → 平時搭 1／6 號電梯經 M2／M4（附電梯）出站；火災時電梯停用，提示就地等待站務人員協助。
5. 後台按 **📴 模擬核心伺服器斷線** → 民眾端顯示「邊緣運算模式」，仍能在手機本機計算路線。
6. 打開「模擬實驗」，選情境三、10× 播放，對照兩種指引的疏散時間與出口分流。

## 三、系統架構

```
[攝影機/偵煙器/溫度計] → edge/edge_node.py（邊緣節點：YOLOv8 辨識＋本地融合判斷＋斷線暫存補傳）
                                   │ 只上傳人數與信心值（不傳影像）
                                   ▼
                    server/app.py 核心伺服器
                    ├ fusion.py   多感測器融合（Noisy-OR＋交叉驗證＋逾時離線偵測）
                    ├ routing.py  動態 Dijkstra（危險剔除、人流加權、出口負載分流、無障礙/待援）
                    ├ simulation.py 代理人疏散模擬
                    └ db.py       SQLite（去識別化紀錄、k-匿名匯出）
                                   │ 長輪詢即時推播（狀態改變 <0.1 秒送達）
                                   ▼
                    web/ 民眾端（graph.js 同演算法 → 斷線時手機本機運算）
```

### 三層降級（Fallback）機制
| 等級 | 條件 | 行為 |
|---|---|---|
| L0 正常 | 核心伺服器可連線 | 伺服器即時運算（含出口負載分流） |
| L1 邊緣運算 | 核心伺服器斷線 | 手機以最後取得的地圖＋危險狀態，用 graph.js 在本機計算 |
| L2 最後有效路徑 | 連地圖都沒有 | 顯示最後一次成功取得的路線 |
| L3 靜態指引 | 完全無資料 | 提示依現場綠色出口標示與站務人員指示 |

邊緣節點（edge_node.py）斷線時也會在本地維持警報，並暫存最多 500 筆資料，恢復後補傳。

## 四、邊緣節點（選用）

```bash
# 模擬模式（不需攝影機）
python -m edge.edge_node --node C5 --simulate fire
# 真實 YOLOv8（需 pip install ultralytics opencv-python，火焰/煙霧需自訓權重）
python -m edge.edge_node --node P3 --camera 0 --weights fire_smoke_yolov8n.pt
```

## 五、測試

```bash
python -m unittest discover -s tests -t .        # 21 項單元/整合測試（含前後端演算法一致性）
python loadtest/load_test.py --users 50 100 200  # 壓力測試（標準函式庫版）
jmeter -n -t loadtest/escape_system_test.jmx -Jusers=200 -Jduration=60 -l result.jtl -e -o report
```

## 六、主要 API

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | /api/map | 場域數位地圖（節點/通道/參數） |
| GET | /api/state?since=v&wait=15 | 即時狀態（長輪詢） |
| GET | /api/route?from=P3&mode=normal\|accessible&sid= | 取得逃生路線 |
| POST | /api/sensor | 上傳感測資料（可批次） |
| POST | /api/hazard | 人工設定 danger / warning / clear / auto |
| POST | /api/preset | 載入展示情境 fire / false_alarm / attack / crowd |
| POST | /api/simulate | 疏散模擬 |
| GET | /api/export/heatmap?k=5 | 去識別化統計匯出（k-匿名） |

## 七、檔案結構

```
server/   核心伺服器（station 場域地圖、routing 路徑、fusion 融合、simulation 模擬、db 資料庫、app 主程式）
web/      前端（index / user / admin / sim 與 js、css）
          js/map3d.js 3D 數位分身（可切換 2D）；vendor/three.min.js 為內建 Three.js r128，離線也能顯示 3D
cloud/    雲端版（Cloudflare Workers + Durable Object）
edge/     邊緣節點程式
loadtest/ 壓力測試（Python 版、JMeter .jmx）
tests/    自動化測試
data/     執行後自動建立的 SQLite 資料庫
```
