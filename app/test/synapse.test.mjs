// 참고 폴더 탐색: synapse()는 훑지 않고 바로 답하며, 뒤 탐색은 루프를 막지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { synapse, idle, scanRoot } from '../lib/synapse.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

test('참고 폴더: 첫 답은 바로(빈 결과), 뒤 탐색 뒤에 점이 생기고 그동안 루프는 50ms 넘게 멈추지 않는다', async () => {
  const root = tmp('brain-syn-');
  for (let i = 0; i < 2000; i++) put(path.join(root, `d${i % 40}`, `문서${i}.md`), `# ${i}\n\`d${(i + 1) % 40}/문서${i + 1}.md\`\n${'가'.repeat(200)}`);
  const t0 = Date.now();
  const first = synapse([{ root, dept: '개발실' }]);
  assert.ok(Date.now() - t0 < 50);
  assert.equal(first.scans[0].nodes.size, 0);
  let worst = 0, prev = Date.now();
  const tick = setInterval(() => { const n = Date.now(); worst = Math.max(worst, n - prev - 10); prev = n; }, 10);
  await idle();
  clearInterval(tick);
  const s = synapse([{ root, dept: '개발실' }]);
  const docs = [...s.scans[0].nodes.values()].filter((n) => n.type === '참고');
  assert.equal(docs.length, 2000);
  assert.ok(s.scans[0].links.length >= 1900);
  assert.ok(worst < 50, `루프 최대 지연 ${worst}ms`);
});

test('참고 폴더: .git 저장소는 README만, 한 갈래 폴더는 합치고, 30만 자 뒤의 링크는 무시', async () => {
  const root = tmp('brain-syn2-');
  put(path.join(root, 'engine', '.git', 'HEAD'), 'x');
  put(path.join(root, 'engine', 'README.md'), '# 엔진');
  put(path.join(root, 'engine', 'docs', 'a.md'), '# a');
  put(path.join(root, 'tools', 'render', 'guide.md'), '# 가이드');
  put(path.join(root, 'long.md'), `${'x'.repeat(300_100)} \`tools/render/guide.md\``);
  put(path.join(root, 'short.md'), '`tools/render/guide.md`');
  const s = await scanRoot(root, '개발실');
  const titles = [...s.nodes.values()].map((n) => n.title);
  assert.ok(titles.includes('engine'));
  assert.ok(!titles.includes('a'));
  assert.ok(titles.includes('tools/render'));
  const guide = [...s.nodes.values()].find((n) => n.title === 'guide').id;
  const from = (name) => [...s.nodes.values()].find((n) => n.title === name).id;
  assert.ok(s.links.some(([a, b]) => a === from('short') && b === guide));
  assert.ok(!s.links.some(([a]) => a === from('long')));
});

test('참고 폴더: 겹친 루트는 안쪽 문서를 한 번만, 안쪽 부서로 — 바깥→안쪽 링크는 살아 있다', async () => {
  const outer = tmp('brain-syn3-');
  const inner = path.join(outer, 'proj');
  put(path.join(outer, '목록.md'), '`proj/설계.md`');
  put(path.join(inner, '설계.md'), '# 설계');
  const roots = [{ root: outer, dept: '바깥' }, { root: inner, dept: '안쪽' }];
  synapse(roots);
  await idle();
  const s = synapse(roots);
  const all = s.scans.flatMap((x) => [...x.nodes.values()]);
  const design = all.filter((n) => n.title === '설계');
  assert.equal(design.length, 1);
  assert.equal(design[0].dept, '안쪽');
  const list = all.find((n) => n.title === '목록');
  assert.ok(s.scans.some((x) => x.links.some(([a, b]) => a === list.id && b === design[0].id)));
});

test('참고 폴더: 탐색이 도는 동안 다시 불러도 같은 폴더를 두 번 훑지 않는다', async () => {
  const { onScan } = await import('../lib/synapse.mjs');
  const root = tmp('brain-syn4-');
  for (let i = 0; i < 300; i++) put(path.join(root, `d${i % 10}`, `f${i}.md`), `# ${i}`);
  let n = 0;
  const off = onScan(({ root: r }) => { if (r === root) n += 1; });
  synapse([{ root, dept: '개발실' }]);
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 5; i++) { synapse([{ root, dept: '개발실' }]); await new Promise((r) => setTimeout(r, 1)); }
  await idle();
  off();
  assert.equal(n, 1);
});

test('참고 폴더: 하위 문서의 루트 기준 경로도 안쪽 루트로 잇고, 기다리던 옛 설정은 새 설정으로 바뀐다', async () => {
  const outer = tmp('brain-syn5-');
  const inner = path.join(outer, 'proj');
  put(path.join(outer, 'sub', 'source.md'), '`proj/target.md`');
  put(path.join(inner, 'target.md'), '# target');
  const roots = [{ root: outer, dept: '바깥' }, { root: inner, dept: '안쪽' }];
  synapse(roots); await idle();
  const s = synapse(roots);
  const all = s.scans.flatMap((x) => [...x.nodes.values()]);
  const src = all.find((n) => n.title === 'source'), dst = all.find((n) => n.title === 'target');
  assert.ok(s.scans.some((x) => x.links.some(([a, b]) => a === src.id && b === dst.id)));
  // A → B → A 로 부서가 바뀌면 마지막(A)으로 끝난다
  const r = tmp('brain-syn6-');
  for (let i = 0; i < 200; i++) put(path.join(r, `d${i % 5}`, `f${i}.md`), `# ${i}`);
  synapse([{ root: r, dept: 'A' }]);
  await new Promise((x) => setImmediate(x));
  synapse([{ root: r, dept: 'B' }]);
  synapse([{ root: r, dept: 'A' }]);
  await idle();
  const fin = synapse([{ root: r, dept: 'A' }]);
  await idle();
  assert.equal(synapse([{ root: r, dept: 'A' }]).scans[0].dept, 'A');
  assert.equal(fin.scans[0].dept, 'A');
});

test('참고 폴더(2차): 캐시가 이미 지금 설정이면 줄에 남은 옛 설정을 치운다', async () => {
  const r = tmp('brain-syn7-'), q = tmp('brain-syn8-');
  for (let i = 0; i < 50; i++) put(path.join(r, `f${i}.md`), `# ${i}`);
  for (let i = 0; i < 400; i++) put(path.join(q, `d${i % 10}`, `f${i}.md`), `# ${i}`);
  synapse([{ root: r, dept: 'A' }]); await idle();               // R은 A로 캐시
  synapse([{ root: q, dept: 'Q' }]);                             // Q가 도는 중
  await new Promise((x) => setImmediate(x));
  synapse([{ root: r, dept: 'B' }]);                             // R을 B로 (줄에 섬)
  synapse([{ root: r, dept: 'A' }]);                             // 다시 A (캐시 적중)
  await idle();
  assert.equal(synapse([{ root: r, dept: 'A' }]).scans[0].dept, 'A');
});
