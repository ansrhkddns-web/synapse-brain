// 기억 궤도 배치 (기억 탭 고도화 G-01) — 힘 시뮬레이션 없이 계산으로 정하는 자리.
//   가운데 관제실 · 핵(참고 문서·폴더, 폴더 트리 순서를 힐베르트 곡선으로 원 안에 채움) ·
//   바깥 궤도 1 조직(부서·하위·공정) → 2 작업 → 3 판단(결정·보고서·검수판정) → 4 기억(기억 카드·주인 말·…) → 5 태그·유령.
//   각도는 부서별 부채꼴(12시 = 공통, 시계 방향으로 부서 순서), 부채꼴 안은 호 묶음(한 줄 rowLen개, 넘치면 바깥 줄).
//   pixi·DOM을 쓰지 않는 순수 함수 — node:test로 바로 시험한다 (test/orbit.test.mjs). 근거: docs/기억탭고도화/2_설계서_페이블.md 2장
const TAU = Math.PI * 2;

export const RING = {
  총괄: 0, 부서: 1, 하위: 1, 공정: 1, 작업: 2, 결정: 3, 보고서: 3, 검수판정: 3,
  기억카드: 4, 주인말: 4, 세션지시: 4, 배움: 4, 일지: 4, 지표: 4, 노트: 4, 태그: 5, 유령: 5,
};
export const RING_LABEL = { 1: '조직', 2: '작업', 3: '판단', 4: '기억', 5: '태그' };
export const ringOf = (n) => (n.type === '참고' || n.type === '폴더' ? 0.5 : RING[n.type] ?? 4);
const R3_ORDER = ['결정', '보고서', '검수판정'];
const R4_ORDER = ['기억카드', '주인말', '세션지시', '배움', '일지', '지표', '노트'];
export const COMMON = '공통';

