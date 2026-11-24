// 보관함 캐시: 쓴 파일만 갈아 끼우고, 바깥에서 고친 파일만 전체를 다시 읽게 한다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../lib/store.mjs';
import { loadVault } from '../lib/vault.mjs';

function vault() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-cache-'));
  fs.mkdirSync(path.join(root, '부서', '분석실'), { recursive: true });
  fs.writeFileSync(path.join(root, '부서', '분석실', '규칙.md'), '---\ntype: 부서\nname: 분석실\n---\n# 분석실\n');
  fs.mkdirSync(path.join(root, '작업'));
  return root;
}

test('보관함 캐시: 로그를 쓰면 그 파일 항목만 바뀌고, 나머지는 같은 객체 · 내용은 다시 읽은 것과 같다', async () => {
  const root = vault();
  const store = createStore(root);
  const a = await store.createTask({ dept: '분석실', title: '하나', instruction: 'a' });
  const b = await store.createTask({ dept: '분석실', title: '둘', instruction: 'b' });
  const before = store.files();
  await store.appendLog(a, '진행 한 줄');
  const after = store.files();
  assert.notEqual(before, after);
  const relA = `작업/${a}.md`, relB = `작업/${b}.md`;
  assert.equal(after.find((f) => f.rel === relB), before.find((f) => f.rel === relB));   // 안 바뀐 파일은 같은 객체
  const fresh = loadVault(root).files;
  assert.deepEqual(after.map((f) => f.rel), fresh.map((f) => f.rel));                    // 순서도 같다
  assert.deepEqual(after.find((f) => f.rel === relA), fresh.find((f) => f.rel === relA));
  assert.match(after.find((f) => f.rel === relA).body, /진행 한 줄/);
  // 내 쓰기는 감시가 알려 와도 내 것으로 안다 · 바깥에서 고치면 아니다
  assert.equal(store.isOwnWrite(relA), true);
  const file = path.join(root, '작업', `${a}.md`);
  fs.appendFileSync(file, '\n바깥에서 덧붙임\n');
  assert.equal(store.isOwnWrite(relA), false);
});

test('보관함 캐시: 바깥 변경은 뒤에서 비동기로 다시 읽어 갈아 끼우고, 그동안은 옛 캐시로 답한다', async () => {
  const root = vault();
  const store = createStore(root);
  const a = await store.createTask({ dept: '분석실', title: '하나', instruction: 'a' });
  const before = store.files();
  fs.writeFileSync(path.join(root, '작업', 'W-999999-001.md'), '---\ntype: 작업\nid: W-999999-001\ntitle: 바깥\nstatus: 실행중\ndept: 분석실\n---\n# 바깥\n');
  let done = false;
  store.refresh(() => { done = true; });
  assert.equal(store.files(), before);                        // 바로는 옛 캐시
  for (let i = 0; i < 200 && !done; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(done);
  assert.deepEqual(store.files().map((f) => f.rel), loadVault(root).files.map((f) => f.rel));
  assert.ok(store.files().some((f) => f.rel === 'W-999999-001.md' || f.rel === '작업/W-999999-001.md'));
  assert.ok(store.files().some((f) => f.rel === `작업/${a}.md`));
});

test('보관함 캐시(2차): 새 작업은 다시 읽지 않고 제자리에 끼우고 · 내용이 다른 같은 크기 덮어쓰기는 내 것이 아니고 · 알림은 요청마다 한 번', async () => {
  const root = vault();
  const store = createStore(root);
  const a = await store.createTask({ dept: '분석실', title: '하나', instruction: 'a' });
  store.files();
  const b = await store.createTask({ dept: '분석실', title: '둘', instruction: 'b' });
  assert.deepEqual(store.files().map((f) => f.rel), loadVault(root).files.map((f) => f.rel));
  assert.ok(store.files().some((f) => f.rel === `작업/${b}.md`));
  // 같은 크기·같은 시각으로 바깥에서 다른 내용을 쓰면 내 것이 아니다
  const rel = `작업/${a}.md`, file = path.join(root, rel);
  await store.appendLog(a, 'x');
  const st = fs.statSync(file);
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, text.replace(/x(\s*)$/, 'y$1'));
  fs.utimesSync(file, st.atime, st.mtime);
  assert.equal(store.isOwnWrite(rel), false);
  // 알림: 도는 중에 더 부른 것까지 각각 한 번
  let na = 0, nb = 0;
  store.refresh(() => { na += 1; });
  store.refresh(() => { nb += 1; });
  for (let i = 0; i < 200 && (na === 0 || nb === 0); i++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(na, 1); assert.equal(nb, 1);
});
