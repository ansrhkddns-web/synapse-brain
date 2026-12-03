// 기억 궤도 배치 계산 시험 (기억 탭 고도화 G-17 — 설계서 9.1)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLocalOrbit, computeOrbitLayout, ringOf } from '../web/src/graph/orbit.js';

function fake({ docs = 3000, folders = 200, works = 40, extra = [] } = {}) {
  const nodes = [{ id: '비서실장', type: '총괄', degree: 10 }];
  const links = [];
  const depts = ['개발실', '기획실', '비서실'];
  for (const d of depts) { nodes.push({ id: `부서:${d}`, type: '부서', dept: d, degree: 5 }); links.push({ source: '비서실장', target: `부서:${d}`, kind: 'tree' }); }
  for (let i = 0; i < 5; i++) { const d = depts[i % 3]; nodes.push({ id: `하위:${d}/u${i}`, type: '하위', dept: d, title: `u${i}`, order: i, degree: 2 }); }
  for (let i = 0; i < works; i++) { const d = depts[i % 3]; nodes.push({ id: `W-${i}`, type: '작업', dept: d, unit: i % 4 ? null : `u${i % 5}`, created: `2026-11-${String(1 + (i % 28)).padStart(2, '0')}`, degree: 2 }); }
  for (let i = 0; i < 6; i++) nodes.push({ id: `D-${i}`, type: '결정', dept: depts[i % 3], degree: 1 });
  for (let i = 0; i < folders; i++) { const p = i < 10 ? null : `F-${i % 10}`; nodes.push({ id: `F-${i}`, type: '폴더', parent: p, degree: 3 }); if (p) links.push({ source: p, target: `F-${i}`, kind: 'tree' }); }
  for (let i = 0; i < docs; i++) { const p = `F-${i % folders}`; nodes.push({ id: `R-${i}`, type: '참고', parent: p, created: `2026-10-${String(1 + (i % 28)).padStart(2, '0')}`, degree: 1 }); links.push({ source: p, target: `R-${i}`, kind: 'tree' }); }
  nodes.push(...extra);
  return { nodes, links };
}
const OPTS = { deptOrder: ['비서실', '기획실', '개발실'] };

test('모든 점에 좌표가 있고 NaN이 없다', () => {
  const data = fake();
  const L = computeOrbitLayout(data, OPTS);
  assert.equal(L.pos.size, data.nodes.length);
  for (const [, p] of L.pos) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
});

test('같은 입력이면 같은 좌표 (결정적)', () => {
  const a = computeOrbitLayout(fake(), OPTS), b = computeOrbitLayout(fake(), OPTS);
  for (const [id, p] of a.pos) { const q = b.pos.get(id); assert.equal(p.x, q.x); assert.equal(p.y, q.y); }
});

test('핵: 참고·폴더는 핵 원 안, 같은 폴더 문서끼리 뭉친다', () => {
  const data = fake();
  const L = computeOrbitLayout(data, OPTS);
  const core = data.nodes.filter((n) => ringOf(n) === 0.5);
  for (const n of core) { const p = L.pos.get(n.id); assert.ok(Math.hypot(p.x, p.y) <= L.coreR * 1.02, n.id); }
  const mean = (list) => { let s = 0, c = 0; for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { s += Math.hypot(list[i].x - list[j].x, list[i].y - list[j].y); c++; } return s / c; };
  const sample = core.filter((_, i) => i % 15 === 0).map((n) => L.pos.get(n.id));
  const kids = data.nodes.filter((n) => n.parent === 'F-37').map((n) => L.pos.get(n.id));
  assert.ok(mean(kids) < mean(sample) * 0.35, `${mean(kids)} vs ${mean(sample)}`);
});

test('궤도 점은 자기 부서 부채꼴 안, 서로 겹치지 않는다', () => {
  const data = fake();
  const L = computeOrbitLayout(data, OPTS);
  const sec = new Map(L.sectors.map((s) => [s.dept, s]));
  const orb = data.nodes.filter((n) => ringOf(n) >= 2 && ringOf(n) <= 4);
  const norm = (a, lo) => { let x = a; while (x < lo) x += Math.PI * 2; while (x > lo + Math.PI * 2) x -= Math.PI * 2; return x; };
  for (const n of orb) {
    const s = sec.get(n.dept ?? '공통'), a = norm(L.pos.get(n.id).a, s.a0);
    assert.ok(a >= s.a0 - 1e-6 && a <= s.a1 + 1e-6, n.id);
  }
  const pts = data.nodes.filter((n) => ringOf(n) >= 1 && ringOf(n) <= 4).map((n) => L.pos.get(n.id));
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) assert.ok(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) >= 14 * 0.9);
});