// 같은 글이면 늘 같은 0~1 값 (난수 대신)
export function hash01(s, salt = 0) {
  let h = (2166136261 ^ salt) >>> 0;
  const str = String(s);
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

// 힐베르트: 거리 d → (x, y), n은 2의 거듭제곱
function d2xy(n, d) {
  let x = 0, y = 0, t = d;
  for (let s = 1; s < n; s *= 2) {
    const rx = 1 & (t >> 1), ry = 1 & (t ^ rx);
    if (ry === 0) { if (rx === 1) { x = s - 1 - x; y = s - 1 - y; } const tmp = x; x = y; y = tmp; }
    x += s * rx; y += s * ry; t >>= 2;
  }
  return [x, y];
}
const CELLS = new Map();   // G → 원 안 칸 목록 (한 번만)
function circleCells(G) {
  if (CELLS.has(G)) return CELLS.get(G);
  const cells = [];
  for (let d = 0; d < G * G; d++) {
    const [gx, gy] = d2xy(G, d);
    const cx = ((gx + 0.5) / G) * 2 - 1, cy = ((gy + 0.5) / G) * 2 - 1;
    if (cx * cx + cy * cy <= 1) cells.push([cx, cy]);
  }
  CELLS.set(G, cells);
  return cells;
}
// 나이순 핵(G-25): 안쪽 칸부터 — 반지름, 같은 반지름이면 각 순서
const RCELLS = new Map();
function radialCells(G) {
  if (RCELLS.has(G)) return RCELLS.get(G);
  const cells = [...circleCells(G)].sort((p, q) => Math.hypot(p[0], p[1]) - Math.hypot(q[0], q[1]) || Math.atan2(p[1], p[0]) - Math.atan2(q[1], q[0]));
  RCELLS.set(G, cells);
  return cells;
}

const byCreated = (a, b) => String(a.created ?? '').localeCompare(String(b.created ?? '')) || String(a.id).localeCompare(String(b.id));

export function computeOrbitLayout(data, opts = {}) {
  const o = { coreSpacing: 20, arcPitch: 22, rowLen: 10, rowGap: 14, ringPad: 70, sectorGap: 0.05, deptOrder: [], coreOrder: 'tree', ...opts };
  o.rowLen = Math.max(4, Math.round(o.rowLen));
  const nodes = data?.nodes ?? [];
  const links = data?.links ?? [];
  const pos = new Map();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const deptOf = (n) => n.dept || COMMON;
  const deptRank = new Map(o.deptOrder.map((d, i) => [d, i + 1]));
  deptRank.set(COMMON, 0);
  const rankOf = (d) => deptRank.get(d) ?? 1000;

  // ── 핵: 참고·폴더. 부모는 node.parent → 없으면 tree 선
  const core = nodes.filter((n) => ringOf(n) === 0.5);
  const coreIds = new Set(core.map((n) => n.id));
  const parent = new Map();
  for (const l of links) if (l.kind === 'tree' && coreIds.has(l.target) && coreIds.has(l.source) && l.source !== l.target) parent.set(l.target, l.source);
  for (const n of core) if (n.parent && coreIds.has(n.parent) && n.parent !== n.id) parent.set(n.id, n.parent);
  const kids = new Map();
  const roots = [];
  for (const n of core) {
    const p = parent.get(n.id);
    if (p) (kids.get(p) ?? kids.set(p, []).get(p)).push(n);
    else roots.push(n);
  }
  const sizeMemo = new Map();
  const subSize = (n, guard = new Set()) => {
    if (sizeMemo.has(n.id)) return sizeMemo.get(n.id);
    if (guard.has(n.id)) return 1;
    guard.add(n.id);
    let s = 1;
    for (const c of kids.get(n.id) ?? []) s += subSize(c, guard);
    sizeMemo.set(n.id, s);
    return s;
  };
  for (const n of core) subSize(n);
  const kidOrder = (a, b) => (a.type === '폴더' ? 0 : 1) - (b.type === '폴더' ? 0 : 1) || byCreated(a, b);
  roots.sort((a, b) => rankOf(deptOf(a)) - rankOf(deptOf(b)) || sizeMemo.get(b.id) - sizeMemo.get(a.id) || String(a.id).localeCompare(String(b.id)));
  // 고리(부모가 서로를 가리킴)로 뿌리가 없는 점도 빠지지 않게
  const seq = [];
  const seen = new Set();
  const GAP = 6;
  const walk = (root) => {
    const stack = [[root, 0]];
    while (stack.length) {
      const [n, depth] = stack.pop();
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      if (depth >= 1 && depth <= 3 && sizeMemo.get(n.id) > 20 && seq.length) for (let i = 0; i < GAP; i++) seq.push(null);
      seq.push(n);
      const ch = [...(kids.get(n.id) ?? [])].sort(kidOrder);
      for (let i = ch.length - 1; i >= 0; i--) stack.push([ch[i], depth + 1]);
    }
  };
  const age = o.coreOrder === 'age';
  if (age) seq.push(...[...core].sort(byCreated));   // 나이순: 오래된 것이 안쪽
  else {
    for (const r of roots) { if (seq.length && sizeMemo.get(r.id) > 20) for (let i = 0; i < GAP; i++) seq.push(null); walk(r); }
    for (const n of core) if (!seen.has(n.id)) walk(n);
  }

  const M = Math.max(1, seq.length);
  const coreR = core.length ? o.coreSpacing * Math.sqrt(M / Math.PI) : 0;
  if (core.length) {
    const G = M > 12000 ? 256 : 128;
    const cells = age ? radialCells(G) : circleCells(G);
    const jit = 0.7 * ((2 * coreR) / G);
    const hole = 1.5 * o.coreSpacing;
    for (let i = 0; i < seq.length; i++) {
      const n = seq[i];
      if (!n) continue;
      const c = cells[Math.min(cells.length - 1, Math.floor(((i + 0.5) * cells.length) / M))];
      let x = c[0] * coreR + (hash01(n.id, 1) - 0.5) * jit;
      let y = c[1] * coreR + (hash01(n.id, 2) - 0.5) * jit;
      const d = Math.hypot(x, y);
      if (d < hole) { const a = d > 0.001 ? Math.atan2(y, x) : hash01(n.id, 3) * TAU; x = Math.cos(a) * hole; y = Math.sin(a) * hole; }
      const rr = Math.hypot(x, y);
      if (rr > coreR) { x *= coreR / rr; y *= coreR / rr; }
      pos.set(n.id, { x, y, ring: 0.5, a: Math.atan2(y, x) });
    }
  }

  // ── 핵 덩어리(G-23): 큰 폴더 하위의 무게중심 · 반지름 — 이름표와 "누르면 그 폴더로 확대"에 쓴다
  const clusters = [];
  if (core.length && !age) {
    const T = Math.max(30, core.length * 0.025);
    const cand = core.filter((n) => n.type === '폴더' && sizeMemo.get(n.id) >= T).sort((a, b) => sizeMemo.get(b.id) - sizeMemo.get(a.id));
    for (const f of cand) {
      if (clusters.length >= 16) break;
      let sx = 0, sy = 0, c = 0;
      const pts = [];
      const st = [f];
      const vis = new Set();
      while (st.length) {
        const n = st.pop();
        if (vis.has(n.id)) continue;
        vis.add(n.id);
        const p = pos.get(n.id);
        if (p) { sx += p.x; sy += p.y; c++; pts.push(p); }
        for (const k of kids.get(n.id) ?? []) st.push(k);
      }
      if (!c) continue;
      const cx = sx / c, cy = sy / c;
      const ds = pts.map((p) => Math.hypot(p.x - cx, p.y - cy)).sort((a, b) => a - b);
      const r = Math.max(o.coreSpacing * 2, ds[Math.floor(ds.length * 0.8)] ?? 0);
      // 이미 고른 덩어리와 거의 겹치면 (부모·자식) 큰 쪽만
      if (clusters.some((q) => Math.hypot(q.x - cx, q.y - cy) < Math.max(q.r, r) * 0.6)) continue;
      clusters.push({ id: f.id, title: f.title ?? f.id, x: cx, y: cy, r, n: c });
    }
  }

  // ── 중심: 관제실 (둘 이상이면 작은 원 위에)
  const hubs = nodes.filter((n) => ringOf(n) === 0);
  hubs.forEach((n, i) => {
    const a = (i / Math.max(1, hubs.length)) * TAU;
    const r = i === 0 ? 0 : o.coreSpacing * 0.8;
    pos.set(n.id, { x: Math.cos(a) * r, y: Math.sin(a) * r, ring: 0, a });
  });

  // ── 궤도 1~4: 부서별·궤도별 묶음
  const orbitNodes = nodes.filter((n) => { const r = ringOf(n); return r >= 1 && r <= 4; });
  const deptSet = new Set(orbitNodes.map(deptOf));
  const sectorNames = [...deptSet].sort((a, b) => rankOf(a) - rankOf(b) || a.localeCompare(b));
  // 부서 → 궤도 → 묶음[{ key, list }]
  const groups = new Map();
  const bucket = (d, r, key) => {
    const g = groups.get(d) ?? groups.set(d, new Map()).get(d);
    const ring = g.get(r) ?? g.set(r, new Map()).get(r);
    return ring.get(key) ?? ring.set(key, []).get(key);
  };
  const heads = new Map();   // 부서 점 (궤도 1 안쪽 줄)
  for (const n of orbitNodes) {
    const r = ringOf(n), d = deptOf(n);
    if (r === 1 && n.type === '부서') { (heads.get(d) ?? heads.set(d, []).get(d)).push(n); continue; }
    const key = r === 1 ? '하위' : r === 2 ? (n.unit || '직속') : n.type;
    bucket(d, r, key).push(n);
  }
  // 하위 항목 순서 (작업 묶음을 하위 항목 order 순으로)
  const unitOrder = new Map();
  for (const n of nodes) if (n.type === '하위') unitOrder.set(`${deptOf(n)}/${n.title}`, n.order ?? 999);
  const sortedBundles = (d, r) => {
    const m = groups.get(d)?.get(r);
    if (!m) return [];
    const list = [...m.entries()].map(([key, items]) => ({ key, items }));
    if (r === 1) for (const b of list) b.items.sort((a, c) => (a.order ?? 999) - (c.order ?? 999) || String(a.title).localeCompare(String(c.title)));
    else for (const b of list) b.items.sort(byCreated);
    if (r === 2) list.sort((a, c) => (a.key === '직속' ? -1 : c.key === '직속' ? 1 : (unitOrder.get(`${d}/${a.key}`) ?? 999) - (unitOrder.get(`${d}/${c.key}`) ?? 999) || a.key.localeCompare(c.key)));
    if (r === 3) list.sort((a, c) => R3_ORDER.indexOf(a.key) - R3_ORDER.indexOf(c.key));
    if (r === 4) list.sort((a, c) => (R4_ORDER.indexOf(a.key) + 99) % 99 - (R4_ORDER.indexOf(c.key) + 99) % 99 || a.key.localeCompare(c.key));
    return list;
  };
  const rowsOf = (n) => Math.ceil(n / o.rowLen);
  const maxRows = [0, 0, 0, 0, 0];
  for (const d of sectorNames) for (let r = 1; r <= 4; r++) for (const b of sortedBundles(d, r)) maxRows[r] = Math.max(maxRows[r], rowsOf(b.items.length));
  const R = [];
  // 40 단위로 끊는다 — 참고 문서가 몇 개 늘어 핵이 조금 커져도 바깥 궤도가 밀리지 않게
  R[1] = Math.ceil((coreR + 150) / 40) * 40;
  const base1 = R[1] + 48;   // 하위·공정 줄
  R[2] = base1 + Math.max(1, maxRows[1]) * o.rowGap + o.ringPad;
  R[3] = R[2] + Math.max(1, maxRows[2]) * o.rowGap + o.ringPad;
  R[4] = R[3] + Math.max(1, maxRows[3]) * o.rowGap + o.ringPad;
  const baseOf = (r) => (r === 1 ? base1 : R[r]);

  // 부채꼴: 부서가 필요한 각
  const arcLen = (list) => list.reduce((s, b) => s + (Math.min(o.rowLen, b.items.length) - 1) * o.arcPitch, 0) + Math.max(0, list.length - 1) * 1.5 * o.arcPitch;
  const need = new Map();
  for (const d of sectorNames) {
    let w = 0;
    for (let r = 1; r <= 4; r++) w = Math.max(w, arcLen(sortedBundles(d, r)) / baseOf(r));
    w = Math.max(w, ((heads.get(d)?.length ?? 0) * o.arcPitch) / R[1]);
    need.set(d, Math.max(w + (2 * o.arcPitch) / R[2], (10 * Math.PI) / 180));
  }
  const avail = TAU - sectorNames.length * o.sectorGap;
  const sumNeed = [...need.values()].reduce((a, b) => a + b, 0) || 1;
  const width = new Map();
  for (const d of sectorNames) width.set(d, sumNeed <= avail ? need.get(d) + ((avail - sumNeed) * need.get(d)) / sumNeed : (need.get(d) * avail) / sumNeed);
  const sectors = [];
  let a = -Math.PI / 2 - (width.get(sectorNames[0]) ?? 0) / 2;
  for (const d of sectorNames) {
    const w = width.get(d);
    sectors.push({ dept: d, a0: a, a1: a + w, mid: a + w / 2 });
    a += w + o.sectorGap;
  }

  const bundles = [];
  for (const s of sectors) {
    const squeeze = Math.min(1, width.get(s.dept) / need.get(s.dept));   // 자리가 모자라면 간격을 줄인다
    // 부서 점
    const hs = heads.get(s.dept) ?? [];
    hs.forEach((n, i) => {
      const aa = s.mid + (i - (hs.length - 1) / 2) * (o.arcPitch * squeeze) / R[1];
      pos.set(n.id, { x: Math.cos(aa) * R[1], y: Math.sin(aa) * R[1], ring: 1, a: aa });
    });
    for (let r = 1; r <= 4; r++) {
      const list = sortedBundles(s.dept, r);
      if (!list.length) continue;
      const base = baseOf(r);
      const step = (o.arcPitch * squeeze) / base;
      const A = (arcLen(list) * squeeze) / base;
      let ab = s.mid - A / 2;
      for (const b of list) {
        const cols = Math.min(o.rowLen, b.items.length);
        b.items.forEach((n, i) => {
          const row = Math.floor(i / o.rowLen), col = i % o.rowLen;
          const rr = base + row * o.rowGap, aa = ab + col * step;
          pos.set(n.id, { x: Math.cos(aa) * rr, y: Math.sin(aa) * rr, ring: r, a: aa });
        });
        bundles.push({ ring: r, dept: s.dept, key: b.key, r: base - 9, a0: ab - 0.4 * step, a1: ab + (cols - 1) * step + 0.4 * step, n: b.items.length });
        ab += (cols - 1) * step + 1.5 * step;
      }
    }
  }

  // ── 궤도 5: 태그·유령 — 이웃 쪽 방향으로 정렬해 원 둘레에 고르게
  const outer = nodes.filter((n) => ringOf(n) === 5);
  const rings = [1, 2, 3, 4].map((r) => ({ ring: r, r: R[r], rOuter: baseOf(r) + Math.max(1, maxRows[r]) * o.rowGap, label: RING_LABEL[r] }));
  let fitR = R[4] + Math.max(1, maxRows[4]) * o.rowGap + 60;
  if (outer.length) {
    R[5] = R[4] + Math.max(1, maxRows[4]) * o.rowGap + o.ringPad + 30;
    const sum = new Map(outer.map((n) => [n.id, { x: 0, y: 0 }]));
    for (const l of links) {
      for (const [me, other] of [[l.source, l.target], [l.target, l.source]]) {
        const s = sum.get(me), p = pos.get(other);
        if (s && p) { s.x += p.x; s.y += p.y; }
      }
    }
    const dir = outer.map((n) => { const s = sum.get(n.id); return { n, a: s.x || s.y ? Math.atan2(s.y, s.x) : hash01(n.id, 5) * TAU - Math.PI }; });
    dir.sort((p, q) => p.a - q.a || String(p.n.id).localeCompare(String(q.n.id)));
    const a0 = dir[0].a;
    dir.forEach(({ n }, i) => {
      const aa = a0 + (TAU * i) / dir.length, rr = R[5] + (i % 3) * 10;
      pos.set(n.id, { x: Math.cos(aa) * rr, y: Math.sin(aa) * rr, ring: 5, a: aa });
    });
    rings.push({ ring: 5, r: R[5], rOuter: R[5] + 20, label: RING_LABEL[5] });
    fitR = R[5] + 30 + 60;
  }
  if (!orbitNodes.length && !outer.length) fitR = Math.max(coreR + 60, 200);

  // 빠진 점이 없게 (모르는 경우): 가운데 근처
  for (const n of nodes) if (!pos.has(n.id)) pos.set(n.id, { x: 0, y: 0, ring: ringOf(n), a: 0 });
  return { pos, coreR, rings, sectors, bundles, fitR, R, clusters };
}

// ── 작은 그래프 궤도풍(G-22): 가운데 문서 = 중심, 이웃은 단계마다 한 겹 원.
//   한 겹 안은 종류 → 제목 순, 바깥 겹은 자기를 데려온 안쪽 점의 각 쪽으로 모인다.
export function computeLocalOrbit(data, center, opts = {}) {
  const o = { step: 80, pitch: 20, ...opts };
  const nodes = data?.nodes ?? [];
  const links = data?.links ?? [];
  const pos = new Map();
  const adj = new Map(nodes.map((n) => [n.id, []]));
  for (const l of links) { adj.get(l.source)?.push(l.target); adj.get(l.target)?.push(l.source); }
  const depth = new Map();
  if (adj.has(center)) depth.set(center, 0);
  let frontier = adj.has(center) ? [center] : [];
  for (let d = 1; frontier.length; d++) {
    const next = [];
    for (const id of frontier) for (const nb of adj.get(id)) if (!depth.has(nb)) { depth.set(nb, d); next.push(nb); }
    frontier = next;
  }
  const byDepth = new Map();
  const lost = 1 + Math.max(0, ...depth.values());   // 이어지지 않은 점은 맨 바깥 겹
  for (const n of nodes) {
    const d = depth.get(n.id) ?? lost;
    (byDepth.get(d) ?? byDepth.set(d, []).get(d)).push(n);
  }
  if (adj.has(center)) pos.set(center, { x: 0, y: 0, ring: 0, a: 0 });
  const rings = [];
  let r = 0;
  for (const d of [...byDepth.keys()].sort((a, b) => a - b)) {
    if (d === 0) continue;
    const list = byDepth.get(d);
    r = Math.max(r + o.step, (list.length * o.pitch) / (Math.PI * 2));
    let wantOf = () => -Math.PI / 2;
    if (d === 1) list.sort((a, b) => String(a.type).localeCompare(String(b.type)) || String(a.title ?? a.id).localeCompare(String(b.title ?? b.id)));
    else {
      const want = (n) => {
        let sx = 0, sy = 0;
        for (const nb of adj.get(n.id) ?? []) { const p = pos.get(nb); if (p && (depth.get(nb) ?? 99) < d) { sx += Math.cos(p.a); sy += Math.sin(p.a); } }
        return sx || sy ? Math.atan2(sy, sx) : hash01(n.id, 7) * TAU - Math.PI;
      };
      const w = new Map(list.map((n) => [n.id, want(n)]));
      wantOf = (n) => w.get(n.id);
      list.sort((a, b) => w.get(a.id) - w.get(b.id) || String(a.id).localeCompare(String(b.id)));
    }
    // 바깥 겹은 원하는 각 순서대로 고른 간격 — 첫 점의 원하는 각에서 시작해 대략 제 방향을 지킨다
    const a0 = d === 1 ? -Math.PI / 2 : wantOf(list[0]);
    list.forEach((n, i) => {
      const aa = a0 + (Math.PI * 2 * i) / list.length;
      pos.set(n.id, { x: Math.cos(aa) * r, y: Math.sin(aa) * r, ring: d, a: aa });
    });
    rings.push({ ring: d, r, rOuter: r, label: '' });
  }
  for (const n of nodes) if (!pos.has(n.id)) pos.set(n.id, { x: 0, y: 0, ring: 1, a: 0 });
  return { pos, coreR: 0, rings, sectors: [], bundles: [], fitR: Math.max(110, r + 95), R: [], clusters: [], local: true };
}
