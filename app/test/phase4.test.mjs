// 4단계: 문서 대조(산출물 확인) · Claude 사용량(토큰) · 알림(새로 생긴 것만)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exists, verify } from '../lib/checks.mjs';
import { createTokens, usageOf, seekStart } from '../lib/tokens.mjs';
import { createNotifier } from '../lib/notify.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('문서 대조: 경로·* 조각·비어 있지 않은 폴더, 앞서 간 단계와 빠진 단계', () => {
  const root = tmp('brain-chk-');
  const film = path.join(root, 'cache', 'movie_a');
  fs.mkdirSync(path.join(film, 'source'), { recursive: true });
  fs.writeFileSync(path.join(film, 'source', 'a.mp4'), 'x');
  fs.mkdirSync(path.join(film, 'tts'), { recursive: true });   // 빈 폴더 = 아직
  fs.writeFileSync(path.join(film, 'script.json'), '{}');
  fs.mkdirSync(path.join(root, 'out', 'movie_a-'), { recursive: true });
  fs.writeFileSync(path.join(root, 'out', 'movie_a-', 'final.mp4'), 'x');

  assert.equal(exists(`${film}\\source\\`), true);
  assert.equal(exists(`${film}\\tts\\`), false);
  assert.equal(exists(`${root}\\out\\movie_a*\\*.mp4`), true);
  assert.equal(exists(`${root}\\out\\movie_b*\\*.mp4`), false);

  const p = {
    id: 'p', slug: 'movie_a', workdir: path.join(root, 'cache'), stages: ['원본', '대본', '확인', '나레이션', '렌더'], stage: '확인',
    steps: { 원본: { check: '{workdir}\\{slug}\\source\\' }, 대본: { check: ['{workdir}\\{slug}\\script.json', '{workdir}\\{slug}\\없음.md'] }, 나레이션: { check: '{workdir}\\{slug}\\tts\\' }, 렌더: { check: `${root}\\out\\{slug}*\\*.mp4` } },
  };
  const v = verify(p, { fresh: true });
  assert.deepEqual(v.stages, { 원본: true, 대본: false, 확인: null, 나레이션: false, 렌더: true });
  assert.equal(v.ahead, '렌더');          // 문서는 확인인데 렌더 결과가 이미 있다
  assert.deepEqual(v.missing, ['대본']);  // 지난 단계인데 산출물이 모자란다
});

test('사용량: 같은 응답은 한 번만, 오늘·5시간 창·세션별', () => {
  const dir = tmp('brain-tok-');
  const proj = path.join(dir, 'D--x');
  fs.mkdirSync(proj);
  const now = Date.now();
  const line = (id, t, sess, out) => JSON.stringify({ type: 'assistant', sessionId: sess, requestId: `r${id}`, timestamp: new Date(t).toISOString(), message: { id: `m${id}`, model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: out, cache_read_input_tokens: 100, cache_creation_input_tokens: 10 } } });
  fs.writeFileSync(path.join(proj, 'a.jsonl'), [line(1, now - 60_000, 'A', 5), line(1, now - 60_000, 'A', 5), line(2, now - 6 * 3600_000, 'A', 7), '{"type":"user"}', line(3, now - 1000, 'B', 9)].join('\n') + '\n');
  assert.equal(usageOf('{"type":"user"}'), null);
  const tk = createTokens({ projectsDir: dir, now: () => now });
  const s = tk.snapshot();
  const today = new Date(now).getHours() >= 6 ? 3 : null;   // 6시간 전 응답이 오늘인지는 지금 시각에 달렸다
  if (today) assert.equal(s.today.calls, 3);
  assert.equal(s.window.calls, 2);
  assert.equal(s.window.output, 14);
  assert.equal(s.window.total, 2 * 111 + 14);
  // 파일이 자라면 늘어난 만큼만 이어 읽는다
  fs.appendFileSync(path.join(proj, 'a.jsonl'), line(4, now, 'B', 1) + '\n');
  const s2 = createTokens({ projectsDir: dir, now: () => now }).snapshot();
  assert.equal(s2.window.calls, 3);
  assert.deepEqual(s2.sessions.find((x) => x.id === 'B').calls, 2);
});

