// 보관함 보호 2선 (lib/vaultguard.mjs) 단위 시험 — 가짜 store, 임시 폴더
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVaultGuard } from '../lib/vaultguard.mjs';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-guard-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-guarddata-'));
  for (const d of ['작업', '결정', '기억']) fs.mkdirSync(path.join(root, d));
  fs.writeFileSync(path.join(root, '작업', 'W-1.md'), '원래');
  fs.writeFileSync(path.join(root, '기억', '오래된.md'), '옛 글');
  const cards = [];
  const store = {
    root, refresh: () => {}, listDecisions: () => [],
    readTask: () => ({ data: { status: '실행중' } }),
    createDecision: async (x) => { cards.push(x); return `D-${cards.length}`; },
  };
  return { root, data, store, cards };
}

test('서버가 쓴 파일·늘 덧붙는 기억 파일은 변경으로 세지 않고, 바뀐 것만 카드에', async () => {
  const { root, data, store, cards } = setup();
  const g = createVaultGuard({ store, dataDir: data });
  g.begin('W-1');
  fs.writeFileSync(path.join(root, '작업', 'W-1.md'), '서버가 씀');
  g.noteServerWrite('작업/W-1.md');
  fs.writeFileSync(path.join(root, '기억', '배움-2026-12.md'), '배움 한 줄');
  fs.writeFileSync(path.join(root, '기억', '오래된.md'), '누가 고침');
  const r = await g.end('W-1');
  assert.deepEqual(r.restored, []);
  assert.deepEqual(r.unknown.map((c) => c.rel), ['기억/오래된.md']);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].kind, '보호');
  assert.match(cards[0].background, /```guard/);
  assert.equal(g.active(), false);
});

test('같은 때 실행 둘: 사본을 함께 쓰고 카드는 마지막에 한 번 · restore는 guard 폴더 밖을 거절', async () => {
  const { root, data, store, cards } = setup();
  const g = createVaultGuard({ store, dataDir: data });
  const d1 = g.begin('W-1');
  const d2 = g.begin('W-2');
  assert.equal(d1, d2);
  fs.writeFileSync(path.join(root, '결정', 'D-9.md'), '새 결정');
  const first = await g.end('W-1');
  assert.equal(first.pending, true);
  assert.equal(cards.length, 0);
  const last = await g.end('W-2');
  assert.equal(cards.length, 1);
  assert.deepEqual(last.unknown.map((c) => c.what), ['생김']);
  const out = g.restore('```guard\n{"dir":"C:/Windows","files":[{"rel":"작업/W-1.md","what":"바뀜"}],"status":"검수"}\n```');
  assert.deepEqual(out.restored, []);
  const ok = g.restore(cards[0].background);
  assert.deepEqual(ok.restored, ['결정/D-9.md']);
  assert.equal(fs.existsSync(path.join(root, '결정', 'D-9.md')), false);
  assert.ok(fs.existsSync(path.join(d1, 'after', '결정', 'D-9.md')), '지우지 않고 after/로');
});

test('cleanup: 30일 지난 guard 폴더만 휴지통 도우미로', async () => {
  const { data, store } = setup();
  const moved = [];
  const g = createVaultGuard({ store, dataDir: data, trash: async (p) => { moved.push(path.basename(p)); }, now: () => new Date(Date.now() + 31 * 86_400_000) });
  fs.mkdirSync(path.join(data, 'guard', 'W-1-old'), { recursive: true });
  assert.equal(await g.cleanup(), 1);
  assert.deepEqual(moved, ['W-1-old']);
});
