// 두뇌 도구 9개를 lib/braintools.mjs로 옮긴 뒤에도 이름·설명·모양이 같은지, run()이 보관함을 바꾸는지
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { BRAIN_TOOLS, brainToolSpecs, brainTools, checkArgs } from '../lib/braintools.mjs';
import { createStore } from '../lib/store.mjs';

const REAL_VAULT = path.join(import.meta.dirname, '..', '..', 'vault');

function tempVault() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-bt-'));
  for (const rel of ['CLAUDE.md', '부서/리서치부/규칙.md', '부서/비서실/규칙.md', '템플릿/작업.md', '템플릿/결정.md']) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.copyFileSync(path.join(REAL_VAULT, rel), path.join(root, rel));
  }
  for (const d of ['리서치부', '비서실']) {
    const f = path.join(root, '부서', d, '규칙.md');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^workdir: .*$/m, `workdir: ${root.replace(/\\/g, '/')}`));
  }
  return root;
}

test('도구 9개의 이름·설명·모양이 옮기기 전(runner.mjs)과 같다', () => {
  const snap = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'braintools-snapshot.json'), 'utf8'));
  const now = brainToolSpecs().map((t) => ({ name: t.name, description: t.description, schema: z.toJSONSchema(z.object(t.shape)) }));
  assert.deepEqual(now, snap);
  assert.deepEqual([...BRAIN_TOOLS].sort(), now.map((t) => t.name).sort());
});

test('run()이 보관함을 바꾸고, 다른 부서의 save_unit은 거절한다', async () => {
  const root = tempVault();
  const store = createStore(root);
  const events = [];
  const started = [];
  const tools = Object.fromEntries(brainTools({ store, emit: (e, d) => events.push([e, d]), start: (id) => started.push(id) }).map((t) => [t.name, t]));
  const id = await store.createTask({ dept: '리서치부', title: '시험', instruction: '해 보기' });
  assert.equal(await tools.log_progress.run(id, { text: '첫 단계' }), '기록함');
  assert.match(store.readTask(id).body, /첫 단계/);
  const dec = await tools.request_decision.run(id, { title: '고르기', options: ['가', '나'], background: '까닭' });
  assert.match(dec, /^결정 D-\d{6}-\d{3}를 올렸다/);
  const sub = await tools.create_task.run(id, { dept: '비서실', title: '하위', instruction: '하위 일' });
  assert.match(sub, /^W-\d{6}-\d{3}를 비서실에 맡겼다\.$/);
  assert.equal(started.length, 1);
  assert.equal(await tools.submit_result.run(id, { summary: '끝' }), '검수로 넘겼다.');
  assert.equal(store.readTask(id).data.status, '검수');
  const no = await tools.save_unit.run(id, { dept: '비서실', name: '남의것' });
  assert.match(no, /자기 부서 하위 항목만/);
  assert.ok(events.some(([e]) => e === 'decision'));
});

test('checkArgs: 모르는 도구·모양 틀림은 고칠 수 있는 글로', () => {
  assert.equal(checkArgs('log_progress', { text: '한 줄' }).ok, true);
  const bad = checkArgs('request_decision', { title: 'x', options: ['하나'], background: '' });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /options/);
  assert.match(checkArgs('rm_rf', {}).error, /모르는 도구/);
});