test('사용량: 큰 기록은 오늘 이전 부분을 건너뛰고, 한 번에 읽는 양을 나눠 이어 읽는다', () => {
  const dir = tmp('brain-tok2-');
  const proj = path.join(dir, 'D--y');
  fs.mkdirSync(proj);
  const now = Date.now();
  const old = now - 3 * 86400_000;
  const pad = 'x'.repeat(2000);
  const line = (id, t, out) => JSON.stringify({ type: 'assistant', sessionId: 'S', requestId: `r${id}`, timestamp: new Date(t).toISOString(), message: { id: `m${id}`, model: 'm', usage: { input_tokens: 1, output_tokens: out, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }, pad });
  const rows = [];
  for (let i = 0; i < 3000; i++) rows.push(line(i, old + i, 1));            // 사흘 전 (~6MB) — 건너뛸 부분
  for (let i = 0; i < 50; i++) rows.push(line(10_000 + i, now - 1000 + i, 2)); // 방금
  const file = path.join(proj, 'big.jsonl');
  fs.writeFileSync(file, rows.join('\n') + '\n');
  const size = fs.statSync(file).size;
  assert.ok(seekStart(file, size, now - 5 * 3600_000) > size / 2);            // 앞쪽 옛 기록은 건너뛴다
  // 예산을 아주 작게: 처음엔 덜 읽었다고 알리고, 이어 부르면 끝까지 따라잡는다
  let clock = now;
  const tk = createTokens({ projectsDir: dir, now: () => clock, budget: 64 * 1024, background: false });
  let s = tk.snapshot();
  assert.equal(s.partial, true);
  for (let i = 0; i < 200 && s.partial; i++) { clock += 31_000; s = tk.snapshot(); }   // 캐시(30초)가 지나면 이어 읽는다
  assert.equal(s.partial, false);
  assert.equal(s.window.calls, 50);
  assert.equal(s.window.output, 100);
});

test('알림: 처음 목록은 조용히, 새로 생긴 것만, 꺼 둔 종류는 빼고, 많으면 하나로', async () => {
  const dir = tmp('brain-ntf-');
  const file = path.join(dir, 'notify.json');
  let list = [{ key: '결정:1', kind: '결정', title: '첫 결정' }];
  const sent = [];
  const n = createNotifier({ file, items: () => list, poll: 0, send: async (title, body) => { sent.push(title); return true; } });
  assert.deepEqual(await n.tick(), []);
  list = [...list, { key: '승인:a', kind: '승인', title: '대본' }, { key: '입력:s', kind: '입력대기', title: '세션' }];
  const b = await n.tick();
  assert.deepEqual(b.map((x) => x.key), ['승인:a']);   // 입력대기는 기본 꺼짐
  assert.deepEqual(sent, ['[승인] 대본']);
  assert.deepEqual(await n.tick(), []);                  // 같은 것은 다시 안 알린다
  list = Array.from({ length: 6 }, (_, i) => ({ key: `검수:${i}`, kind: '검수', title: `작업 ${i}` }));
  const many = await n.tick();
  assert.equal(many.length, 1);
  assert.match(sent.at(-1), /확인할 일 6개/);
  fs.writeFileSync(file, JSON.stringify({ kinds: ['결정'] }));
  list = [...list, { key: '실패:x', kind: '실패', title: 'x' }];
  assert.deepEqual(await n.tick(), []);
  assert.equal(n.status().history.length, 2);
});

test('토큰: 오늘 바뀐 세션의 서브에이전트 기록(<세션>/subagents/*.jsonl)도 센다', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-sub-'));
  const proj = path.join(dir, 'C--x'); fs.mkdirSync(path.join(proj, 'sess1', 'subagents'), { recursive: true });
  const now = Date.now();
  const L = (id, input) => JSON.stringify({ type: 'assistant', sessionId: 'sess1', timestamp: new Date(now - 60_000).toISOString(), message: { id, model: 'claude-fable-5-2', usage: { input_tokens: input, output_tokens: 0 } } });
  fs.writeFileSync(path.join(proj, 'sess1.jsonl'), `${L('main', 10)}\n`);
  fs.writeFileSync(path.join(proj, 'sess1', 'subagents', 'agent-a.jsonl'), `${L('sub', 5)}\n`);
  const s = createTokens({ projectsDir: dir, now: () => now, background: false }).snapshot();
  assert.equal(s.today.total, 15);
  assert.equal(s.today.calls, 2);
});

test('토큰: 부모 기록이 어제 멈췄어도 오늘 쓰인 서브에이전트 사용량은 센다 (코덱스 리뷰 #14)', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-sub2-'));
  const proj = path.join(dir, 'C--x'); fs.mkdirSync(path.join(proj, 'p1', 'subagents'), { recursive: true });
  const now = Date.now();
  const L = (id, input, t) => JSON.stringify({ type: 'assistant', sessionId: 'p1', timestamp: new Date(t).toISOString(), message: { id, model: 'm', usage: { input_tokens: input, output_tokens: 0 } } });
  const parent = path.join(proj, 'p1.jsonl');
  const day0 = new Date(now); day0.setHours(0, 0, 0, 0);
  fs.writeFileSync(parent, `${L('old', 100, day0.getTime() - 2 * 3600_000)}\n`);   // 어제 사용량 — 오늘에 들지 않는다
  const yesterday = new Date(day0.getTime() - 3600_000);
  fs.utimesSync(parent, yesterday, yesterday);
  fs.writeFileSync(path.join(proj, 'p1', 'subagents', 'agent-x.jsonl'), `${L('sub', 7, now - 60_000)}\n`);
  const s = createTokens({ projectsDir: dir, now: () => now, background: false }).snapshot();
  assert.equal(s.today.total, 7);
});
