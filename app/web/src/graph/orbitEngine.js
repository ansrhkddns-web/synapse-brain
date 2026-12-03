// 기억 궤도 그래프 엔진 (기억 탭 고도화 1차, 설계: docs/기억탭고도화/2_설계서_페이블.md)
//   힘 배치 엔진(engine.js)과 같은 API를 내놓고, 배치는 orbit.js 계산으로 정한다 — 열자마자 완성된 모양, 늘 같은 자리.
//   그리기는 "바뀔 때만": 가만히 있으면 점 4천여 개를 만지지 않는다. 평소 선은 궤도 점끼리 링크만 한 번,
//   마우스를 올린 점에서만 가는 선 다발(부채꼴)을 그린다. 빛은 미리 구운 텍스처 + 더하기 합성(밝은 테마는 보통 합성).
//   층(아래→위): 별밭(화면) · 성운 · 격자 · 평소 선 · 고른 점 빛 · 궤도 점 빛 · 잔광 · 점 · 미리 빛남 · 선 다발 · 덧층 · 효과 · 반짝임 · 이름표
//   2차(G-18~G-25): 목록 미리 빛남 · 느린 회전 · 시간 띠 · 호 이동 날아가기 · 작은 그래프 궤도풍(local) · 핵 덩어리 이름 · 최근 24시간 잔광 · 나이순 핵
import { Application, Container, Graphics, Sprite, Text, TilingSprite } from 'pixi.js';
import { quadtree } from 'd3-quadtree';
import { computeLocalOrbit, computeOrbitLayout, hash01, ringOf } from './orbit.js';
import { dotTexture, glowTexture, softDotTexture, starTexture } from './textures.js';
import { DEFAULTS } from './engine.js';

