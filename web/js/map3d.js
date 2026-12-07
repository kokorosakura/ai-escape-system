/*
 * 場域 3D 數位分身（Three.js，民眾端 / 管制後台 / 模擬實驗 / 首頁共用）
 * 建築模型風格：淺色背景、清水模灰色樓板與矮牆、立體樓梯／電扶梯、出口雨遮
 * - 樓層顯示：「合起來」（依實際高程）／「總覽」（樓層拉開）／單一樓層
 * - 危險區火焰與煙霧粒子、光環、人流密度柱、逃生路線光帶與流動光點、全站指引流向
 * - 自製軌道相機（拖曳旋轉、滾輪/雙指縮放、右鍵/雙指平移），不依賴其他套件
 * EscapeMapView 另外包裝 3D / 平面圖切換；瀏覽器不支援 WebGL 時自動退回平面圖。
 */
(function (root) {
  const LEVEL_ORDER = ["B2", "B1", "G"];
  const LEVEL_NAME = { G: "地面層", B1: "大廳層", B2: "月台層" };
  const GAP = { stack: 6, explode: 14 };
  const C = {
    bg: 0xe9edf1, floor: 0xc5cad0, rim: 0x737a83, wall: 0x9aa1a9, stairs: 0x9299a2, escal: 0x7b838d,
    rail: 0x5b6470, roof: 0x4a525c, refuge: 0xd8cdfa, track: 0x6b7280, train: 0xf3f5f7,
    safe: 0x16a34a, safeLight: 0x22c55e, danger: 0xef4444, warning: 0xf59e0b, buffer: 0xfb923c,
    info: 0x2563eb, elev: 0x8b5cf6, glass: 0x9cc9e8,
  };
  const LV_FLOOR = { danger: 0xf19a9a, warning: 0xf6cf86, buffer: 0xf8c8a2 };
  const LV_COLOR = { danger: C.danger, warning: C.warning, buffer: C.buffer };

  function supported() {
    if (!root.THREE) return false;
    try {
      const c = document.createElement("canvas");
      return !!(window.WebGLRenderingContext && (c.getContext("webgl") || c.getContext("experimental-webgl")));
    } catch (e) { return false; }
  }

  let GLOW = null, TILE = null;
  function glowTexture() {
    if (GLOW) return GLOW;
    const c = document.createElement("canvas"); c.width = c.height = 64;
    const g = c.getContext("2d");
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, "rgba(255,255,255,1)");
    gr.addColorStop(0.4, "rgba(255,255,255,.55)");
    gr.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    GLOW = new THREE.CanvasTexture(c);
    return GLOW;
  }
  // 地磚紋理（每格約 2 公尺），讓樓板有建築模型的質感
  function tileImage() {
    if (TILE) return TILE;
    const c = document.createElement("canvas"); c.width = c.height = 128;
    const g = c.getContext("2d");
    g.fillStyle = "#ffffff"; g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 900; i++) {
      const v = 236 + Math.random() * 19 | 0;
      g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(Math.random() * 128, Math.random() * 128, 2, 2);
    }
    g.strokeStyle = "rgba(120,128,138,.35)"; g.lineWidth = 2;
    g.strokeRect(0, 0, 128, 128);
    TILE = c;
    return TILE;
  }
  function tileTexture(w, l) {
    const t = new THREE.CanvasTexture(tileImage());
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(Math.max(1, w / 2), Math.max(1, l / 2));
    t.anisotropy = 4;
    return t;
  }

  /* ---------- 粒子：火焰 / 煙霧 ---------- */
  function emitter(kind, pos, strength) {
    const fire = kind === "fire";
    const N = fire ? 90 : 60;
    const geo = new THREE.BufferGeometry();
    const P = new Float32Array(N * 3), Col = new Float32Array(N * 3);
    geo.setAttribute("position", new THREE.BufferAttribute(P, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(Col, 3));
    const mat = new THREE.PointsMaterial({
      size: fire ? 2.4 : 6.5, map: glowTexture(), vertexColors: true, transparent: true, depthWrite: false,
      opacity: fire ? 0.95 : 0.42 * strength,
    });
    const pts = new THREE.Points(geo, mat);
    pts.position.copy(pos);
    pts.frustumCulled = false;
    pts.renderOrder = 5;
    const life = new Float32Array(N), max = new Float32Array(N), vel = new Float32Array(N * 3);
    const spread = fire ? 2.4 : 3.5;
    function spawn(i, init) {
      const a = Math.random() * Math.PI * 2, r = Math.random() * spread;
      P[i * 3] = Math.cos(a) * r; P[i * 3 + 1] = fire ? 0.2 : 2 + Math.random() * 2; P[i * 3 + 2] = Math.sin(a) * r;
      vel[i * 3] = (Math.random() - 0.5) * (fire ? 0.8 : 1.6);
      vel[i * 3 + 1] = fire ? 3 + Math.random() * 4 : 1.2 + Math.random() * 1.5;
      vel[i * 3 + 2] = (Math.random() - 0.5) * (fire ? 0.8 : 1.6);
      max[i] = fire ? 0.6 + Math.random() * 0.9 : 3 + Math.random() * 3;
      life[i] = init ? Math.random() * max[i] : 0;
    }
    for (let i = 0; i < N; i++) spawn(i, true);
    return {
      obj: pts,
      tick(dt) {
        for (let i = 0; i < N; i++) {
          life[i] += dt;
          if (life[i] > max[i]) spawn(i, false);
          const k = life[i] / max[i];
          P[i * 3] += vel[i * 3] * dt; P[i * 3 + 1] += vel[i * 3 + 1] * dt; P[i * 3 + 2] += vel[i * 3 + 2] * dt;
          if (fire) {
            // 亮黃 → 橘 → 暗紅
            Col[i * 3] = 1 - k * 0.35; Col[i * 3 + 1] = Math.max(0.08, 0.82 - k * 0.8); Col[i * 3 + 2] = Math.max(0, 0.3 - k * 0.5);
          } else {
            const v = 0.42 - k * 0.12; Col[i * 3] = v; Col[i * 3 + 1] = v; Col[i * 3 + 2] = v + 0.02;
          }
        }
        geo.attributes.position.needsUpdate = true;
        geo.attributes.color.needsUpdate = true;
      },
      dispose() { geo.dispose(); mat.dispose(); },
    };
  }

  /* ---------- 3D 檢視器 ---------- */
  function create(container, map, opts = {}) {
    if (!supported()) return null;
    const T = THREE;
    const W = map.meta.width, H = map.meta.height, cx = W / 2, cz = H / 2;
    const nodes = {}; map.nodes.forEach(n => nodes[n.id] = n);
    // 樓層（由下往上）：場域資料有 meta.levels 就照它，否則用示範站的三層
    const lvMeta = {}; (map.meta.levels || LEVEL_ORDER.map(id => ({ id, short: (LEVEL_NAME[id] || id) }))).forEach(l => { lvMeta[l.id] = l; });
    const levels = Object.keys(lvMeta).filter(lv => map.nodes.some(n => n.level === lv));
    const model = map.meta.model || null;
    let useModel = !!(model && T.GLTFLoader);
    let layout = opts.layout || "explode";   // stack 合起來 / explode 總覽
    let focusLevel = null;                   // 單一樓層檢視
    const levelY = lv => Math.max(0, levels.indexOf(lv)) * GAP[layout];
    const elevOf = n => levelY(n.level);
    const P = (n, lift = 0) => new T.Vector3(n.x - cx, elevOf(n) + lift, n.y - cz);
    const shown = n => !focusLevel || n.level === focusLevel;
    const small = Math.min(container.clientWidth || 800, container.clientHeight || 600) < 520;

    const renderer = new T.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(C.bg, 1);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFSoftShadowMap;
    const canvas = renderer.domElement;
    canvas.className = "mv-canvas";
    canvas.style.touchAction = opts.touchAction || "none";
    container.appendChild(canvas);
    const labelLayer = document.createElement("div");
    labelLayer.className = "mv-labels";
    container.appendChild(labelLayer);

    const scene = new T.Scene();
    scene.fog = new T.Fog(C.bg, Math.max(380, W * 1.6), Math.max(760, W * 3));
    const camera = new T.PerspectiveCamera(36, 1, 1, 2000);
    scene.add(new T.HemisphereLight(0xffffff, 0x9aa3ad, 0.6));
    const sun = new T.DirectionalLight(0xffffff, 0.62);
    sun.position.set(-90, 170, 110);
    sun.castShadow = true;
    sun.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
    const SR = Math.max(W, H) / 2 + 40;
    Object.assign(sun.shadow.camera, { left: -SR, right: SR, top: SR, bottom: -SR, near: 10, far: 900 });
    sun.shadow.bias = -0.0008;
    scene.add(sun);
    const fill = new T.DirectionalLight(0xdfe9ff, 0.25); fill.position.set(140, 80, -120); scene.add(fill);

    const staticG = new T.Group(); scene.add(staticG);
    const dynG = new T.Group(); scene.add(dynG);
    let pickables = [], padMesh = {}, exitMesh = {}, edgeMesh = {}, levelGroups = {}, connectorG = null;
    const labels = [], dynLabels = [];
    let staticDisposables = [];

    function label(text, pos, cls, list) {
      const el = document.createElement("div");
      el.className = "mv-label " + (cls || "");
      el.innerHTML = text;
      el.style.visibility = "hidden";   // 第一次投影定位前先隱藏
      labelLayer.appendChild(el);
      const L = { el, pos: pos.clone() };
      (list || labels).push(L);
      return L;
    }
    function box(w, h, d, mat, parent, cast = true, receive = true) {
      const m = new T.Mesh(new T.BoxGeometry(w, h, d), mat);
      m.castShadow = cast; m.receiveShadow = receive;
      staticDisposables.push(m.geometry);
      if (parent) parent.add(m);
      return m;
    }
    function stdMat(color, extra) {
      const m = new T.MeshStandardMaterial(Object.assign({ color, roughness: 0.92, metalness: 0.02 }, extra || {}));
      staticDisposables.push(m);
      return m;
    }

    /* ---------- 靜態場景（樓層配置改變時重建） ---------- */
    const roomSize = n => n.type === "refuge" ? 8 : Math.max(9, Math.min(16, Math.sqrt(n.area) * 1.3));
    // 從房間中心沿方向 (dx,dz) 走到方形邊界的距離
    const toEdge = (s, dx, dz) => (s / 2) / Math.max(Math.abs(dx), Math.abs(dz), 1e-6);

    function buildStatic() {
      staticG.children.slice().forEach(c => staticG.remove(c));
      staticDisposables.forEach(d => d.dispose && d.dispose()); staticDisposables = [];
      labels.splice(0).forEach(L => L.el.remove());
      pickables = []; padMesh = {}; exitMesh = {}; edgeMesh = {}; levelGroups = {};
      if (useModel) { if (modelScene) buildModel(); else loadModel(); finishStatic(); return; }
      levels.forEach(lv => { levelGroups[lv] = new T.Group(); staticG.add(levelGroups[lv]); });
      connectorG = new T.Group(); staticG.add(connectorG);

      const matRim = stdMat(C.rim), matWall = stdMat(C.wall), matStairs = stdMat(C.stairs), matEsc = stdMat(C.escal, { metalness: 0.3, roughness: 0.5 });
      const matRail = stdMat(C.rail, { metalness: 0.5, roughness: 0.4 }), matRoof = stdMat(C.roof);
      const SLAB = 1.0, WALL_H = 1.6, WALL_T = 0.4;

      // 樓板片：外框（深灰）＋頂面地磚，相鄰片的外框被頂面蓋住，只剩聯集外緣形成輪廓
      function slab(parent, cxw, y, czw, w, l, yaw, color) {
        const g = new T.Group(); g.position.set(cxw, y, czw); g.rotation.y = yaw || 0;
        const rim = box(w + 1, SLAB, l + 1, matRim, g); rim.position.y = -SLAB / 2;
        const tex = tileTexture(w, l); staticDisposables.push(tex);
        const fm = stdMat(color || C.floor, { map: tex });
        const top = box(w, 0.12, l, fm, g, false, true); top.position.y = 0.04;
        parent.add(g);
        return fm;
      }
      function wallSeg(parent, ax, az, bx, bz, y, h) {
        const len = Math.hypot(bx - ax, bz - az); if (len < 0.4) return;
        const m = box(WALL_T, h || WALL_H, len, matWall, parent);
        m.position.set((ax + bx) / 2, y + (h || WALL_H) / 2, (az + bz) / 2);
        m.rotation.y = Math.atan2(bx - ax, bz - az);
      }

      // 每個房間有哪些方向接出通道（用來在牆上開口）
      const openings = {};
      map.edges.forEach(e => {
        [[e.a, e.b], [e.b, e.a]].forEach(([u, v]) => {
          const a = nodes[u], b = nodes[v];
          const dx = b.x - a.x, dz = b.y - a.y, L = Math.hypot(dx, dz) || 1;
          (openings[u] = openings[u] || []).push({ dx: dx / L, dz: dz / L, w: e.type === "elevator" ? 3 : Math.max(4, Math.min(9, e.width * 1.2)) });
        });
      });

      /* 房間（大廳、閘門區、月台、通道、待援區） */
      map.nodes.forEach(n => {
        if (n.type === "exit") return;
        const grp = levelGroups[n.level], p = P(n), s = roomSize(n);
        const fm = slab(grp, p.x, p.y, p.z, s, s, 0, n.type === "refuge" ? C.refuge : C.floor);
        padMesh[n.id] = { mats: [fm], base: [n.type === "refuge" ? C.refuge : C.floor], s };
        // 四面牆，在通道接入處留開口
        const half = s / 2;
        const sides = [
          { nx: 0, nz: -1, a: [-half, -half], b: [half, -half] }, { nx: 0, nz: 1, a: [-half, half], b: [half, half] },
          { nx: -1, nz: 0, a: [-half, -half], b: [-half, half] }, { nx: 1, nz: 0, a: [half, -half], b: [half, half] },
        ];
        sides.forEach(sd => {
          const horiz = sd.nz !== 0;
          const gaps = (openings[n.id] || []).filter(o => horiz ? (Math.abs(o.dz) >= Math.abs(o.dx) && Math.sign(o.dz) === sd.nz)
            : (Math.abs(o.dx) > Math.abs(o.dz) && Math.sign(o.dx) === sd.nx))
            .map(o => { const t = toEdge(s, o.dx, o.dz); const c = horiz ? o.dx * t : o.dz * t; return [c - o.w / 2, c + o.w / 2]; })
            .sort((x, y) => x[0] - y[0]);
          let cur = -half;
          const segs = [];
          gaps.forEach(([g0, g1]) => { if (g0 > cur) segs.push([cur, g0]); cur = Math.max(cur, g1); });
          if (cur < half) segs.push([cur, half]);
          segs.forEach(([u0, u1]) => {
            if (horiz) wallSeg(grp, p.x + u0, p.z + sd.nz * half, p.x + u1, p.z + sd.nz * half, p.y);
            else wallSeg(grp, p.x + sd.nx * half, p.z + u0, p.x + sd.nx * half, p.z + u1, p.y);
          });
        });
        const hit = new T.Mesh(new T.BoxGeometry(s, 3, s), new T.MeshBasicMaterial({ visible: false }));
        staticDisposables.push(hit.geometry, hit.material);
        hit.position.set(p.x, p.y + 1, p.z); hit.userData.id = n.id; hit.userData.level = n.level;
        grp.add(hit); pickables.push(hit);
        label(n.id, new T.Vector3(p.x, p.y + 0.3, p.z), "mv-node").lv = n.level;
      });

      /* 出口：地面廣場＋雨遮＋綠色出口標示 */
      map.nodes.filter(n => n.type === "exit").forEach(n => {
        const grp = levelGroups[n.level], p = P(n);
        slab(grp, p.x, p.y, p.z, 13, 9, 0, 0xe3e7ea);
        const cano = new T.Group(); cano.position.copy(p);
        const roof = box(8, 0.45, 6, matRoof, cano); roof.position.y = 3.6;
        [[-3.6, -2.6], [3.6, -2.6], [-3.6, 2.6], [3.6, 2.6]].forEach(([x, z]) => { const post = box(0.3, 3.4, 0.3, matRail, cano); post.position.set(x, 1.7, z); });
        const signMat = new T.MeshStandardMaterial({ color: C.safe, emissive: C.safe, emissiveIntensity: 0.45, roughness: 0.4 });
        staticDisposables.push(signMat);
        const sign = box(4.2, 1.1, 0.25, signMat, cano, false, false); sign.position.set(0, 4.5, 3);
        grp.add(cano);
        exitMesh[n.id] = { mats: [signMat] };
        const hit = new T.Mesh(new T.BoxGeometry(12, 6, 9), new T.MeshBasicMaterial({ visible: false }));
        staticDisposables.push(hit.geometry, hit.material);
        hit.position.set(p.x, p.y + 2, p.z); hit.userData.id = n.id; hit.userData.level = n.level;
        grp.add(hit); pickables.push(hit);
        label(`<b>${n.id}</b><span>${n.name}</span>`, p.clone().setY(p.y + 6.6), "mv-exit").lv = n.level;
      });

      /* 通道、樓梯、電扶梯、坡道、電梯 */
      const stepGeo = new T.BoxGeometry(1, 1, 1); staticDisposables.push(stepGeo);
      const dummy = new T.Object3D();
      map.edges.forEach(e => {
        const a = nodes[e.a], b = nodes[e.b];
        let A = P(a), B = P(b);
        const dupIdx = map.edges.filter(x => x.a === e.a && x.b === e.b).indexOf(e);
        if (dupIdx > 0) {
          const d = new T.Vector3().subVectors(B, A); d.y = 0; d.normalize();
          const side = new T.Vector3(-d.z, 0, d.x).multiplyScalar(4.5 * dupIdx);
          A = A.clone().add(side); B = B.clone().add(side);
        }
        const dx = B.x - A.x, dz = B.z - A.z, horiz = Math.hypot(dx, dz), dy = B.y - A.y;
        const ux = dx / (horiz || 1), uz = dz / (horiz || 1), yaw = Math.atan2(dx, dz);
        const w = Math.max(4, Math.min(9, e.width * 1.2));
        const sA = a.type === "exit" ? 9 : roomSize(a), sB = b.type === "exit" ? 9 : roomSize(b);
        const tA = toEdge(sA, ux, uz), tB = toEdge(sB, ux, uz);
        const sameLevel = a.level === b.level;
        const parent = sameLevel ? levelGroups[a.level] : connectorG;
        const nx = -uz, nz = ux;   // 側向法線

        if (e.type === "elevator") {
          // 玻璃電梯井：立在兩端中點，跨越兩層
          const mid = A.clone().lerp(B, 0.5);
          const y0 = Math.min(A.y, B.y), y1 = Math.max(A.y, B.y) + 3.5;
          const gm = new T.MeshStandardMaterial({ color: C.glass, transparent: true, opacity: 0.45, roughness: 0.1, metalness: 0.1 });
          staticDisposables.push(gm);
          const shaft = box(3.2, y1 - y0, 3.2, gm, parent, false, false); shaft.position.set(mid.x, (y0 + y1) / 2, mid.z);
          const cabMat = stdMat(C.elev, { emissive: C.elev, emissiveIntensity: 0.25 });
          const cab = box(2.4, 2.6, 2.4, cabMat, parent); cab.position.set(mid.x, y0 + 1.3, mid.z);
          const pts = [A.clone().setY(A.y + 0.6), mid.clone().setY(A.y + 0.6), mid.clone().setY(B.y + 0.6), B.clone().setY(B.y + 0.6)];
          const lg = new T.BufferGeometry().setFromPoints(pts);
          const lm = new T.LineDashedMaterial({ color: C.elev, dashSize: 1.2, gapSize: 0.8 });
          staticDisposables.push(lg, lm);
          const line = new T.Line(lg, lm); line.computeLineDistances(); parent.add(line);
          edgeMesh[e.id] = { mat: cabMat, base: C.elev, kind: "elev" };
          return;
        }
        if (sameLevel) {
          // 同層走道／閘門：樓板 + 兩側矮牆（牆在房間邊界處截斷）
          const fm = slab(parent, (A.x + B.x) / 2, A.y, (A.z + B.z) / 2, w, horiz, yaw);
          edgeMesh[e.id] = { mat: fm, base: C.floor };
          const len = horiz - tA - tB;
          if (len > 0.5) {
            [-1, 1].forEach(k => {
              const ox = nx * k * w / 2, oz = nz * k * w / 2;
              wallSeg(parent, A.x + ux * tA + ox, A.z + uz * tA + oz, B.x - ux * tB + ox, B.z - uz * tB + oz, A.y);
            });
          }
          if (e.type === "gate") {
            // 閘門機台
            const mid = A.clone().lerp(B, 0.5);
            for (let k = -2; k <= 2; k++) {
              const g = box(0.5, 1.1, 1.6, matRail, parent);
              g.position.set(mid.x + nx * k * (w / 5), A.y + 0.55, mid.z + nz * k * (w / 5)); g.rotation.y = yaw;
            }
          }
          return;
        }
        // 跨樓層：從房間邊界到房間邊界
        const S = new T.Vector3(A.x + ux * tA, A.y, A.z + uz * tA);
        const E = new T.Vector3(B.x - ux * tB, B.y, B.z - uz * tB);
        const run = Math.hypot(E.x - S.x, E.z - S.z), rise = E.y - S.y;
        if (e.type === "ramp") {
          const len3 = S.distanceTo(E);
          const m = box(w, 0.4, len3, stdMat(C.floor), parent); m.position.copy(S.clone().lerp(E, 0.5)); m.lookAt(E);
          edgeMesh[e.id] = { mat: m.material, base: C.floor };
          [-1, 1].forEach(k => {
            const off = new T.Vector3(nx * k * w / 2, 0.7, nz * k * w / 2);
            const wm = box(WALL_T, 1.4, len3, matWall, parent); wm.position.copy(S.clone().lerp(E, 0.5).add(off)); wm.lookAt(E.clone().add(off));
          });
          return;
        }
        // 樓梯 / 電扶梯
        const n = Math.max(8, Math.min(36, Math.round(run / 0.9)));
        const mat = e.type === "escalator" ? matEsc : matStairs;
        const inst = new T.InstancedMesh(stepGeo, mat, n);
        inst.castShadow = true; inst.receiveShadow = true;
        const depth = run / n, sr = rise / n;
        for (let i = 0; i < n; i++) {
          const t = (i + 0.5) / n;
          const top = S.y + sr * (i + (sr > 0 ? 1 : 0));
          const h = Math.abs(sr) * 1 + 0.3;
          dummy.position.set(S.x + (E.x - S.x) * t, top - h / 2, S.z + (E.z - S.z) * t);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(w, h, depth + 0.02);
          dummy.updateMatrix(); inst.setMatrixAt(i, dummy.matrix);
        }
        parent.add(inst);
        edgeMesh[e.id] = { inst, mat, base: e.type === "escalator" ? C.escal : C.stairs, kind: "stairs" };
        // 側牆（斜）
        const len3 = S.distanceTo(E);
        [-1, 1].forEach(k => {
          const off = new T.Vector3(nx * k * (w / 2 + 0.2), 0.5, nz * k * (w / 2 + 0.2));
          const wm = box(0.4, 1.6, len3, e.type === "escalator" ? matRail : matWall, parent);
          wm.position.copy(S.clone().lerp(E, 0.5).add(off)); wm.lookAt(E.clone().add(off));
        });
      });

      /* 月台軌道與列車 */
      const plats = map.nodes.filter(n => n.type === "platform");
      if (plats.length) {
        const lv = plats[0].level, grp = levelGroups[lv];
        const x0 = Math.min(...plats.map(n => n.x)) - 8, x1 = Math.max(...plats.map(n => n.x)) + 8;
        const zt = Math.max(...plats.map(n => n.y)) + 11 - cz, y = levelY(lv);
        const bed = box(x1 - x0 + 30, 0.6, 6, stdMat(C.track), grp); bed.position.set((x0 + x1) / 2 - cx, y - 1.4, zt);
        [-0.8, 0.8].forEach(o => { const r = box(x1 - x0 + 30, 0.2, 0.2, matRail, grp); r.position.set((x0 + x1) / 2 - cx, y - 1.0, zt + o); });
        // 月台邊緣與房間之間補一條連續月台
        slab(grp, (x0 + x1) / 2 - cx, y, Math.max(...plats.map(n => n.y)) + 5 - cz, x1 - x0, 6, 0);
        const len = x1 - x0 - 6, cars = 4, gap = 0.8, cl = (len - gap * (cars - 1)) / cars;
        const bodyMat = stdMat(C.train, { roughness: 0.5, metalness: 0.2 });
        const winMat = stdMat(0x334155, { roughness: 0.2, metalness: 0.4 });
        const stripeMat = stdMat(0x2563eb);
        for (let i = 0; i < cars; i++) {
          const x = (x0 + x1) / 2 - cx - len / 2 + cl / 2 + i * (cl + gap);
          const body = box(cl, 3.4, 3.0, bodyMat, grp); body.position.set(x, y + 0.3, zt);
          const win = box(cl - 1.2, 0.9, 3.04, winMat, grp, false); win.position.set(x, y + 0.9, zt);
          const st = box(cl, 0.25, 3.05, stripeMat, grp, false); st.position.set(x, y - 0.3, zt);
        }
      }

      finishStatic();
    }

    // 兩種模式共用：樓層標籤＋節點標籤樓層對應
    function finishStatic() {
      /* 樓層標籤（點擊可切換樓層） */
      levels.forEach(lv => {
        const ns = map.nodes.filter(n => n.level === lv);
        const xr = (useModel ? Math.max(...map.nodes.filter(n => n.level !== "G").map(n => n.x)) : Math.max(...ns.map(n => n.x))) + 12 - cx;
        const zc = (Math.min(...ns.map(n => n.y)) + Math.max(...ns.map(n => n.y))) / 2 - cz;
        const L = label(`<b>${lv}</b> ${lvMeta[lv].short || lvMeta[lv].name || ""}`, new T.Vector3(xr, levelY(lv) + 1, zc), "mv-floor");
        L.level = lv;
        L.el.addEventListener("click", () => setFloor(focusLevel === lv ? null : lv));
      });
      applyFocus();
    }

    /* ---------- 組員 SafePath 的 GLB 建築模型 ---------- */
    let modelScene = null, modelLoading = false, modelPads = {}, modelSigns = {}, modelPick = [];
    const [ox, oz] = map.meta.origin || [0, 0];
    const SUFFIX = /_(Sign|SignText\d*|Canopy|Opening|Escalator|Stair|Elevator)$/;
    function loadModel() {
      if (modelLoading) return;
      modelLoading = true;
      const note = document.createElement("div"); note.className = "mv-loading"; note.textContent = "載入台北車站 3D 模型中…";
      container.appendChild(note);
      new T.GLTFLoader().load(new URL(model.url, document.baseURI).href, gltf => {
        note.remove();
        modelScene = gltf.scene;
        prepModel();
        buildStatic(); update(current);
        view(lastView); snap();
      }, xhr => {
        if (xhr.total) note.textContent = `載入台北車站 3D 模型中… ${Math.round(xhr.loaded / xhr.total * 100)}%`;
      }, () => {
        // 模型載入失敗：改用程式產生的示意模型，功能不受影響
        note.textContent = "3D 模型載入失敗，改用示意模型";
        setTimeout(() => note.remove(), 4000);
        useModel = false; buildStatic(); update(current);
      });
    }
    function prepModel() {
      modelScene.traverse(o => {
        if (!o.isMesh) return;
        o.castShadow = true; o.receiveShadow = true;
        // 往上找最近的節點 ID（網格名稱與拓樸節點 ID 相同）
        let a = o, id = null;
        while (a && !id) { if (nodes[a.name]) id = a.name; a = a.parent; }
        const sign = o.name.match(/^(EXIT_[A-Z0-9]+)_Sign$/) || (o.parent && o.parent.name.match(/^(EXIT_[A-Z0-9]+)_Sign$/));
        if (sign && nodes[sign[1]]) {
          o.material = o.material.clone();
          (modelSigns[sign[1]] = modelSigns[sign[1]] || []).push(o.material);
          id = sign[1];
        } else if (id && !SUFFIX.test(o.name) && !(o.parent && SUFFIX.test(o.parent.name))) {
          o.material = o.material.clone();
          const pm = modelPads[id] = modelPads[id] || { mats: [], base: [], s: Math.max(4, Math.min(...(nodes[id].size || [8, 8]))) };
          pm.mats.push(o.material); pm.base.push(o.material.color.getHex());
        }
        if (id) { o.userData.id = id; o.userData.level = nodes[id].level; modelPick.push(o); }
      });
    }
    function buildModel() {
      const holder = new T.Group();
      // SafePath 座標（X 東、Z = −北）→ 本系統平面座標（平移到從 0 開始）
      holder.position.set(-ox - cx, 0, -oz - cz);
      holder.add(modelScene);
      staticG.add(holder);
      levels.forEach(lv => {
        const g = modelScene.getObjectByName(lvMeta[lv].model_group || lv);
        levelGroups[lv] = g || new T.Group();
        if (g) g.position.y = levelY(lv);
      });
      padMesh = modelPads; pickables = modelPick;
      Object.entries(modelSigns).forEach(([id, mats]) => { exitMesh[id] = { mats }; });
      // 標籤：出口代號、主要區域名稱（交會點太多不逐一標示）
      map.nodes.forEach(n => {
        // 遠看時隱藏（maxR），拉近才顯示，避免 41 個出口標籤擠成一團
        if (n.type === "exit") Object.assign(label(`<b>${n.code || n.id}</b>`, P(n, 6), "mv-exit mv-exit-sm"), { lv: n.level, maxR: 230 });
        else if (n.kind === "core" || n.kind === "area") Object.assign(label(n.name, P(n, 1.5), "mv-area"), { lv: n.level, maxR: 320 });
      });
    }

    function applyFocus() {
      levels.forEach(lv => { if (levelGroups[lv]) levelGroups[lv].visible = !focusLevel || focusLevel === lv; });
      if (connectorG) connectorG.visible = !focusLevel;
      labels.forEach(L => { if (L.level) L.el.classList.toggle("on", focusLevel === L.level); });
    }

    /* ---------- 動態圖層 ---------- */
    let anim = [], emitters = {}, disposables = [], current = {};
    let youPos = null;

    function clearDyn() {
      dynG.children.slice().forEach(c => dynG.remove(c));
      disposables.forEach(d => d.dispose && d.dispose()); disposables = [];
      anim = [];
      dynLabels.splice(0).forEach(L => L.el.remove());
    }
    function track(obj) {
      obj.traverse(o => { if (o.geometry) disposables.push(o.geometry); if (o.material) disposables.push(o.material); });
      return obj;
    }

    function update(o) {
      current = o || {};
      const lvls = current.levels || {};
      const hz = (current.state && current.state.hazards) || {};
      const dens = (current.state && current.state.density) || {};
      clearDyn();

      // 區域樓板著色
      Object.entries(padMesh).forEach(([id, pm]) => {
        const lv = lvls[id];
        pm.mats.forEach((m, i) => {
          m.color.setHex(lv ? LV_FLOOR[lv] : pm.base[i]);
          if (m.emissive) { m.emissive.setHex(lv === "danger" ? 0x7f1d1d : 0x000000); m.emissiveIntensity = lv === "danger" ? 0.25 : 0; }
        });
      });
      Object.entries(exitMesh).forEach(([id, em]) => {
        const col = lvls[id] === "danger" ? C.danger : C.safe;
        em.mats.forEach(m => { m.color.setHex(col); if (m.emissive) { m.emissive.setHex(col); m.emissiveIntensity = 0.45; } });
      });
      Object.entries(edgeMesh).forEach(([id, ed]) => {
        const e = map.edges.find(x => x.id === id);
        const blocked = lvls[e.a] === "danger" || lvls[e.b] === "danger";
        if (ed.kind === "elev") {
          const off = current.state && current.state.elevators_enabled === false;
          ed.mat.color.setHex(off ? 0x9a93ad : C.elev);
          ed.mat.emissiveIntensity = off ? 0 : 0.25;
          return;
        }
        if (ed.kind === "stairs") return;   // 樓梯共用材質，不個別著色
        ed.mat.color.setHex(blocked ? 0xeeb4b4 : ed.base);
      });

      // 危險光環
      Object.entries(lvls).forEach(([id, lv]) => {
        const n = nodes[id]; if (!n || !shown(n)) return;
        const p = P(n, 0.25);
        const R = lv === "danger" ? 11 : lv === "warning" ? 9 : 7.5;
        const mat = new T.MeshBasicMaterial({ color: LV_COLOR[lv], transparent: true, opacity: 0.5, depthWrite: false, side: T.DoubleSide });
        const ring = new T.Mesh(new T.RingGeometry(R * 0.78, R, 64), mat);
        ring.rotation.x = -Math.PI / 2; ring.position.copy(p); ring.renderOrder = 2;
        dynG.add(track(ring));
        const ph = Math.random() * 6;
        anim.push(t => {
          const k = (Math.sin(t * (lv === "danger" ? 4 : 2.2) + ph) + 1) / 2;
          ring.scale.setScalar(0.94 + k * 0.12); mat.opacity = 0.3 + k * 0.45;
        });
        if (lv === "danger" && n.type !== "exit") {
          // 半透明紅色警戒柱：此節點已自路網剔除
          const col = new T.Mesh(new T.CylinderGeometry(R * 0.6, R * 0.6, 9, 40, 1, true),
            new T.MeshBasicMaterial({ color: C.danger, transparent: true, opacity: 0.12, depthWrite: false, side: T.DoubleSide }));
          col.position.copy(p).setY(p.y + 4.5); dynG.add(track(col));
        }
      });

      // 火焰 / 煙霧粒子（以 key 保留，避免每次狀態更新都重來）
      const want = {};
      Object.entries(hz).forEach(([id, h]) => {
        const n = nodes[id]; if (!n || !h || !h.level || !shown(n)) return;
        if (h.type === "fire") { want[id + ":fire"] = ["fire", n, 1]; want[id + ":smoke"] = ["smoke", n, h.level === "danger" ? 1 : 0.7]; }
        else if (h.type === "smoke") want[id + ":smoke"] = ["smoke", n, h.level === "danger" ? 1 : 0.7];
        const icon = { fire: "🔥", smoke: "💨", threat: "⚠️" }[h.type] || "⛔";
        const L = label(`<span class="mv-hz mv-hz-${h.level}">${icon}</span>`, P(n, 9), "mv-hzwrap", dynLabels);
        L.bob = true;
        if (h.type === "threat") {
          const beacon = new T.Mesh(new T.TorusGeometry(4.2, 0.35, 8, 48), new T.MeshBasicMaterial({ color: C.danger }));
          beacon.position.copy(P(n, 3)); beacon.rotation.x = Math.PI / 2; dynG.add(track(beacon));
          const beacon2 = beacon.clone(); beacon2.material = new T.MeshBasicMaterial({ color: C.danger, transparent: true }); dynG.add(track(beacon2));
          const y0 = P(n).y;
          anim.push(t => {
            beacon.rotation.z = t * 1.5; beacon.position.y = y0 + 2.5 + Math.sin(t * 3) * 0.6;
            const k = (t * 0.8) % 1; beacon2.scale.setScalar(1 + k * 1.6); beacon2.material.opacity = 0.7 * (1 - k);
            beacon2.position.y = y0 + 0.6;
          });
        }
      });
      Object.keys(emitters).forEach(k => { if (!want[k]) { scene.remove(emitters[k].obj); emitters[k].dispose(); delete emitters[k]; } });
      Object.entries(want).forEach(([k, [kind, n, s]]) => {
        if (emitters[k]) { emitters[k].obj.position.copy(P(n, 0.4)); return; }
        const em = emitter(kind, P(n, 0.4), s); emitters[k] = em; scene.add(em.obj);
      });

      // 人流密度柱
      Object.entries(dens).forEach(([id, d]) => {
        const n = nodes[id]; if (!n || !d || !shown(n)) return;
        const h = Math.min(d, 5) * 3.2 + 0.4;
        const col = d < 0.54 ? 0x3b82f6 : d < 2 ? 0x7c3aed : 0xdb2777;
        const m = new T.Mesh(new T.CylinderGeometry(1.5, 1.5, h, 20),
          new T.MeshStandardMaterial({ color: col, transparent: true, opacity: 0.7, roughness: 0.5 }));
        const p = P(n); m.position.set(p.x + 3, p.y + h / 2 + 0.2, p.z - 3);
        dynG.add(track(m));
        label(`${d}`, new T.Vector3(p.x + 3, p.y + h + 1.4, p.z - 3), "mv-dens", dynLabels);
      });

      // 全站指引流向箭頭
      if (current.flow) {
        const coneGeo = new T.ConeGeometry(1.0, 2.4, 16);
        const coneMat = new T.MeshStandardMaterial({ color: C.safe, emissive: C.safe, emissiveIntensity: 0.3 });
        disposables.push(coneGeo, coneMat);
        Object.entries(current.flow).forEach(([from, to]) => {
          if (!to || !nodes[from] || !nodes[to] || !shown(nodes[from]) || !shown(nodes[to])) return;
          const A = P(nodes[from], 1.4), B = P(nodes[to], 1.4);
          const dir = new T.Vector3().subVectors(B, A); if (!dir.length()) return;
          dir.normalize();
          const cone = new T.Mesh(coneGeo, coneMat);
          cone.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), dir);
          dynG.add(cone);
          const ph = Math.random();
          anim.push(t => {
            const k = ((t * 0.45 + ph) % 1);
            cone.position.copy(A).lerp(B, 0.25 + k * 0.5);
            cone.scale.setScalar(Math.sin(k * Math.PI) * 0.9 + 0.2);
          });
        });
      }

      // 逃生路線：光帶 + 流動光點
      const route = current.route;
      if (route && route.path && route.path.length > 1) {
        const pts = route.path.map(id => P(nodes[id], 1.2));
        const path = new T.CurvePath();
        for (let i = 0; i < pts.length - 1; i++) path.add(new T.LineCurve3(pts[i], pts[i + 1]));
        const segs = Math.max(32, pts.length * 24);
        const core = new T.Mesh(new T.TubeGeometry(path, segs, 0.5, 8, false),
          new T.MeshStandardMaterial({ color: C.safe, emissive: C.safe, emissiveIntensity: 0.5, roughness: 0.4 }));
        const glow = new T.Mesh(new T.TubeGeometry(path, segs, 1.5, 12, false),
          new T.MeshBasicMaterial({ color: C.safeLight, transparent: true, opacity: 0.25, depthWrite: false }));
        core.castShadow = true;
        dynG.add(track(core)); dynG.add(track(glow));
        const sg = new T.SphereGeometry(0.85, 12, 12), sm = new T.MeshBasicMaterial({ color: 0xffffff });
        const hg = new T.SpriteMaterial({ map: glowTexture(), color: C.safeLight, transparent: true, depthWrite: false });
        disposables.push(sg, sm, hg);
        const total = path.getLength(), count = Math.max(4, Math.round(total / 9));
        const dots = [];
        for (let i = 0; i < count; i++) {
          const g = new T.Group();
          g.add(new T.Mesh(sg, sm));
          const s = new T.Sprite(hg); s.scale.set(4.5, 4.5, 1); g.add(s);
          dynG.add(g); dots.push(g);
        }
        anim.push(t => {
          const speed = 9 / total;   // 約每秒 9 公尺
          dots.forEach((d, i) => d.position.copy(path.getPointAt(((t * speed) + i / count) % 1)));
          glow.material.opacity = 0.2 + Math.sin(t * 3) * 0.07;
        });
        const tgt = nodes[route.path[route.path.length - 1]];
        if (tgt) {
          const ring = new T.Mesh(new T.RingGeometry(5, 6.2, 48), new T.MeshBasicMaterial({ color: C.safe, transparent: true, opacity: 0.7, depthWrite: false, side: T.DoubleSide }));
          ring.rotation.x = -Math.PI / 2; ring.position.copy(P(tgt, 0.25)); dynG.add(track(ring));
          anim.push(t => { const k = (t * 0.7) % 1; ring.scale.setScalar(1 + k * 1.2); ring.material.opacity = 0.8 * (1 - k); });
        }
      }

      // 目前位置
      youPos = null;
      if (current.you && nodes[current.you]) {
        const p = P(nodes[current.you]);
        youPos = p.clone();
        const g = new T.Group(); g.position.copy(p);
        const dot = new T.Mesh(new T.SphereGeometry(1.4, 24, 24), new T.MeshStandardMaterial({ color: C.info, emissive: C.info, emissiveIntensity: 0.4 }));
        dot.position.y = 2.2; dot.castShadow = true; g.add(dot);
        const beam = new T.Mesh(new T.CylinderGeometry(0.3, 0.3, 18, 12, 1, true),
          new T.MeshBasicMaterial({ color: C.info, transparent: true, opacity: 0.35, depthWrite: false }));
        beam.position.y = 9; g.add(beam);
        const pulse = new T.Mesh(new T.RingGeometry(1.8, 2.6, 48), new T.MeshBasicMaterial({ color: C.info, transparent: true, opacity: 0.8, depthWrite: false, side: T.DoubleSide }));
        pulse.rotation.x = -Math.PI / 2; pulse.position.y = 0.3; g.add(pulse);
        dynG.add(track(g));
        anim.push(t => {
          dot.position.y = 2.2 + Math.sin(t * 3) * 0.4;
          const k = (t * 0.9) % 1; pulse.scale.setScalar(1 + k * 3); pulse.material.opacity = 0.85 * (1 - k);
        });
        label("您在這裡", p.clone().setY(p.y + 5.6), "mv-you", dynLabels);
      }

      // 選取節點
      const sel = current.selected;
      if (sel && padMesh[sel] && shown(nodes[sel])) {
        const pm = padMesh[sel], p = P(nodes[sel], 0.4);
        const ring = new T.Mesh(new T.RingGeometry(pm.s * 0.62, pm.s * 0.72, 64), new T.MeshBasicMaterial({ color: C.info, transparent: true, opacity: 0.9, depthWrite: false, side: T.DoubleSide }));
        ring.rotation.x = -Math.PI / 2; ring.position.copy(p); dynG.add(track(ring));
        anim.push(t => { ring.scale.setScalar(1 + Math.sin(t * 4) * 0.04); });
      }

      labels.forEach(L => { if (!L.level && L.el.classList.contains("mv-node")) L.el.style.display = current.labels === false ? "none" : ""; });
      if (agentFrame) setAgents(agentFrame, agentColor);
      // 等到路線也到了才結束「跟隨」，畫面才能框住整條路線
      if (followPending && youPos) { view("follow"); if (current.route) followPending = false; }
    }

    /* ---------- 模擬代理人 ---------- */
    let agents = null, agentCap = 0, agentFrame = null, agentColor = null;
    const dummy = new T.Object3D();
    function elevAt(x, y) {
      let best = 1e9, el = 0;
      for (const e of map.edges) {
        const a = nodes[e.a], b = nodes[e.b];
        const vx = b.x - a.x, vy = b.y - a.y, L2 = vx * vx + vy * vy || 1;
        let t = ((x - a.x) * vx + (y - a.y) * vy) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = a.x + vx * t - x, py = a.y + vy * t - y, d = px * px + py * py;
        if (d < best) { best = d; const ea = elevOf(a), eb = elevOf(b); el = ea + (eb - ea) * t; }
      }
      return el;
    }
    function setAgents(frame, color) {
      agentFrame = frame || []; agentColor = color;
      const fr = agentFrame;
      if (!agents || agentCap < fr.length) {
        if (agents) { scene.remove(agents); agents.geometry.dispose(); agents.material.dispose(); }
        agentCap = Math.max(fr.length, 64);
        agents = new T.InstancedMesh(new T.CylinderGeometry(0.8, 0.8, 2.2, 8),
          new T.MeshStandardMaterial({ color: color || 0x475569, roughness: 0.6 }), agentCap);
        agents.frustumCulled = false; agents.castShadow = true;
        scene.add(agents);
      }
      for (let i = 0; i < agentCap; i++) {
        const p = fr[i];
        if (!p) { dummy.scale.set(0, 0, 0); dummy.position.set(0, -50, 0); }
        else { dummy.scale.set(1, 1, 1); dummy.position.set(p[0] - cx, elevAt(p[0], p[1]) + 1.2, p[1] - cz); }
        dummy.rotation.set(0, 0, 0); dummy.updateMatrix(); agents.setMatrixAt(i, dummy.matrix);
      }
      agents.instanceMatrix.needsUpdate = true;
    }

    /* ---------- 相機控制 ---------- */
    const cam = { theta: 0.5, phi: 0.95, radius: 240, target: new T.Vector3(0, 8, 0) };
    const goal = { theta: cam.theta, phi: cam.phi, radius: cam.radius, target: cam.target.clone() };
    let followPending = false, lastView = opts.view || "overview";
    const clampR = r => Math.max(26, Math.min(560, r));
    function fitBox(box3, phi, theta) {
      const c = box3.getCenter(new T.Vector3()), sz = box3.getSize(new T.Vector3());
      const w = container.clientWidth || 800, h = container.clientHeight || 450, aspect = w / h;
      const vfov = camera.fov * Math.PI / 180, hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
      // 依目前視角估計投影後的寬與高
      const span = Math.abs(Math.cos(theta)) * sz.x + Math.abs(Math.sin(theta)) * sz.z;
      const depth = (Math.abs(Math.sin(theta)) * sz.x + Math.abs(Math.cos(theta)) * sz.z) * Math.cos(phi) + sz.y * Math.sin(phi);
      const r = Math.max(span / 2 / Math.tan(hfov / 2), depth / 2 / Math.tan(vfov / 2)) * 1.0 + 4;   // 盡量填滿畫面
      goal.target.copy(c); goal.radius = clampR(r); goal.phi = phi; goal.theta = theta;
    }
    function levelBox(lv) {
      const pts = map.nodes.filter(n => !lv || n.level === lv).map(n => P(n));
      const b = new T.Box3().setFromPoints(pts);
      b.expandByVector(new T.Vector3(8, 0, 8));
      return b;
    }
    function view(name) {
      lastView = name;
      if (name === "top") { fitBox(levelBox(focusLevel), 0.06, 0); }
      else if (name === "follow" && youPos) {
        // 框住「目前位置＋整條路線」
        const pts = [youPos];
        const r = current.route;
        if (r && r.path) r.path.forEach(id => { if (nodes[id]) pts.push(P(nodes[id])); });
        const b = new T.Box3().setFromPoints(pts); b.expandByVector(new T.Vector3(12, 0, 12));
        fitBox(b, 0.85, 0.35);
        goal.radius = Math.max(70, goal.radius);
      }
      else if (name !== "follow") fitBox(levelBox(focusLevel), focusLevel ? 0.82 : 0.95, focusLevel ? 0.3 : 0.5);
      if (name === "follow" && !(current.route && youPos)) followPending = true;
    }
    function snap() { cam.theta = goal.theta; cam.phi = goal.phi; cam.radius = goal.radius; cam.target.copy(goal.target); }

    function setLayout(l) { layout = l; focusLevel = null; rebuild(); view("overview"); }
    function setFloor(lv) { focusLevel = lv; applyFocus(); update(current); view("overview"); if (opts.onFloor) opts.onFloor(lv); }
    function rebuild() {
      Object.values(emitters).forEach(em => { scene.remove(em.obj); em.dispose(); }); emitters = {};
      buildStatic(); update(current);
    }

    const ptrs = new Map();
    let dragMoved = 0, lastPinch = 0, panMode = false, interacted = false;
    function panBy(dx, dy) {
      const s = cam.radius * 0.0016;
      const fwd = new T.Vector3(-Math.sin(cam.theta), 0, -Math.cos(cam.theta));
      const right = new T.Vector3(Math.cos(cam.theta), 0, -Math.sin(cam.theta));
      goal.target.addScaledVector(right, -dx * s).addScaledVector(fwd, dy * s);
      goal.target.x = Math.max(-W * 0.7, Math.min(W * 0.7, goal.target.x));
      goal.target.z = Math.max(-H, Math.min(H, goal.target.z));
    }
    canvas.addEventListener("contextmenu", e => e.preventDefault());
    canvas.addEventListener("pointerdown", e => {
      canvas.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      dragMoved = 0; panMode = e.button === 2 || e.shiftKey; interacted = true;
      if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; lastPinch = Math.hypot(a.x - b.x, a.y - b.y); }
    });
    canvas.addEventListener("pointermove", e => {
      if (!ptrs.has(e.pointerId)) { hover(e); return; }
      const prev = ptrs.get(e.pointerId);
      const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      dragMoved += Math.abs(dx) + Math.abs(dy);
      if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (lastPinch) goal.radius = clampR(goal.radius * lastPinch / d);
        lastPinch = d;
        panBy(dx / 2, dy / 2);
      } else if (panMode) panBy(dx, dy);
      else {
        goal.theta -= dx * 0.006;
        goal.phi = Math.max(0.06, Math.min(1.42, goal.phi - dy * 0.005));
      }
    });
    const endPtr = e => {
      const wasDrag = dragMoved > 6;
      ptrs.delete(e.pointerId); if (ptrs.size < 2) lastPinch = 0;
      if (e.type === "pointerup" && !wasDrag && ptrs.size === 0) click(e);
    };
    canvas.addEventListener("pointerup", endPtr);
    canvas.addEventListener("pointercancel", endPtr);
    canvas.addEventListener("pointerleave", () => { canvas.style.cursor = ""; });
    canvas.addEventListener("wheel", e => {
      e.preventDefault(); interacted = true;
      goal.radius = clampR(goal.radius * Math.exp(e.deltaY * 0.0012));
    }, { passive: false });

    const ray = new T.Raycaster(), ndc = new T.Vector2();
    function pick(e) {
      const rc = canvas.getBoundingClientRect();
      ndc.set(((e.clientX - rc.left) / rc.width) * 2 - 1, -((e.clientY - rc.top) / rc.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const hit = ray.intersectObjects(pickables.filter(m => !focusLevel || m.userData.level === focusLevel), false)[0];
      return hit ? hit.object.userData.id : null;
    }
    function click(e) { const id = pick(e); if (id && opts.onNodeClick) opts.onNodeClick(id); }
    function hover(e) {
      if (!opts.onNodeClick) return;
      const id = pick(e);
      canvas.style.cursor = id ? "pointer" : "grab";
      canvas.title = id ? `${id} ${nodes[id].name}` : "";
    }

    /* ---------- 迴圈 ---------- */
    let raf = 0, running = false, last = performance.now(), t0 = performance.now(), visible = true;
    const tmp = new T.Vector3();
    function resize() {
      const w = container.clientWidth, h = container.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h; camera.updateProjectionMatrix();
    }
    const ro = new ResizeObserver(() => {
      const first = !camera.userData.sized; resize();
      if (first && container.clientWidth) { camera.userData.sized = true; view(opts.view || "overview"); snap(); }
    });
    ro.observe(container);
    const io = "IntersectionObserver" in window ? new IntersectionObserver(es => { visible = es[0].isIntersecting; }) : null;
    if (io) io.observe(container);

    function frame(now) {
      raf = requestAnimationFrame(frame);
      if (!visible || document.hidden) { last = now; return; }
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const t = (now - t0) / 1000;
      if (opts.autoRotate && !interacted) goal.theta += dt * 0.08;
      const k = 1 - Math.pow(0.0015, dt);
      cam.theta += (goal.theta - cam.theta) * k;
      cam.phi += (goal.phi - cam.phi) * k;
      cam.radius += (goal.radius - cam.radius) * k;
      cam.target.lerp(goal.target, k);
      camera.position.set(
        cam.target.x + cam.radius * Math.sin(cam.phi) * Math.sin(cam.theta),
        cam.target.y + cam.radius * Math.cos(cam.phi),
        cam.target.z + cam.radius * Math.sin(cam.phi) * Math.cos(cam.theta));
      camera.lookAt(cam.target);
      anim.forEach(f => f(t));
      Object.values(emitters).forEach(em => em.tick(dt));
      renderer.render(scene, camera);
      // HTML 標籤投影
      const w = canvas.clientWidth, h = canvas.clientHeight;
      const place = L => {
        if (L.level && w < 560) { L.el.style.visibility = "hidden"; return; }   // 窄螢幕改用底部樓層按鈕
        if (L.level) {
          // 樓層標籤固定排在右側（單一樓層檢視時目前樓層高亮），避免各層標籤互相重疊
          const i = levels.slice().reverse().indexOf(L.level);
          L.el.style.visibility = "";
          L.el.style.transform = `translate(-100%,-50%) translate(${w - 16}px,${h * 0.3 + i * 44}px)`;
          return;
        }
        const hiddenByFocus = (focusLevel && !L.level && L.lv && L.lv !== focusLevel) || (L.maxR && cam.radius > L.maxR && !focusLevel);
        tmp.copy(L.pos);
        if (L.bob) tmp.y += Math.sin(t * 2.5) * 0.6;
        tmp.project(camera);
        if (hiddenByFocus || tmp.z > 1 || tmp.z < -1) { L.el.style.visibility = "hidden"; return; }
        L.el.style.visibility = "";
        L.el.style.transform = `translate(-50%,-100%) translate(${(tmp.x + 1) / 2 * w}px,${(1 - tmp.y) / 2 * h}px)`;
      };
      labels.forEach(place); dynLabels.forEach(place);
    }
    function start() { if (!running) { running = true; last = performance.now(); raf = requestAnimationFrame(frame); } }
    function stop() { running = false; cancelAnimationFrame(raf); }

    buildStatic();
    start();

    return {
      update, setAgents, view, start, stop, setLayout, setFloor,
      get layout() { return layout; }, get floor() { return focusLevel; },
      levels,
      focus(id) { if (nodes[id]) { goal.target.copy(P(nodes[id])); goal.radius = Math.min(goal.radius, 95); } },
      dispose() {
        stop(); ro.disconnect(); if (io) io.disconnect(); clearDyn();
        Object.values(emitters).forEach(em => em.dispose());
        staticDisposables.forEach(d => d.dispose && d.dispose());
        renderer.dispose(); canvas.remove(); labelLayer.remove();
      },
    };
  }

  /* ---------- 3D / 平面圖切換包裝 ---------- */
  const VIEW_KEY = "ae_view_mode";
  function readMode() { try { return localStorage.getItem(VIEW_KEY); } catch (e) { return null; } }
  function saveMode(m) { try { localStorage.setItem(VIEW_KEY, m); } catch (e) { /* 忽略 */ } }

  function createView(host, map, opts = {}) {
    host.classList.add("mapview");
    host.innerHTML = "";
    const stage = document.createElement("div"); stage.className = "mv-stage"; host.appendChild(stage);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "map mv-svg"); svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", opts.ariaLabel || "場域平面圖");
    host.appendChild(svg);

    const can3d = supported();
    const levels = (map.meta.levels ? map.meta.levels.map(l => l.id) : LEVEL_ORDER).filter(lv => map.nodes.some(n => n.level === lv)).slice().reverse();
    const follow = (opts.cameras || []).includes("follow");
    const bar = document.createElement("div"); bar.className = "mv-bar";
    bar.innerHTML =
      `<div class="seg mv-floors" role="group" aria-label="樓層">
         <button data-l="stack">合起來</button><button data-l="explode">總覽</button>
         ${levels.map(lv => `<button data-f="${lv}">${lv}</button>`).join("")}
       </div>
       <div class="mv-right">
         ${follow ? `<button class="mv-follow" data-v="follow">◎ 跟隨我</button>` : ""}
         <div class="seg" role="group" aria-label="檢視模式">
           ${can3d ? `<button data-m="3d">3D</button>` : ""}<button data-m="2d">平面圖</button>
         </div>
       </div>`;
    if (opts.tools !== false) host.appendChild(bar);
    const hint = document.createElement("div"); hint.className = "mv-hint";
    hint.textContent = opts.hint || "拖曳旋轉・滾輪 / 雙指縮放・右鍵 / Shift 平移";
    if (can3d && opts.tools !== false) host.appendChild(hint);

    let mode = can3d ? (opts.force || readMode() || "3d") : "2d";
    let v3 = null, last = {}, agentFrame = null, agentColor = null;

    function ensure3d() {
      if (!v3) {
        v3 = create(stage, map, Object.assign({}, opts, { onFloor: syncBar }));
        if (!v3) { mode = "2d"; return false; }
      }
      return true;
    }
    // 平面圖的樓層：台北車站各層在平面上重疊，一次只畫一層（預設為「目前位置」所在樓層）
    let floor2d = map.meta.bands ? null : (map.meta.default_floor || levels[0] || null), floor2dAuto = true;
    function syncBar() {
      bar.querySelectorAll("[data-m]").forEach(b => b.classList.toggle("on", b.dataset.m === mode));
      if (mode === "2d") { bar.querySelectorAll("[data-f]").forEach(b => b.classList.toggle("on", floor2d === b.dataset.f)); return; }
      if (!v3) return;
      bar.querySelectorAll("[data-l]").forEach(b => b.classList.toggle("on", !v3.floor && v3.layout === b.dataset.l));
      bar.querySelectorAll("[data-f]").forEach(b => b.classList.toggle("on", v3.floor === b.dataset.f));
    }
    function apply() {
      if (mode === "3d" && !ensure3d()) mode = "2d";
      host.classList.toggle("is-3d", mode === "3d");
      host.classList.toggle("is-2d", mode === "2d");
      if (v3) { if (mode === "3d") v3.start(); else v3.stop(); }
      syncBar();
      draw();
    }
    let agentG = null, agentDots = [];
    function draw() {
      if (mode === "3d" && v3) {
        v3.update(last);
        if (agentFrame) v3.setAgents(agentFrame, agentColor);
      } else {
        if (floor2dAuto && last.you && !map.meta.bands) {
          const yn = map.nodes.find(n => n.id === last.you); if (yn) floor2d = yn.level;
        }
        root.EscapeMap.render(svg, map, Object.assign({}, last, { floor: floor2d }));
        syncBar();
        agentG = root.EscapeMap.el("g", { class: "agents" }, svg); agentDots = [];
        if (agentFrame) draw2dAgents();
      }
    }
    function draw2dAgents() {
      const fr = agentFrame || [];
      while (agentDots.length < fr.length) agentDots.push(root.EscapeMap.el("circle", { r: 3.2, class: "agent" + (opts.agentClass ? " " + opts.agentClass : "") }, agentG));
      agentDots.forEach((c, k) => {
        const p = fr[k];
        if (!p) { c.setAttribute("visibility", "hidden"); return; }
        c.setAttribute("visibility", "visible"); c.setAttribute("cx", p[0] * 4); c.setAttribute("cy", p[1] * 4);
      });
    }

    bar.addEventListener("click", e => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.m) { mode = b.dataset.m; if (!opts.force) saveMode(mode); apply(); if (opts.onMode) opts.onMode(mode); return; }
      if (mode === "2d" && b.dataset.f) { floor2d = floor2d === b.dataset.f && map.meta.bands ? null : b.dataset.f; floor2dAuto = false; draw(); return; }
      if (mode !== "3d") { mode = "3d"; apply(); }
      if (!v3) return;
      if (b.dataset.l) { v3.setLayout(b.dataset.l); if (opts.onLayout) opts.onLayout(b.dataset.l); }
      if (b.dataset.f) v3.setFloor(v3.floor === b.dataset.f ? null : b.dataset.f);
      if (b.dataset.v) v3.view(b.dataset.v);
      syncBar();
    });

    apply();
    return {
      update(o) { last = o || {}; draw(); },
      setAgents(frame, color) {
        agentFrame = frame; agentColor = color;
        if (mode === "3d" && v3) v3.setAgents(frame, color); else if (agentG) draw2dAgents();
      },
      view(name) { if (v3 && mode === "3d") v3.view(name); },
      focus(id) { if (v3 && mode === "3d") v3.focus(id); },
      get mode() { return mode; },
      setMode(m) { mode = m; apply(); },
      setLayout(l) { if (v3) { v3.setLayout(l); syncBar(); } },
    };
  }

  root.EscapeMap3D = { create, supported };
  root.EscapeMapView = { create: createView };
})(this);