test('참고 문서 하나를 더해도 궤도 점은 그대로', () => {
  const a = computeOrbitLayout(fake(), OPTS);
  const b = computeOrbitLayout(fake({ extra: [{ id: 'R-new', type: '참고', parent: 'F-3', degree: 1 }] }), OPTS);
  for (const [id, p] of a.pos) if (p.ring >= 1) { const q = b.pos.get(id); assert.ok(Math.abs(p.x - q.x) < 1e-6 && Math.abs(p.y - q.y) < 1e-6, id); }
});

test('실제 크기(4,400점)에서 30ms 안', () => {
  const data = fake({ docs: 4000, folders: 300, works: 120 });
  computeOrbitLayout(data, OPTS);
  const t = performance.now();
  computeOrbitLayout(data, OPTS);
  assert.ok(performance.now() - t < 30 * 3, `${performance.now() - t}ms`);   // 시험 기계 여유 3배
});

test('빠진 자료에도 예외 없이 결과', () => {
  assert.doesNotThrow(() => computeOrbitLayout({ nodes: [], links: [] }));
  assert.doesNotThrow(() => computeOrbitLayout({ nodes: [{ id: 'W-1', type: '작업', degree: 0 }], links: [] }));
  assert.doesNotThrow(() => computeOrbitLayout({ nodes: [{ id: 't', type: '태그', degree: 0 }, { id: 'g', type: '유령', degree: 0 }], links: [] }));
});

// ── 2차 (G-22 · G-23 · G-25)
test('나이순 핵: 오래된 문서가 새 문서보다 안쪽', () => {
  const data = fake({ docs: 600, folders: 40 });
  data.nodes.forEach((n, i) => { if (n.type === '참고') n.created = `2026-${String(1 + (i % 12)).padStart(2, '0')}-01`; });
  const L = computeOrbitLayout(data, { ...OPTS, coreOrder: 'age' });
  const core = data.nodes.filter((n) => n.type === '참고');
  const r = (m) => { const xs = core.filter((n) => n.created.startsWith(m)).map((n) => { const p = L.pos.get(n.id); return Math.hypot(p.x, p.y); }); return xs.reduce((a, b) => a + b, 0) / xs.length; };
  assert.ok(r('2026-01') < r('2026-06') && r('2026-06') < r('2026-12'), `${r('2026-01')} ${r('2026-06')} ${r('2026-12')}`);
  assert.equal(L.clusters.length, 0);
});

test('핵 덩어리: 큰 폴더마다 이름 자리, 핵 안에', () => {
  const L = computeOrbitLayout(fake(), OPTS);
  assert.ok(L.clusters.length >= 3 && L.clusters.length <= 16, String(L.clusters.length));
  for (const c of L.clusters) { assert.ok(Math.hypot(c.x, c.y) <= L.coreR, c.id); assert.ok(c.r > 0 && c.n >= 30); }
});

test('작은 그래프 궤도풍: 가운데 문서가 중심, 이웃은 단계별 원', () => {
  const nodes = ['C', 'a', 'b', 'c', 'a1', 'a2', 'b1', 'x'].map((id) => ({ id, type: id === 'C' ? '작업' : '참고', degree: 1 }));
  const links = [['C', 'a'], ['C', 'b'], ['C', 'c'], ['a', 'a1'], ['a', 'a2'], ['b', 'b1']].map(([source, target]) => ({ source, target, kind: 'link' }));
  const L = computeLocalOrbit({ nodes, links }, 'C');
  const d = (id) => { const p = L.pos.get(id); return Math.hypot(p.x, p.y); };
  assert.equal(d('C'), 0);
  assert.ok(Math.abs(d('a') - d('b')) < 1e-6 && d('a') > 0);
  assert.ok(d('a1') > d('a') + 1);
  assert.ok(d('x') >= d('a1'));   // 이어지지 않은 점은 맨 바깥
  for (const [, p] of L.pos) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
  assert.doesNotThrow(() => computeLocalOrbit({ nodes: [], links: [] }, 'none'));
});