const TAU = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mix = (a, b, t) => {
  const ch = (c, s) => (c >> s) & 255;
  const m = (s) => Math.round(lerp(ch(a, s), ch(b, s), t)) << s;
  return m(16) | m(8) | m(0);
};
// 궤도 배치의 점 크기 (world)
const ORBIT_SIZE = { 총괄: 16, 부서: 9, 하위: 6.5, 공정: 5, 작업: 5, 결정: 4.5, 보고서: 4.5, 폴더: 2.6, 참고: 1.8, 태그: 2, 유령: 2 };
const FONT = 'Pretendard Variable, Geist, ui-sans-serif, system-ui, sans-serif';
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
// 로컬 시각 'YYYY-MM-DDTHH:mm' (서버 stamp와 같은 꼴)
const stampOf = (ms) => { const d = new Date(ms); const p = (v) => String(v).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const cut = (t, n) => ([...String(t ?? '')].length > n ? `${[...String(t)].slice(0, n - 1).join('').trimEnd()}…` : String(t ?? ''));

export async function createOrbitGraph(host, { colors, onOpen, onHover, settings = {} }) {
  const app = new Application();
  await app.init({ resizeTo: host, backgroundAlpha: 0, antialias: true, resolution: Math.min(2, window.devicePixelRatio || 1), autoDensity: true, preference: 'webgl' });
  host.appendChild(app.canvas);
  const canvas = app.canvas;
  const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  let C = colors;
  let S = { ...DEFAULTS, ...settings };
  let onFps = null;

  // ── 층
  const stars1 = new TilingSprite({ texture: starTexture(1), width: 16, height: 16 });
  const stars2 = new TilingSprite({ texture: starTexture(2), width: 16, height: 16 });
  stars2.tileScale.set(0.7);
  const world = new Container();
  const nebula = new Sprite(glowTexture()); nebula.anchor.set(0.5);
  const grid = new Graphics();
  const rest = new Graphics();
  const halo = new Sprite(glowTexture()); halo.anchor.set(0.5); halo.visible = false;
  const glowLayer = new Container();
  const afterLayer = new Container();   // 최근 24시간 잔광 (G-24)
  const nodeLayer = new Container();
  const peekG = new Graphics();          // 목록 미리 빛남 (G-18)
  const clusterLabels = new Container(); // 핵 덩어리 이름 (G-23)
  const fan = new Graphics();
  const hotLayer = new Container();
  const hotGlowLayer = new Container();
  const fx = new Graphics();
  const glintLayer = new Container();
  const fixedLabels = new Container();
  const labelLayer = new Container();
  world.addChild(nebula, grid, rest, halo, glowLayer, afterLayer, nodeLayer, peekG, fan, hotGlowLayer, hotLayer, fx, glintLayer, clusterLabels, fixedLabels, labelLayer);
  app.stage.addChild(stars1, stars2, world);

  let nodes = [];
  let links = [];
  const byId = new Map();
  let adj = new Map();
  let kidsOf = new Map();          // tree 선: 부모 → 자식들
  const kindOf = new Map();        // "a|b" → 선 종류
  let L = null;                    // 배치 결과
  let lastData = null;
  let shape = '';
  let layoutMs = 0;
  let tree = null;
  let hover = null, sel = null, selId = null, focus = null;
  let marks = new Set();
  let pulses = [];
  let pendingFly = null;
  let flyUntil = 0;
  const cam = { x: 0, y: 0, k: 0.3, tx: 0, ty: 0, tk: 0.3 };
  const disp = { x: 0, y: 0, k: 0.3 };   // 실제로 그린 변환 (흔들림 포함) — 고르기는 이것으로
  let userMoved = false, needFit = false;
  let clock = 0, lastInput = 0, lastCamMove = 0, driftAmt = 0;
  let dirtyStyle = true, dirtyScale = true, kApplied = 0;
  let leadKey = null, strands = [], fanT = 1;
  let scanDirty = true;
  let zoomLabels = [];
  let reveal = null;
  let theta = 0, spinAmt = 0;            // 느린 회전 (G-19)
  let flight = null;                     // 호 이동 날아가기 (G-21)
  let timeCut = null;                    // 시간 띠 (G-20): 이 시각 뒤에 만든 점은 끈다
  let peek = null, peekKey = '';         // 미리 빛남 (G-18)
  let after = [];                        // 잔광 [{ n, s, w }]
  let focusId = null;                    // 작은 그래프의 가운데 문서
  const frameMs = [];
  let fpsAcc = 0, fpsN = 0, fpsAvg = 0;

  const isCore = (n) => n.ring === 0.5;
  const local = () => !!S.local;
  const size = (n) => {
    const base = (ORBIT_SIZE[n.type] ?? 4) * (1 + Math.min(0.5, Math.sqrt(n.degree ?? 0) / 14));
    if (local()) return (n.id === focusId ? 10 : Math.max(4.5, base)) * S.nodeSize;
    return base * S.nodeSize;
  };
  // 돌린 세계 좌표 (회전이 있을 때 카메라 계산은 이것으로)
  const rw = (n) => { const c = Math.cos(theta), sn = Math.sin(theta); return { x: n.x * c - n.y * sn, y: n.x * sn + n.y * c }; };
  const shown = (n) => n && n.sprite.visible;
  const O = () => C.orbit;

  function baseColor(n) {
    if (n.type === '유령') return C.ghost;
    if (S.palette === 'group') return n.type === '태그' ? C.tag : n.group ?? C.node;
    if (n.cring === 0.5) return n.tint ?? mix(O().core, n.zone ?? O().core, 0.25);
    return n.tint ?? O().ring[Math.min(5, Math.round(n.cring))] ?? O().ring[4];
  }
  function baseAlpha(n) {
    if (n.hit === false) return 0.08;
    if (n.type === '유령') return 0.5;
    if (isCore(n)) return ((n.degree ?? 0) >= 2 ? 0.62 : 0.42) * (C.dark ? 1 : 1.4);
    return 1;
  }

  function makeNode(n) {
    n.sprite = new Sprite(isCore(n) ? softDotTexture() : dotTexture());
    n.sprite.anchor.set(0.5);
    nodeLayer.addChild(n.sprite);
    if (!isCore(n) && n.ring <= 5) {
      n.glow = new Sprite(glowTexture());
      n.glow.anchor.set(0.5);
      n.glow.blendMode = 'add';
      glowLayer.addChild(n.glow);
    }
  }
  function dropNode(n) { n.sprite.destroy(); n.glow?.destroy(); n.label?.destroy(); }

  // ── 자료
  function setData(data, opt = {}) {
    lastData = data;
    if (opt.focus !== undefined) focusId = opt.focus;
    const old = new Map(byId);
    const next = [];
    const key = local()
      ? `local|${focusId}|${data.nodes.map((n) => n.id).join(',')}|${data.links.length}`
      : `${S.coreSpacing}|${S.rowLen}|${S.coreOrder}|${(S.deptOrder ?? []).join(',')}|${data.nodes.map((n) => n.id).join(',')}`;
    const relayout = key !== shape;
    if (relayout) {
      const t0 = performance.now();
      L = local()
        ? computeLocalOrbit(data, focusId)
        : computeOrbitLayout(data, { coreSpacing: S.coreSpacing, rowLen: S.rowLen, deptOrder: S.deptOrder ?? [], coreOrder: S.coreOrder });
      layoutMs = performance.now() - t0;
    }
    for (const d of data.nodes) {
      const p = L.pos.get(d.id) ?? { x: 0, y: 0, ring: 4 };
      let n = old.get(d.id);
      const ringChanged = n && (n.ring === 0.5) !== (p.ring === 0.5);
      if (n && ringChanged) { dropNode(n); n = null; }
      if (!n) { n = { ...d, ring: p.ring }; makeNode(n); }
      else {
        if (n.title !== d.title && n.label) { n.label.destroy(); n.label = null; }
        Object.assign(n, d);
      }
      n.ring = p.ring; n.x = p.x; n.y = p.y; n.a = p.a;
      n.cring = n.id === focusId && local() ? 0 : ringOf(n);
      n.r = size(n);
      n.future = !!(timeCut && n.created && n.created > timeCut);
      n.sprite.position.set(n.x, n.y);
      n.glow?.position.set(n.x, n.y);
      next.push(n);
      old.delete(d.id);
    }
    for (const n of old.values()) dropNode(n);
    byId.clear();
    for (const n of next) byId.set(n.id, n);
    nodes = next;
    links = data.links.filter((l) => byId.has(l.source) && byId.has(l.target));
    adj = new Map(nodes.map((n) => [n.id, new Set()]));
    kidsOf = new Map();
    kindOf.clear();
    for (const l of links) {
      adj.get(l.source).add(l.target); adj.get(l.target).add(l.source);
      kindOf.set(`${l.source}|${l.target}`, l.kind); kindOf.set(`${l.target}|${l.source}`, l.kind);
      if (l.kind === 'tree') (kidsOf.get(l.source) ?? kidsOf.set(l.source, []).get(l.source)).push(l.target);
    }
    pulses = nodes.filter((n) => n.live || n.deciding);
    focus = local() ? byId.get(focusId) ?? null : null;   // 작은 그래프: 가운데 문서 이름은 늘
    sel = selId ? byId.get(selId) ?? null : null;
    if (relayout) {
      const first = !shape;
      shape = key;
      drawGrid(); makeFixedLabels(); placeNebula(); makeClusterLabels();
      if (first || local()) needFit = true;
    }
    makeAfterglow();
    peekKey = '';
    drawRest();
    dirtyStyle = true; dirtyScale = true; leadKey = null; scanDirty = true; tree = null;
  }

  // ── 격자: 궤도 원 · 핵 가장자리 · 부채꼴 경계 · 호 밑줄 (배치가 바뀔 때 한 번, 화면 1px)
  function zoneOfDept() {
    const z = new Map();
    for (const n of nodes) if (n.zone != null && n.dept && !z.has(n.dept)) z.set(n.dept, n.zone);
    return z;
  }
  function drawGrid() {
    grid.clear();
    if (!L) return;
    const o = O();
    const line = (alpha, color = o.grid) => ({ width: 1, pixelLine: true, color, alpha });
    if (L.local) {
      for (const r of L.rings) grid.circle(0, 0, r.r).stroke(line(o.gridA * 1.6));
      grid.visible = S.grid !== false;
      return;
    }
    if (L.coreR > 0) {
      grid.circle(0, 0, L.coreR + 24).stroke(line(o.gridA * 0.9));
      for (const f of [0.34, 0.67]) grid.circle(0, 0, L.coreR * f).stroke(line(o.gridA * 0.45));
    }
    for (const r of L.rings) grid.circle(0, 0, r.r - 22).stroke(line(o.gridA));
    const inner = (L.rings[0]?.r ?? L.coreR + 150) - 40, outer = L.fitR - 70;
    for (const s of L.sectors) {
      const a = s.a0 - 0.025;
      grid.moveTo(Math.cos(a) * inner, Math.sin(a) * inner).lineTo(Math.cos(a) * outer, Math.sin(a) * outer);
    }
    grid.stroke(line(o.gridA * 0.7));
    const zone = zoneOfDept();
    for (const b of L.bundles) {
      const color = (S.palette !== 'group' && zone.get(b.dept)) ?? o.ring[b.ring] ?? o.grid;
      grid.moveTo(Math.cos(b.a0) * b.r, Math.sin(b.a0) * b.r).arc(0, 0, b.r, b.a0, b.a1).stroke(line(C.dark ? 0.55 : 0.6, color));
    }
    grid.visible = S.grid !== false;
  }
  function placeNebula() {
    nebula.visible = !!L && !L.local && L.coreR > 0;
    if (!L) return;
    nebula.width = nebula.height = Math.max(400, L.coreR * 2.6);
    nebula.tint = O().coreGlow;
    nebula.blendMode = C.dark ? 'add' : 'normal';
    nebula.alpha = (C.dark ? 0.2 : 0.1) * S.glow;
  }

  // ── 곡선: 둘 다 궤도 점이고 각이 20° 넘게 벌어지면 중심 쪽으로 휘어 다발처럼, 그 밖엔 옆으로 살짝
  function control(a, b) {
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    if (a.ring >= 1 && b.ring >= 1) {
      let da = Math.abs(Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x));
      if (da > Math.PI) da = TAU - da;
      if (da > (20 * Math.PI) / 180) return [mx * 0.55, my * 0.55];
    }
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    const sign = hash01(`${a.id}${b.id}`) < 0.5 ? -1 : 1;
    return [mx + (-dy / len) * S.curve * len * sign, my + (dx / len) * S.curve * len * sign];
  }
  function pathTo(g, a, b, segs, straight) {
    g.moveTo(a.x, a.y);
    if (straight || S.curve === 0) { g.lineTo(b.x, b.y); return; }
    const [cx, cy] = control(a, b);
    for (let i = 1; i <= segs; i++) {
      const t = i / segs, u = 1 - t;
      g.lineTo(u * u * a.x + 2 * u * t * cx + t * t * b.x, u * u * a.y + 2 * u * t * cy + t * t * b.y);
    }
  }
  const bez = (a, b, t) => {
    if (S.curve === 0 && !(a.ring >= 1 && b.ring >= 1)) return [lerp(a.x, b.x, t), lerp(a.y, b.y, t)];
    const [cx, cy] = control(a, b), u = 1 - t;
    return [u * u * a.x + 2 * u * t * cx + t * t * b.x, u * u * a.y + 2 * u * t * cy + t * t * b.y];
  };

  // 평소 선: link 중 양 끝이 궤도 점인 것만 옅게, 한 번
  function drawRest() {
    rest.clear();
    if (!S.restLinks) return;
    let any = false;
    const all = local();
    for (const l of links) {
      const a = byId.get(l.source), b = byId.get(l.target);
      if (a.future || b.future) continue;
      if (!all) {
        if (l.kind !== 'link') continue;
        if (!(a.ring >= 1 && b.ring >= 1)) continue;
        if (a.hit === false || b.hit === false) continue;
      }
      pathTo(rest, a, b, 12, all && l.kind === 'tree'); any = true;
    }
    if (any) rest.stroke({ width: 1, pixelLine: true, color: O().fan, alpha: all ? (C.dark ? 0.28 : 0.4) * clamp(5 / Math.sqrt(links.length || 1), 0.25, 1) : 0.09 * S.restLinks * (C.dark ? 1 : 1.1) });
    rest.blendMode = O().blend;
  }

  // ── 선 다발: 올린 점(없으면 고른 점)의 직접 연결 + (단계 2) 딸린 것의 딸린 것
  const hotPool = [], hotGlowPool = [];
  function hot(i, glow) {
    const pool = glow ? hotGlowPool : hotPool;
    if (!pool[i]) {
      const s = new Sprite(glow ? glowTexture() : dotTexture());
      s.anchor.set(0.5);
      if (glow) s.blendMode = 'add';
      (glow ? hotGlowLayer : hotLayer).addChild(s);
      pool[i] = s;
    }
    return pool[i];
  }
  let hotList = [];   // [{ n, glow }]
  function buildFan(lead) {
    strands = [];
    hotList = [];
    fan.clear();
    for (const s of hotPool) s.visible = false;
    for (const s of hotGlowPool) s.visible = false;
    if (!lead) return;
    const ok = (m) => m && shown(m) && m.hit !== false;
    for (const id of adj.get(lead.id) ?? []) { const m = byId.get(id); if (ok(m)) strands.push({ a: lead, b: m, kind: kindOf.get(`${lead.id}|${id}`), level: 1 }); }
    if (S.fanDepth >= 2) {
      for (const c of kidsOf.get(lead.id) ?? []) {
        const cn = byId.get(c);
        if (!ok(cn)) continue;
        for (const g of kidsOf.get(c) ?? []) { const gn = byId.get(g); if (ok(gn) && gn !== lead) strands.push({ a: cn, b: gn, kind: 'tree', level: 2 }); }
      }
    }
    strands.sort((p, q) => p.level - q.level || (q.b.degree ?? 0) - (p.b.degree ?? 0));
    if (strands.length > S.fanMax) strands.length = S.fanMax;
    const o = O();
    const th = Math.min(1, S.linkThickness);
    const color = S.palette !== 'group' && lead.zone != null ? lead.zone : o.fan;
    const buckets = [
      [strands.filter((s) => s.level === 2), o.fanA * th * 0.45],
      [strands.filter((s) => s.level === 1 && s.kind === 'tree'), o.fanA * th],
      [strands.filter((s) => s.level === 1 && s.kind !== 'tree'), o.fanA * th * 1.2],
    ];
    for (const [list, alpha] of buckets) {
      if (!list.length) continue;
      for (const s of list) pathTo(fan, s.a, s.b, 16, s.kind === 'tree' && !(s.a.ring >= 1 && s.b.ring >= 1));
      fan.stroke({ width: 1, pixelLine: true, color, alpha: Math.min(1, alpha) });
    }
    fan.blendMode = o.blend;
    // 밝힐 점: 올린 점 + 가닥 끝 (+ 단계 2의 출발점)
    const seen = new Set([lead.id]);
    hotList.push({ n: lead, glow: true });
    for (const s of strands) {
      for (const m of s.level === 2 ? [s.a, s.b] : [s.b]) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        hotList.push({ n: m, glow: s.level === 1 && hotList.length < 80 });
      }
    }
    fanT = calm ? 1 : 0;
  }
  function placeHot(ns, grow) {
    let gi = 0;
    hotList.forEach(({ n, glow }, i) => {
      const s = hot(i, false);
      s.visible = true;
      s.position.set(n.x, n.y);
      s.width = s.height = n.r * ns * 2 * (0.6 + 0.55 * grow);
      s.tint = n === hover || n === sel ? C.accent : baseColor(n);
      s.alpha = 1;
      if (glow && C.dark) {
        const g = hot(gi++, true);
        g.visible = true;
        g.position.set(n.x, n.y);
        g.width = g.height = n.r * ns * 2 * 4.5;
        g.tint = s.tint;
        g.alpha = 0.55 * S.glow;
      }
    });
    for (let i = hotList.length; i < hotPool.length; i++) hotPool[i].visible = false;
    for (let i = gi; i < hotGlowPool.length; i++) hotGlowPool[i].visible = false;
  }

  // ── 이름표: 부서·궤도 이름은 늘, 점 이름은 올린 점·이웃·확대 때만 (상한 있음)
  const labelOf = (n) => {
    if (!n.label) {
      n.label = new Text({ text: cut(n.title, local() && n.id !== focusId ? 12 : 28), resolution: 2, style: { fontFamily: FONT, fontSize: 12, fontWeight: '500', fill: C.text } });
      labelLayer.addChild(n.label);
      n.labelStrong = false;
    }
    return n.label;
  };
  const fixed = [];
  function makeFixedLabels() {
    for (const t of fixed) t.text.destroy();
    fixed.length = 0;
    if (!L || L.local) return;
    const add = (text, x, y, sizePx, alpha, ax = 0.5, ay = 0.5) => {
      const t = new Text({ text, resolution: 2, style: { fontFamily: FONT, fontSize: sizePx, fontWeight: sizePx > 11 ? '600' : '500', fill: C.text, letterSpacing: sizePx > 11 ? 0.5 : 1 } });
      t.anchor.set(ax, ay);
      t.position.set(x, y);
      fixedLabels.addChild(t);
      fixed.push({ text: t, alpha });
    };
    for (const s of L.sectors) {
      const r = L.fitR - 34;
      add(s.dept, Math.cos(s.mid) * r, Math.sin(s.mid) * r, 12, 0.72, 0.5 - 0.5 * Math.cos(s.mid) * 0.6, 0.5 - 0.5 * Math.sin(s.mid) * 0.6);
    }
    const la = -Math.PI / 2 + 0.035;
    for (const r of L.rings) add(r.label, Math.cos(la) * (r.r - 30), Math.sin(la) * (r.r - 30), 10, 0.4, 0, 0.5);
    if (L.coreR > 0) add('참고 문서', Math.cos(la) * (L.coreR + 14), Math.sin(la) * (L.coreR + 14), 10, 0.4, 0, 0.5);
  }
  // 핵 덩어리 이름 (G-23): 큰 폴더 이름을 덩어리 위에 옅게. 확대해 폴더 이름이 보이기 시작하면 사라진다
  const clusters = [];
  function makeClusterLabels() {
    for (const c of clusters) c.text.destroy();
    clusters.length = 0;
    if (!L?.clusters?.length) return;
    for (const c of L.clusters) {
      const t = new Text({ text: cut(c.title, 22), resolution: 2, style: { fontFamily: FONT, fontSize: 11, fontWeight: '600', fill: C.textStrong, letterSpacing: 0.6 } });
      t.anchor.set(0.5);
      t.position.set(c.x, c.y);
      clusterLabels.addChild(t);
      clusters.push({ ...c, text: t });
    }
  }
  function clusterAt(w) {
    let best = null;
    for (const c of clusters) if (Math.hypot(w.x - c.x, w.y - c.y) <= c.r && (!best || c.r < best.r)) best = c;
    return best;
  }

  // 잔광 (G-24): 최근 24시간에 만들었거나 고친 점 — 새 기억이 어디인지. 점 수와 무관하게 최대 240개
  function makeAfterglow() {
    for (const a of after) a.s.destroy();
    after = [];
    if (S.afterglow === false) return;
    const now = Date.now(), from = stampOf(now - 864e5);
    const recent = [];
    for (const n of nodes) {
      const t = [n.time, n.created].filter(Boolean).sort().pop();
      if (t && t >= from && n.type !== '태그' && n.type !== '유령') recent.push({ n, t });
    }
    recent.sort((p, q) => (p.t < q.t ? 1 : -1));
    for (const { n, t } of recent.slice(0, 240)) {
      const s = new Sprite(glowTexture());
      s.anchor.set(0.5);
      s.position.set(n.x, n.y);
      afterLayer.addChild(s);
      const ageH = Math.max(0, (now - new Date(t).getTime()) / 36e5);
      after.push({ n, s, w: clamp(1 - ageH / 24, 0.25, 1), ph: hash01(n.id, 9) * TAU });
    }
    dirtyStyle = true;
  }

  // 미리 빛남 (G-18): 왼쪽 목록 줄에 마우스를 올리면 그 조건에 맞는 점을 밝힌다 (바뀔 때·배율이 바뀔 때만 다시 그림)
  function drawPeek(ns) {
    peekG.clear();
    if (!peek?.size) return;
    const byColor = new Map();
    for (const id of peek) {
      const n = byId.get(id);
      if (!n || !shown(n)) continue;
      const c = baseColor(n);
      (byColor.get(c) ?? byColor.set(c, []).get(c)).push(n);
    }
    for (const [c, list] of byColor) {
      for (const n of list) peekG.circle(n.x, n.y, Math.max(n.r * ns * 1.15, 1.6 / disp.k));
      peekG.fill({ color: c, alpha: 1 });
    }
    for (const list of byColor.values()) for (const n of list) if (!isCore(n)) peekG.circle(n.x, n.y, n.r * ns + 3 / disp.k);
    peekG.stroke({ width: 1, pixelLine: true, color: C.accent, alpha: 0.8 });
  }

  // 확대했을 때 화면 안에서 이름을 붙일 점 (카메라가 멈추고 120ms 뒤 한 번)
  function scanZoom() {
    zoomLabels = [];
    if (!tree) return;
    if (local()) {
      // 점이 적으면 모두, 많으면 태그를 빼고 연결 많은 8개만 (나머지는 올리면)
      const cand = nodes.filter((n) => shown(n) && n.id !== focusId);
      zoomLabels = cand.length <= 30 ? cand : cand.filter((n) => n.type !== '태그').sort((p, q) => (q.degree ?? 0) - (p.degree ?? 0)).slice(0, 8);
      return;
    }
    const k = disp.k, W = host.clientWidth, H = host.clientHeight;
    // 화면 네 귀퉁이를 세계로 (회전 포함) → 감싸는 상자
    const cs = [toWorld(0, 0), toWorld(W, 0), toWorld(0, H), toWorld(W, H)];
    const x0 = Math.min(...cs.map((p) => p.x)), x1 = Math.max(...cs.map((p) => p.x)), y0 = Math.min(...cs.map((p) => p.y)), y1 = Math.max(...cs.map((p) => p.y));
    const orbitOn = Math.log2(k) + 1 - S.textFade >= 0.3;
    const folderOn = k >= 1.6 * 2 ** S.textFade, docOn = k >= 2.6 * 2 ** S.textFade;
    if (!orbitOn && !folderOn) return;
    const orb = [], core = [];
    tree.visit((nd, qx0, qy0, qx1, qy1) => {
      if (!nd.length) {
        let d = nd;
        do {
          const n = d.data;
          if (n.x >= x0 && n.x <= x1 && n.y >= y0 && n.y <= y1) {
            if (!isCore(n)) { if (orbitOn) orb.push(n); } else if ((n.type === '폴더' && folderOn) || docOn) core.push(n);
          }
        } while ((d = d.next));
      }
      return qx0 > x1 || qx1 < x0 || qy0 > y1 || qy1 < y0;
    });
    const deg = (p, q) => (q.degree ?? 0) - (p.degree ?? 0);
    zoomLabels = [...orb.sort(deg).slice(0, 60), ...core.sort((p, q) => (p.type === '폴더' ? -1 : 0) - (q.type === '폴더' ? -1 : 0) || deg(p, q)).slice(0, 40)];
  }

  // ── 카메라
  function fit(instant = false) {
    if (!L) return;
    const W = host.clientWidth || app.screen.width, H = host.clientHeight || app.screen.height;
    const k = clamp((Math.min(W, H) / 2 / L.fitR) * 0.96, 1 / 128, 8);
    flight = null;
    cam.tk = k; cam.tx = W / 2 + (S.facetsOpen && W > 1100 && !local() ? 60 : 0); cam.ty = H / 2;
    if (instant || calm) Object.assign(cam, { k: cam.tk, x: cam.tx, y: cam.ty });
  }
  // 호 이동 (G-21): 멀리 갈 땐 살짝 물러났다가 들어간다 — 로그 배율에 사인 꼴로 빼기. 가까우면 그냥 미끄러짐
  function flyCam(tx, ty, tk) {
    if (calm) { flight = null; Object.assign(cam, { k: tk, x: tx, y: ty, tk, tx, ty }); return; }
    const W = host.clientWidth, H = host.clientHeight;
    const c0 = { x: (W / 2 - cam.x) / cam.k, y: (H / 2 - cam.y) / cam.k };
    const c1 = { x: (W / 2 - tx) / tk, y: (H / 2 - ty) / tk };
    const dist = Math.hypot(c1.x - c0.x, c1.y - c0.y) * Math.min(cam.k, tk);
    const dip = dist > W * 0.7 ? clamp(Math.log(dist / (W * 0.5)) * 0.7, 0, 1.6) : 0;
    flight = { c0, c1, k0: cam.k, k1: tk, tx, ty, t: 0, dur: 0.6 + 0.3 * dip, dip, W, H };
    cam.tk = tk; cam.tx = tx; cam.ty = ty;
  }
  function stepFlight(dt) {
    const f = flight;
    f.t += dt;
    const e = ease(Math.min(1, f.t / f.dur));
    const k = Math.exp(lerp(Math.log(f.k0), Math.log(f.k1), e) - f.dip * Math.sin(Math.PI * e));
    const cx = lerp(f.c0.x, f.c1.x, e), cy = lerp(f.c0.y, f.c1.y, e);
    cam.k = k; cam.x = f.W / 2 - cx * k; cam.y = f.H / 2 - cy * k;
    if (f.t >= f.dur) { Object.assign(cam, { k: f.k1, x: f.tx, y: f.ty }); flight = null; }
  }
  function flyTo(id) {
    const n = byId.get(id);
    if (!n) return;
    const W = host.clientWidth, H = host.clientHeight;
    const k = Math.max(cam.tk, 1.1);
    const p = rw(n);
    flyCam(W / 2 - p.x * k, H / 2 - p.y * k, k);
    userMoved = true; flyUntil = clock + 0.6 + (flight?.dur ?? 0);
  }
  function flyToCluster(c) {
    const W = host.clientWidth, H = host.clientHeight;
    const k = clamp((Math.min(W, H) / 2 / (c.r * 1.3)), 0.05, 6);
    if (k < cam.tk * 1.2) return false;
    const p = rw(c);
    flyCam(W / 2 - p.x * k, H / 2 - p.y * k, k);
    userMoved = true;
    return true;
  }
  const ro = new ResizeObserver(() => {
    if (!userMoved) needFit = true;
    else if (clock < flyUntil && sel) flyTo(sel.id);
    scanDirty = true;
  });
  ro.observe(host);
  const toWorld = (sx, sy) => {
    const qx = (sx - disp.x) / disp.k, qy = (sy - disp.y) / disp.k;
    const c = Math.cos(-theta), sn = Math.sin(-theta);
    return { x: qx * c - qy * sn, y: qx * sn + qy * c };
  };

  // ── 입력: 휠 ×1.5, 끌기 = 이동(점은 안 움직임), 누름 = 열기 + 그 점으로 날아가기
  let drag = null;
  const ptr = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const pick = (sx, sy) => {
    if (!tree) return null;
    const w = toWorld(sx, sy);
    const n = tree.find(w.x, w.y, 14 / disp.k + 10);
    if (!n) return null;
    const screenR = n.r * Math.sqrt(disp.k);
    return Math.hypot(n.x - w.x, n.y - w.y) * disp.k <= Math.max(screenR, 5) + 4 ? n : null;
  };
  const touched = () => { lastInput = clock; };
  const grab = () => { if (flight) { flight = null; cam.tk = cam.k; cam.tx = cam.x; cam.ty = cam.y; } };
  const onWheel = (e) => {
    e.preventDefault();
    userMoved = true; touched(); grab();
    const { x, y } = ptr(e);
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
    const k = clamp(cam.tk * 1.5 ** (-(e.deltaY * unit) / 120), 1 / 128, 8);
    const wx = (x - cam.tx) / cam.tk, wy = (y - cam.ty) / cam.tk;
    cam.tk = k; cam.tx = x - wx * k; cam.ty = y - wy * k;
  };
  const onDown = (e) => {
    touched();
    const p = ptr(e);
    drag = { sx: p.x, sy: p.y, cx: cam.tx, cy: cam.ty, node: pick(p.x, p.y), moved: false };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('grabbing');
  };
  const onMove = (e) => {
    if (peek) { peek = null; peekKey = ''; }   // 그래프 위로 오면 목록 미리 빛남은 끝
    touched();
    const p = ptr(e);
    if (drag) {
      if (Math.hypot(p.x - drag.sx, p.y - drag.sy) > 3) drag.moved = true;
      if (drag.moved) {
        grab();
        cam.tx = drag.cx + (p.x - drag.sx); cam.ty = drag.cy + (p.y - drag.sy);
        cam.x = cam.tx; cam.y = cam.ty;
        userMoved = true;
      }
      return;
    }
    const n = pick(p.x, p.y);
    if (n !== hover) { hover = n; canvas.classList.toggle('pointer', !!n); }
    onHover?.(n ? { node: n, x: p.x, y: p.y, ctrl: e.ctrlKey || e.metaKey } : null);
  };
  const onUp = (e) => {
    canvas.classList.remove('grabbing');
    if (!drag) return;
    if (!drag.moved && drag.node) {
      if (!(e.ctrlKey || e.metaKey || e.button === 1)) pendingFly = drag.node.id;
      onOpen?.(drag.node, e);
    } else if (!drag.moved && !drag.node && S.clusterNames !== false) {
      const c = clusterAt(toWorld(drag.sx, drag.sy));
      if (c) flyToCluster(c);
    }
    drag = null;
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* 이미 놓음 */ }
  };
  const onLeave = () => { hover = null; onHover?.(null); };
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointerleave', onLeave);

  // ── 반짝임 24개
  const glints = [];
  for (let i = 0; i < 24; i++) {
    const s = new Sprite(glowTexture());
    s.anchor.set(0.5); s.blendMode = 'add'; s.alpha = 0;
    glintLayer.addChild(s);
    glints.push({ s, t: Math.random() * 4, dur: 2 + Math.random() * 3, n: null });
  }

  function applyStyle() {
    const lightGlow = C.dark ? 1 : 0;
    for (const n of nodes) {
      const vis = !(S.hideFiltered && n.hit === false) && !n.unrevealed && !n.future;
      n.sprite.visible = vis;
      n.sprite.tint = baseColor(n);
      n.sprite.alpha = baseAlpha(n);
      if (n.glow) {
        n.glow.visible = vis && lightGlow && n.hit !== false;
        n.glow.tint = n.sprite.tint;
        n.glow.alpha = (n.ring === 0 ? 0.6 : 0.26) * S.glow;
      }
    }
    glowLayer.visible = !!C.dark;
    const o = O();
    for (const st of [stars1, stars2]) { st.tint = o.star; st.blendMode = o.blend; st.visible = S.stars !== false; }
    stars1.alpha = C.dark ? 0.55 : 0.06; stars2.alpha = C.dark ? 0.35 : 0.04;
    halo.blendMode = C.dark ? 'add' : 'normal';
    for (const g of glints) g.s.blendMode = o.blend;
    for (const a of after) {
      a.s.visible = a.n.sprite.visible && a.n.hit !== false;
      a.s.tint = C.accent;
      a.s.blendMode = C.dark ? 'add' : 'normal';
    }
    for (const c of clusters) c.text.style.fill = C.textStrong;
    tree = quadtree(nodes.filter((n) => n.sprite.visible && n.hit !== false), (n) => n.x, (n) => n.y);
    peekKey = '';
  }
  function applyScale(k) {
    const ns = Math.sqrt(k) / k;
    for (const n of nodes) {
      n.sprite.width = n.sprite.height = n.r * ns * 2;
      if (n.glow) n.glow.width = n.glow.height = n.r * ns * 2 * (n.ring === 0 ? 7 : 5);
    }
    for (const a of after) a.s.width = a.s.height = Math.max(a.n.r * ns * 2 * 6, 26 / k);
    kApplied = k;
    peekKey = '';
  }

  // ── 매 프레임
  app.ticker.add((tk) => {
    const t0 = performance.now();
    const dt = Math.min(0.05, tk.deltaMS / 1000);
    clock += dt;
    if (needFit && host.clientWidth > 0 && L) { needFit = false; fit(true); }

    // 재생: 만든 순서대로 별이 켜진다
    if (reveal) {
      const n = Math.ceil((reveal.order.length * dt) / 6);
      for (let i = 0; i < n && reveal.i < reveal.order.length; i++) {
        const m = reveal.order[reveal.i++];
        m.unrevealed = false; m.sprite.visible = true; if (m.glow && C.dark) m.glow.visible = true;
      }
      if (reveal.i >= reveal.order.length) { reveal = null; dirtyStyle = true; }
    }
    if (dirtyStyle) { dirtyStyle = false; applyStyle(); leadKey = null; scanDirty = true; }

    // 카메라 (궤도 배치는 조금 느긋하게 10%, 날아가는 중이면 호 이동)
    const moving = !!flight || Math.abs(cam.k - cam.tk) / cam.tk > 0.002 || Math.abs(cam.x - cam.tx) > 0.5 || Math.abs(cam.y - cam.ty) > 0.5;
    if (flight) stepFlight(dt);
    else { cam.k = lerp(cam.k, cam.tk, 0.1); cam.x = lerp(cam.x, cam.tx, 0.1); cam.y = lerp(cam.y, cam.ty, 0.1); }
    if (moving) { lastCamMove = clock; scanDirty = true; }
    // 쉬는 동안 아주 느린 흔들림 (보여 주기용 — cam 값은 그대로)
    const idle = S.drift && !calm && clock - lastInput > 6 && !reveal;
    driftAmt = lerp(driftAmt, idle ? 1 : 0, idle ? 0.01 : 0.2);
    const ox = Math.sin(clock * 0.11) * 10 * driftAmt, oy = Math.cos(clock * 0.07) * 8 * driftAmt;
    const sm = 1 + Math.sin(clock * 0.05) * 0.015 * driftAmt;
    const W = app.screen.width, H = app.screen.height;
    disp.k = cam.k * sm; disp.x = (cam.x - W / 2) * sm + W / 2 + ox; disp.y = (cam.y - H / 2) * sm + H / 2 + oy;
    // 느린 회전 (G-19): 쉬는 동안만 10분에 한 바퀴. 손대면 그 자리에 멈춘다
    const spinOn = S.spin && !calm && !local() && clock - lastInput > 6 && !reveal && !flight;
    spinAmt = lerp(spinAmt, spinOn ? 1 : 0, spinOn ? 0.01 : 0.25);
    if (spinAmt > 0.001) { theta = (theta + dt * (TAU / 600) * spinAmt) % TAU; scanDirty = true; }
    world.scale.set(disp.k); world.position.set(disp.x, disp.y); world.rotation = theta;
    for (const [st, f] of [[stars1, 0.06], [stars2, 0.12]]) {
      if (st.width !== W || st.height !== H) { st.width = W; st.height = H; }
      st.tilePosition.set(disp.x * f, disp.y * f);
    }

    const k = disp.k;
    const ns = Math.sqrt(k) / k;
    if (dirtyScale || Math.abs(Math.log(k / (kApplied || k))) > 0.03) { dirtyScale = false; applyScale(k); placeHot(ns, Math.min(1, fanT)); }

    // 올린 점이 바뀌면 선 다발을 한 번 다시
    const lead = hover ?? sel;
    const lk = lead ? `${lead.id}|${S.fanDepth}|${S.fanMax}|${S.curve}|${S.linkThickness}` : null;
    if (lk !== leadKey) { leadKey = lk; buildFan(lead); placeHot(ns, calm ? 1 : 0); scanDirty = true; }
    if (fanT < 1) { fanT = Math.min(1, fanT + dt / 0.18); placeHot(ns, fanT); }
    fan.alpha = fanT;
    const pk = peek?.size ? `${peek.size}|${[...peek].slice(0, 3).join()}|${kApplied}` : '';
    if (pk !== peekKey) { peekKey = pk; drawPeek(ns); }
    const peeking = !!peek?.size && !lead;
    const dim = lead ? 0.25 : peeking ? 0.18 : 1;
    nodeLayer.alpha = lerp(nodeLayer.alpha, dim, 0.18);
    glowLayer.alpha = lerp(glowLayer.alpha, dim, 0.18);
    rest.alpha = lerp(rest.alpha, lead ? 0.15 : 1, 0.18);
    fixedLabels.alpha = lerp(fixedLabels.alpha, lead || peeking ? 0.25 : 1, 0.18);
    for (const f of fixed) { f.text.scale.set(1 / k); f.text.alpha = f.alpha; f.text.rotation = -theta; }
    // 덩어리 이름: 핵이 화면에서 충분히 크고, 폴더 이름이 아직 안 보일 때만
    const folderOn = k >= 1.6 * 2 ** S.textFade;
    const clOn = S.clusterNames !== false && !folderOn && !reveal;
    clusterLabels.visible = clOn;
    if (clOn) for (const c of clusters) { c.text.scale.set(1 / k); c.text.rotation = -theta; c.text.alpha = (c.r * k > 26 ? 0.5 : 0) * (lead || peeking ? 0.3 : 1); }
    // 잔광: 천천히 숨쉬기
    if (after.length) {
      afterLayer.alpha = lerp(afterLayer.alpha, lead ? 0.3 : 1, 0.18);
      for (const a of after) a.s.alpha = (C.dark ? 0.5 : 0.28) * a.w * (calm ? 0.8 : 0.65 + 0.35 * Math.sin(clock * 1.3 + a.ph)) * (timeCut ? 0 : 1);
    }

    // 효과: 고른 점 빛·고리·흐르는 빛, 올린 점 고리, 근거 고리·빛줄기, 맥박
    fx.clear();
    const th = 1.4 / k;
    if (sel && shown(sel)) {
      const breathe = calm ? 0.5 : 0.5 + 0.5 * Math.sin(clock * 2.4);
      const r = sel.r * ns;
      halo.visible = true; halo.position.set(sel.x, sel.y); halo.tint = C.accent;
      halo.width = halo.height = Math.max(r * (8 + breathe * 2), 60 / k);
      halo.alpha = (C.dark ? 0.45 : 0.2) + breathe * 0.15;
      fx.circle(sel.x, sel.y, r + 3 / k).stroke({ width: th * 1.3, color: C.accent, alpha: 0.95 });
      if (!calm) {
        const p = (clock * 0.55) % 1;
        fx.circle(sel.x, sel.y, r + 3 / k + p * Math.max(r * 2.2, 30 / k)).stroke({ width: th, color: C.accent, alpha: (1 - p) * 0.6 });
        let i = 0;
        for (const id of adj.get(sel.id) ?? []) {
          if (i++ >= 48) break;
          const m = byId.get(id);
          if (!shown(m)) continue;
          const d = Math.hypot(m.x - sel.x, m.y - sel.y) * k;
          const tt = (clock / Math.max(0.8, d / 240) + hash01(id)) % 1;
          const [x, y] = bez(sel, m, tt);
          const fade = Math.sin(Math.PI * tt);
          fx.circle(x, y, 4.5 / k).fill({ color: C.accent, alpha: 0.18 * fade });
          fx.circle(x, y, 1.8 / k).fill({ color: C.accent, alpha: 0.95 * fade });
        }
      }
    } else halo.visible = false;
    if (hover && hover !== sel) fx.circle(hover.x, hover.y, hover.r * ns + 3 / k).stroke({ width: th, color: C.focus, alpha: 0.9 });
    if (marks.size) {
      for (const id of marks) {
        const n = byId.get(id);
        if (!n) continue;
        fx.moveTo(0, 0).lineTo(n.x, n.y).stroke({ width: 1, pixelLine: true, color: C.accent, alpha: 0.5 });
        fx.circle(n.x, n.y, Math.max(n.r * ns * 1.8, 9 / k)).stroke({ width: 1.5 / k, color: C.accent, alpha: 0.95 });
      }
    }
    if (!calm) {
      const p = (clock / 1.6) % 1;
      for (const n of pulses) {
        if (!shown(n)) continue;
        fx.circle(n.x, n.y, n.r * ns + p * Math.max(n.r * ns * 3, 24 / k)).stroke({ width: th, color: n.live ? C.accent : C.warn, alpha: (1 - p) * 0.7 });
      }
    }

    // 반짝임: 각자 2~5초 주기로 보이는 점 자리에서 잠깐
    if (!calm && S.drift && nodes.length) {
      for (const g of glints) {
        g.t += dt;
        if (g.t >= g.dur || !g.n) {
          g.t = 0; g.dur = 2 + Math.random() * 3;
          g.n = nodes[Math.floor(Math.random() * nodes.length)];
        }
        const pp = g.t / g.dur, n = g.n;
        const on = shown(n) && n.hit !== false;
        g.s.visible = on;
        if (on) { g.s.position.set(n.x, n.y); g.s.width = g.s.height = Math.max(n.r * ns * 2 * 6, 14 / k); g.s.tint = baseColor(n); g.s.alpha = Math.sin(Math.PI * pp) * (C.dark ? 0.8 : 0.3) * (lead ? 0.3 : 1); }
      }
    } else for (const g of glints) g.s.visible = false;

    // 이름표
    if (scanDirty && clock - lastCamMove > 0.12) { scanDirty = false; scanZoom(); }
    const want = new Map();   // n → 'strong' | 'near' | 'zoom'
    for (const n of zoomLabels) want.set(n, 'zoom');
    if (lead) {
      let c = 0;
      for (const s of strands) { if (s.level !== 1) break; if (c++ >= 12) break; want.set(s.b, 'near'); }
    }
    for (const n of [hover, sel, focus]) if (n && shown(n)) want.set(n, 'strong');
    for (const n of labelLayer.children) n.visible = false;
    for (const [n, how] of want) {
      const t = labelOf(n);
      const strong = how !== 'zoom';
      if (t.labelStrong !== strong) { t.labelStrong = strong; t.style.fill = strong ? C.textStrong : C.text; }
      t.visible = true;
      t.alpha = how === 'strong' ? 1 : how === 'near' ? 0.92 : lead ? 0.2 : 0.6;
      t.scale.set((how === 'strong' ? 1.08 : 1) / k);
      t.rotation = -theta;
      const off = (n.r * ns + 6 / k);
      if (isCore(n) || n.ring === 0) {
        // 화면 아래쪽 = 세계에서 -theta 방향으로 돌린 아래
        t.anchor.set(0.5, 0);
        const dx = -Math.sin(theta) * off, dy = Math.cos(theta) * off;
        t.position.set(n.x + dx, n.y + dy);
      } else {
        const ca = Math.cos(n.a ?? 0), sa = Math.sin(n.a ?? 0);
        const sca = Math.cos((n.a ?? 0) + theta), ssa = Math.sin((n.a ?? 0) + theta);
        t.anchor.set(0.5 - 0.5 * sca, 0.5 - 0.5 * ssa);
        t.position.set(n.x + ca * off, n.y + sa * off);
      }
    }

    const ms = performance.now() - t0;
    frameMs.push(ms); if (frameMs.length > 120) frameMs.shift();
    fpsAcc += app.ticker.FPS; fpsN++;
    if (fpsN >= 30) { fpsAvg = Math.round(fpsAcc / fpsN); onFps?.(fpsAvg); fpsAcc = 0; fpsN = 0; }
  });

  function setSettings(next) {
    const prev = S;
    S = { ...S, ...next };
    if (lastData && (['coreSpacing', 'rowLen', 'coreOrder', 'local'].some((k) => prev[k] !== S[k]) || (prev.deptOrder ?? []).join() !== (S.deptOrder ?? []).join())) setData(lastData);
    if (prev.nodeSize !== S.nodeSize) { for (const n of nodes) n.r = size(n); dirtyScale = true; leadKey = null; }
    if (['palette', 'glow', 'hideFiltered'].some((k) => prev[k] !== S[k])) { dirtyStyle = true; drawGrid(); placeNebula(); }
    if (['restLinks', 'curve'].some((k) => prev[k] !== S[k])) drawRest();
    if (prev.grid !== S.grid) grid.visible = S.grid !== false;
    if (prev.stars !== S.stars) dirtyStyle = true;
    if (prev.textFade !== S.textFade) scanDirty = true;
    if (prev.afterglow !== S.afterglow) makeAfterglow();
    if (prev.spin && !S.spin) { theta = 0; spinAmt = 0; scanDirty = true; }
  }

  function setColors(c) {
    C = c;
    for (const n of nodes) if (n.label) { n.label.destroy(); n.label = null; }
    drawGrid(); drawRest(); makeFixedLabels(); placeNebula(); makeClusterLabels();
    dirtyStyle = true; leadKey = null; peekKey = '';
  }

  return {
    setData, setSettings, setColors,
    // 재생: 만든 순서대로 별이 켜진다 (움직임 줄이기면 전체 보기만)
    animate: () => {
      userMoved = false; fit();
      if (calm) return;
      const order = nodes.filter((n) => n.sprite.visible).sort((a, b) => String(a.created ?? '').localeCompare(String(b.created ?? '')));
      for (const n of order) { n.unrevealed = true; n.sprite.visible = false; if (n.glow) n.glow.visible = false; }
      reveal = { order, i: 0 };
    },
    setMarks: (ids) => {
      marks = new Set(ids ?? []);
      const pts = nodes.filter((n) => marks.has(n.id));
      if (!pts.length) return;
      const rp = pts.map(rw);
      const xs = [0, ...rp.map((p) => p.x)], ys = [0, ...rp.map((p) => p.y)];
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const W = host.clientWidth, H = host.clientHeight;
      const kk = clamp(Math.min((W - 240) / Math.max(200, x1 - x0), (H - 240) / Math.max(200, y1 - y0)), 0.08, 1.4);
      flyCam(W / 2 - ((x0 + x1) / 2) * kk, H / 2 - ((y0 + y1) / 2) * kk, kk);
      userMoved = true;
    },
    // 미리 빛남 (G-18): 점 id 목록 | null
    setPreview: (ids) => { peek = ids?.length ? new Set(ids) : null; peekKey = ''; },
    // 시간 띠 (G-20): 'YYYY-MM-DDTHH:mm' 뒤에 만든 점은 끈다 | null = 모두
    setTimeCut: (stamp) => {
      timeCut = stamp || null;
      for (const n of nodes) n.future = !!(timeCut && n.created && n.created > timeCut);
      dirtyStyle = true; leadKey = null; drawRest();
    },
    // 고른 점: 누름에서 왔으면 그 점으로 날아가고, 다른 경로면 화면 밖일 때만
    setSelected: (id) => {
      selId = id ?? null;
      sel = selId ? byId.get(selId) ?? null : null;
      if (sel && S.flyOnPick) {
        if (pendingFly === sel.id) flyTo(sel.id);
        else {
          const p = rw(sel), sx = p.x * cam.tk + cam.tx, sy = p.y * cam.tk + cam.ty;
          if (sx < 0 || sy < 0 || sx > host.clientWidth || sy > host.clientHeight) flyTo(sel.id);
        }
      }
      pendingFly = null;
    },
    flyTo,
    // 진단: 점의 화면 좌표 (시험에서 마우스를 올려 볼 때)
    screenOf: (id) => { const n = byId.get(id); if (!n) return null; const p = rw(n); return { x: p.x * disp.k + disp.x, y: p.y * disp.k + disp.y }; },
    fit: () => { userMoved = false; fit(); },
    // 진단: 회전 각을 바로 넣어 본다 (시험용)
    setTheta: (v) => { theta = Number(v) || 0; scanDirty = true; peekKey = ''; },
    onFps: (fn) => { onFps = fn; },
    pause: (on) => { if (on) app.ticker.stop(); else app.ticker.start(); },
    stats: () => {
      const sorted = [...frameMs].sort((a, b) => a - b);
      return { layout: local() ? 'local-orbit' : 'orbit', theta: Math.round(theta * 1000) / 1000, flying: !!flight, afterglow: after.length, clusters: clusters.length, peek: peek?.size ?? 0, hiddenByTime: nodes.filter((n) => n.future).length, nodes: nodes.length, links: links.length, layoutMs: Math.round(layoutMs * 10) / 10, fanStrands: strands.length, labels: labelLayer.children.filter((t) => t.visible).length, fpsAvg, frameMsP95: Math.round((sorted[Math.floor(sorted.length * 0.95)] ?? 0) * 100) / 100 };
    },
    destroy: () => {
      ro.disconnect();
      canvas.removeEventListener('wheel', onWheel);
      app.destroy(true, { children: true, texture: false });
    },
  };
}
