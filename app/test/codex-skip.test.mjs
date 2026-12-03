// 코덱스 기록 읽기: 두뇌가 Codex 엔진으로 직접 돌린 세션·보조 호출은 따로 적지 않는다 (skip) · CODEX_HOME
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../lib/store.mjs';
import { createCodexLog, CODEX_HOME } from '../lib/codex.mjs';

function vault() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexskip-'));
  fs.mkdirSync(path.join(root, '부서', '비정규직'), { recursive: true });
  fs.writeFileSync(path.join(root, '부서', '비정규직', '규칙.md'), '---\ntype: 부서\nname: 비정규직\nworkdir: C:/Work\n---\n# 비정규직\n');
  fs.mkdirSync(path.join(root, '작업'));
  return root;
}
const line = (o) => JSON.stringify(o);
const meta = (id, originator) => line({ timestamp: '2026-11-19T00:52:16.000Z', type: 'session_meta', payload: { id, cwd: 'C:\\Work', originator } });
const user = (text) => line({ timestamp: '2026-11-19T00:52:20Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
const done = (msg) => line({ timestamp: '2026-11-19T00:53:00Z', type: 'event_msg', payload: { type: 'task_complete', last_agent_message: msg } });

test('skip에 걸린 세션(두뇌가 연 Codex 작업·보조 호출)은 작업도 묶음 기록도 만들지 않는다', async () => {
  const root = vault();
  const store = createStore(root);
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'codexhome-'));
  const dir = path.join(h, 'sessions', '2026', '11', '19');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rollout-mine.jsonl'), `${[meta('mine', 'codex_exec'), user('두뇌 작업 지시'), done('끝')].join('\n')}\n`);
  fs.writeFileSync(path.join(dir, 'rollout-once.jsonl'), `${[meta('once-1', 'codex_exec'), user('한 문장 인사'), done('안녕')].join('\n')}\n`);
  fs.writeFileSync(path.join(dir, 'rollout-human.jsonl'), `${[meta('human', 'codex_work_desktop'), user('사람이 연 세션'), done('네')].join('\n')}\n`);
  const own = new Set(['mine', 'once-1']);
  const log = createCodexLog({ store, home: h, stateFile: path.join(root, 'state.json'), now: () => Date.parse('2026-11-19T01:00:00Z'), skip: (sid) => own.has(sid) });
  const r = await log.tick();
  assert.equal(r.calls, 0, '두뇌가 부른 exec는 묶음 기록에 쌓지 않는다');
  const tasks = store.listTasks();
  assert.equal(tasks.length, 1);
  assert.match(store.readTask(tasks[0].id).body, /네/);
});

test('CODEX_HOME: 환경변수가 있으면 그 폴더', () => {
  if (process.env.CODEX_HOME) assert.equal(CODEX_HOME, process.env.CODEX_HOME);
  else assert.equal(CODEX_HOME, path.join(os.homedir(), '.codex'));
});
