// 보조 기능(기억 묻기·카드 후보·배움 뽑기)을 기본 엔진으로 — 가짜 엔진 (실제 AI 호출 없음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAsk } from '../lib/ask.mjs';
import { createDistill } from '../lib/distill.mjs';
import { createLearn } from '../lib/learn.mjs';
import { createEngines } from '../lib/engines/index.mjs';
import { auxEngine } from '../lib/engines/auxcall.mjs';
import { fakeEngine } from './fixtures/engines/fake.mjs';

const noSdk = () => { throw new Error('Claude SDK를 부르면 안 됨'); };
const sdkSays = (text) => {
  const calls = [];
  const fn = (args) => { calls.push(args); return (async function* () { yield { type: 'result', subtype: 'success', result: text, num_turns: 2, total_cost_usd: 0.01 }; })(); };
  fn.calls = calls;
  return fn;
};
function enginesWith(reply, { error = null } = {}) {
  const cx = fakeEngine({ id: 'codex' });
  const seen = [];
  cx.once = async (o) => { seen.push(o); return { text: error ? '' : reply, error, ms: 5, cost: null, tokens: 9 }; };
  return { engines: createEngines({ builtins: false, extra: [fakeEngine({ id: 'claude' }), cx] }), seen };
}

test('auxEngine: engines 없음·Claude·모르는 엔진이면 null (SDK 그대로), CLI면 그 엔진', () => {
  const { engines } = enginesWith('x');
  assert.equal(auxEngine(null, () => 'codex'), null);
  assert.equal(auxEngine(engines, () => 'claude'), null);
  assert.equal(auxEngine(engines, () => 'agy'), null);
  assert.equal(auxEngine(engines, () => 'codex').id, 'codex');
});

test('기억 묻기: 기본 엔진이 Codex면 once(읽기만, 3분)로 답하고, Claude면 SDK 그대로', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-aux-'));
  const { engines, seen } = enginesWith('답입니다 [[비서실장]]\n근거: [[비서실장]]');
  const ask = createAsk({ root, roots: () => ['D:\\ref'], find: (n) => (n === '비서실장' ? n : null), queryFn: noSdk, engines, engineOf: () => 'codex' });
  const r = await ask('무엇?');
  assert.match(r.answer, /답입니다/);
  assert.deepEqual(r.sources, ['비서실장']);
  assert.equal(r.engine, 'codex');
  assert.equal(r.cost, null);
  assert.equal(seen[0].ms, 180_000);
  assert.deepEqual(seen[0].addDirs, [root, 'D:\\ref']);
  assert.match(seen[0].system, /읽기만 한다/);
  const sdk = sdkSays('클로드 답');
  const ask2 = createAsk({ root, queryFn: sdk, engines, engineOf: () => 'claude' });
  assert.equal((await ask2('무엇?')).answer, '클로드 답');
  assert.equal(sdk.calls.length, 1);
  // 엔진이 실패하면 한국어 한 줄로 502
  const bad = enginesWith('', { error: 'Not logged in' });
  const ask3 = createAsk({ root, queryFn: noSdk, engines: bad.engines, engineOf: () => 'codex' });
  await assert.rejects(ask3('무엇?'), (e) => e.status === 502 && /^Codex: Not logged in/.test(e.message));
});

test('카드 후보·배움 뽑기: 기본 엔진으로 (4분) · 스킬 묶기는 늘 Claude', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-aux-'));
  fs.mkdirSync(path.join(root, '기억'), { recursive: true });
  fs.writeFileSync(path.join(root, '기억', '주인말-2026-12-03.md'), '---\ntype: 주인말\ndate: 2026-12-03\n---\n- 표는 880px\n');
  const { engines, seen } = enginesWith('```json\n[{"rule":"표 너비는 880px","dept":null,"sources":[],"why":"주인 말"}]\n```');
  const distill = createDistill({ root, queryFn: noSdk, engines, engineOf: () => 'codex' });
  const c = await distill({ date: '2026-12-03', files: ['기억/주인말-2026-12-03.md'], cards: [], scopes: ['비서실'] });
  assert.equal(c[0].rule, '표 너비는 880px');
  assert.equal(seen[0].ms, 240_000);

  const lessons = enginesWith('```json\n[{"kind":"방법","text":"표는 880px로 맞춘다"}]\n```');
  const sdk = sdkSays('```json\n[]\n```');
  const learn = createLearn({ root, queryFn: sdk, skillsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'brain-skills-')), now: () => new Date('2026-12-03T19:00:00'), engines: lessons.engines, engineOf: () => 'codex' });
  const x = await learn.extract({ date: '2026-12-03', scopes: ['비서실'] });
  assert.equal(x.added.length, 1);
  assert.equal(sdk.calls.length, 0, '배움 뽑기는 Codex');
  await learn.propose();
  assert.equal(sdk.calls.length, 1, '스킬 묶기는 Claude');
});
