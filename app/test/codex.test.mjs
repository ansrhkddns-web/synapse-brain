import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../lib/store.mjs';
import { createCodexLog, parseRollout, isExecCall } from '../lib/codex.mjs';
import { isTracked, sessionOf } from '../lib/worklog.mjs';

function vault() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-'));
  const dept = (name, workdir) => {
    fs.mkdirSync(path.join(root, '부서', name, '하위'), { recursive: true });
    fs.writeFileSync(path.join(root, '부서', name, '규칙.md'), `---\ntype: 부서\nname: ${name}\nworkdir: ${workdir}\n---\n# ${name}\n`);
  };
  dept('비정규직', 'C:/Work');
  dept('기획실', 'C:/Work/SYNAPSE BRAIN/부서작업/기획실');
  fs.writeFileSync(path.join(root, '부서', '기획실', '하위', '신작게임.md'),
    "---\ntype: 하위\nname: 신작게임\ndept: 기획실\nworkdir: C:/Work/게임A\nmatch:\n  - 'C:/Work/게임A'\n  - 신작게임\n---\n# 신작게임\n");
  fs.mkdirSync(path.join(root, '작업'));
  return root;
}

const line = (o) => JSON.stringify(o);
const meta = (id, cwd, originator) => line({ timestamp: '2026-11-19T00:52:16.000Z', type: 'session_meta', payload: { id, cwd, originator } });
const user = (at, text) => line({ timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
const started = (at) => line({ timestamp: at, type: 'event_msg', payload: { type: 'task_started' } });
const done = (at, msg) => line({ timestamp: at, type: 'event_msg', payload: { type: 'task_complete', last_agent_message: msg } });
const call = (at, input) => line({ timestamp: at, type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input } });

function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'codexhome-'));
  fs.mkdirSync(path.join(h, 'sessions', '2026', '11', '19'), { recursive: true });
  return h;
}
const write = (h, name, lines) => fs.writeFileSync(path.join(h, 'sessions', '2026', '11', '19', `rollout-${name}.jsonl`), `${lines.join('\n')}\n`);

test('parseRollout: 지침·환경 덩어리는 사람 말이 아니고, 턴 끝과 경로를 읽는다', () => {
  const s = parseRollout([
    meta('s1', 'C:\\Users\\user\\Documents\\Codex\\x', 'codex_work_desktop'),
    user('2026-11-19T00:52:19Z', '# AGENTS.md instructions\n\n<INSTRUCTIONS>…</INSTRUCTIONS>'),
    user('2026-11-19T00:52:19Z', '<environment_context>cwd</environment_context>'),
    started('2026-11-19T00:52:20Z'),
    user('2026-11-19T00:52:20Z', '신작게임 위키 정리해줘'),
    call('2026-11-19T00:52:21Z', "tools.exec_command({cmd:\"dir 'C:\\\\Work\\\\게임A\\\\위키'\"})"),
    done('2026-11-19T00:53:00Z', '정리했습니다'),
  ].join('\n'));
  assert.equal(s.id, 's1');
  assert.deepEqual(s.prompts.map((p) => p.text), ['신작게임 위키 정리해줘']);
  assert.equal(s.ended, true);
  assert.equal(s.last, '정리했습니다');
  assert.equal(s.calls, 1);
  assert.ok(s.paths.some((p) => p.includes('게임A')));
  assert.equal(isExecCall(s), false);
  assert.equal(isExecCall({ originator: 'codex_exec' }), true);
});

test('사람이 연 코덱스 세션 = 작업 하나: 낱말로 배정, 턴 끝은 자동 완료, 새 말은 실행중으로', async () => {
  const root = vault();
  const store = createStore(root);
  const h = home();
  fs.writeFileSync(path.join(h, 'session_index.jsonl'), `${line({ id: 's1', thread_name: '위키 정리' })}\n`);
  const now = () => Date.parse('2026-11-19T01:00:00Z');
  const log = createCodexLog({ store, home: h, stateFile: path.join(root, 'state.json'), now });
  const base = [meta('s1', 'C:\\Users\\user\\Documents\\Codex\\x', 'codex_work_desktop'), started('2026-11-19T00:52:20Z'), user('2026-11-19T00:52:20Z', '신작게임 위키 정리해줘'), done('2026-11-19T00:53:00Z', '정리했습니다')];
  write(h, 's1', base);
  assert.deepEqual(await log.tick(), { sessions: 1, calls: 0, more: false });
  let [t] = store.listTasks();
  assert.equal(t.dept, '기획실');
  assert.equal(t.unit, '신작게임');
  assert.equal(t.title, '위키 정리');
  assert.equal(t.status, '완료');
  assert.ok(isTracked(t));
  assert.equal(sessionOf(t), 's1');
  assert.match(store.readTask(t.id).body, /정리했습니다/);

  // 바뀐 게 없으면 아무것도 안 한다
  assert.deepEqual(await log.tick(), { sessions: 0, calls: 0, more: false });

  // 이어서 말함 (아직 턴 중)
  write(h, 's1', [...base, started('2026-11-19T00:55:00Z'), user('2026-11-19T00:55:00Z', '표도 하나 더')]);
  await log.tick();
  t = store.readTask(t.id);
  assert.equal(t.data.status, '실행중');
  assert.match(t.body, /사람: 표도 하나 더/);
  assert.doesNotMatch(t.body, /완료에서 다시 엶/);
  assert.equal(store.listTasks().length, 1);
});

test('일회성 호출(codex exec)은 부른 세션을 못 찾으면 그날의 완료 기록 하나에 쌓는다', async () => {
  const root = vault();
  const store = createStore(root);
  const h = home();
  const log = createCodexLog({ store, home: h, stateFile: path.join(root, 'state.json'), now: () => Date.parse('2026-11-19T01:00:00Z') });
  for (const n of [1, 2, 3]) {
    write(h, `e${n}`, [meta(`e${n}`, 'C:\\Work\\게임A\\ui', 'codex_exec'), user(`2026-11-19T00:5${n}:00Z`, `<image name=[Image #1] path="x.png">\n아이콘 ${n} 그려줘`), done(`2026-11-19T00:5${n}:30Z`, 'C:\\out.png')]);
  }
  write(h, 'e9', [meta('e9', 'C:\\Temp\\other', 'codex_exec'), user('2026-11-19T00:59:00Z', '코드 리뷰'), done('2026-11-19T00:59:30Z', '좋음')]);
  assert.deepEqual(await log.tick(), { sessions: 0, calls: 4, more: false });
  const tasks = store.listTasks();
  assert.equal(tasks.length, 1);
  const [day] = tasks;
  assert.equal(day.title, '코덱스 호출 · 11-19');
  assert.equal(day.status, '완료');
  assert.ok(!isTracked(day));
  const body = store.readTask(day.id).body;
  assert.equal((body.match(/호출 \d\d:\d\d/g) ?? []).length, 4);
  assert.match(body, /ui · 아이콘 1 그려줘/);
  assert.match(body, /other · 코드 리뷰/);
  assert.doesNotMatch(body, /image name/);
});

test('상태 파일이 있으면 다시 켜도 같은 기록을 두 번 쓰지 않는다', async () => {
  const root = vault();
  const store = createStore(root);
  const h = home();
  const stateFile = path.join(root, 'state.json');
  write(h, 'e1', [meta('e1', 'C:\\Work\\게임A', 'codex_exec'), user('2026-11-19T00:51:00Z', '그려줘'), done('2026-11-19T00:51:30Z', 'ok')]);
  await createCodexLog({ store, home: h, stateFile }).tick();
  assert.deepEqual(await createCodexLog({ store, home: h, stateFile }).tick(), { sessions: 0, calls: 0, more: false });
  assert.equal(store.listTasks().length, 1);
});

test('한 번에 perTick개까지만 읽고, 상태를 잃어도 같은 호출·말을 두 번 쓰지 않는다', async () => {
  const root = vault();
  const store = createStore(root);
  const h = home();
  for (const n of [1, 2, 3, 4, 5]) write(h, `e${n}`, [meta(`e${n}`, 'C:\Work\게임A', 'codex_exec'), user(`2026-11-19T00:5${n}:00Z`, `그려줘 ${n}`), done(`2026-11-19T00:5${n}:30Z`, 'ok')]);
  write(h, 's1', [meta('s1', 'C:\Work\게임A', 'codex_work_desktop'), user('2026-11-19T00:50:00Z', '첫 말'), user('2026-11-19T00:50:10Z', '둘째 말'), done('2026-11-19T00:50:30Z', '답')]);
  const log = createCodexLog({ store, home: h, stateFile: path.join(root, 'state.json'), perTick: 2 });
  const r1 = await log.tick();
  assert.equal(r1.more, true);
  let r; do { r = await log.tick(); } while (r.more);
  // 상태 파일을 잃은 새 수집기
  fs.rmSync(path.join(root, 'state.json'));
  do { r = await createCodexLog({ store, home: h, stateFile: path.join(root, 'state.json'), perTick: 100 }).tick(); } while (r.more);
  const tasks = store.listTasks();
  assert.equal(tasks.length, 2);
  const group = store.readTask(tasks.find((t) => t.tags.includes('코덱스호출')).id).body;
  assert.equal((group.match(/호출 \d\d:\d\d/g) ?? []).length, 5);
  const sess = store.readTask(tasks.find((t) => t.tags.includes('cx-s1')).id).body;
  assert.equal((sess.match(/사람: 둘째 말/g) ?? []).length, 1);
});

test('live: 파일 수정 시각이 옛날이어도 기록 안의 마지막 시각이 최근이면 지금 도는 세션', async () => {
  const root = vault();
  const h = home();
  write(h, 's1', [meta('s1', 'C:\Work\게임A', 'codex_work_desktop'), started('2026-11-19T01:20:00Z'), user('2026-11-19T01:20:00Z', '터미널은 어떻게 열어?')]);
  write(h, 'e1', [meta('e1', 'C:\Work\게임A', 'codex_exec'), user('2026-11-19T01:20:00Z', '그려줘')]);
  const old = new Date('2026-11-19T00:00:00Z');
  for (const n of fs.readdirSync(path.join(h, 'sessions', '2026', '11', '19'))) fs.utimesSync(path.join(h, 'sessions', '2026', '11', '19', n), old, old);
  const log = createCodexLog({ store: createStore(root), home: h, now: () => Date.parse('2026-11-19T01:25:00Z') });
  const live = log.live();
  assert.deepEqual(live.map((s) => s.id), ['s1']);
  assert.equal(live[0].ended, false);
});

test('코덱스 기록: 나눠 덧붙여도 live()는 통째로 읽은 것과 같고, 한글이 조각 경계에 걸려도 같다 · 파일 읽기도 같다', async () => {
  const { foldRollout, newRollout, parseRolloutFile } = await import('../lib/codex.mjs');
  const root = vault();
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
  const day = path.join(h, 'sessions', '2026', '11', '19');
  fs.mkdirSync(day, { recursive: true });
  const file = path.join(day, 'rollout-2026-11-19T00-00-00-abc.jsonl');
  const at = new Date().toISOString();
  const rows = [meta('abc', 'C:/Work/Merge2', 'codex_desktop'), started(at), user(at, '첫 말 한글 '.repeat(50)), call(at, 'type C:\\Work\\x\\a.md'), done(at, '끝난 답 한글'), user(at, '두 번째 말')];
  const text = rows.join('\n') + '\n';
  const bytes = Buffer.from(text, 'utf8');
  const log = createCodexLog({ store: createStore(root), home: h, stateFile: null });
  const third = Math.floor(bytes.length / 3) + 1;   // 한글 중간에서 자른다
  fs.writeFileSync(file, bytes.subarray(0, third));
  log.live(30 * 60_000, 1e12);
  fs.appendFileSync(file, bytes.subarray(third, third * 2));
  log.live(30 * 60_000, 1e12);
  fs.appendFileSync(file, bytes.subarray(third * 2));
  const got = log.live(30 * 60_000, 1e12).find((s) => s.id === 'abc');
  const want = parseRollout(text);
  for (const k of ['id', 'cwd', 'prompts', 'last', 'ended', 'paths', 'calls']) assert.deepEqual(got[k], want[k], k);
  assert.deepEqual(await parseRolloutFile(file), want);
});

test('코덱스 기록: 줄어든 파일은 처음부터 · 64MB 아래 긴 한 줄도 살린다 · 마지막 줄바꿈이 없어도 답에 넣는다 · 덜 읽은 큰 파일을 지우지 않는다', async () => {
  const { parseRolloutFile } = await import('../lib/codex.mjs');
  const root = vault();
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home2-'));
  const day = path.join(h, 'sessions', '2026', '11', '19');
  fs.mkdirSync(day, { recursive: true });
  const at = new Date().toISOString();
  const log = createCodexLog({ store: createStore(root), home: h, stateFile: null });
  const get = (id) => log.live(30 * 60_000, 1e12).find((s) => s.id === id);
  // 1) 마지막 줄바꿈 없음 → 답이 보이고, 뒤에 이어 붙어도 두 번 쌓이지 않는다
  const f1 = path.join(day, 'rollout-a.jsonl');
  fs.writeFileSync(f1, [meta('A', 'D:/x', 'codex_desktop'), user(at, '하나'), done(at, 'FINAL')].join('\n'));
  assert.equal(get('A').last, 'FINAL');
  fs.appendFileSync(f1, `\n${user(at, '둘')}\n`);
  assert.deepEqual(get('A').prompts.map((p) => p.text), ['하나', '둘']);
  // 2) 줄어든 파일 (다른 내용으로 교체) → 새 내용
  fs.writeFileSync(f1, `${meta('B', 'D:/x', 'codex_desktop')}\n${user(at, '셋')}\n`);
  assert.equal(get('B').prompts[0].text, '셋');
  // 3) 13MB 한 줄
  const f2 = path.join(day, 'rollout-c.jsonl');
  const big = 'x'.repeat(13 * 1024 * 1024);
  fs.writeFileSync(f2, `${meta('C', 'D:/x', 'codex_desktop')}\n${user(at, big)}\n`);
  assert.equal((await parseRolloutFile(f2)).prompts.length, 1);
  let c = get('C');
  for (let i = 0; i < 5 && !c?.prompts.length; i++) c = get('C');
  assert.equal(c.prompts.length, 1);
  // 4) 앞부분은 나흘 전, 뒤는 지금인 큰 파일 — 한 번에 다 못 읽어도 지우지 않고 끝까지 따라간다
  const f3 = path.join(day, 'rollout-d.jsonl');
  const old = new Date(Date.now() - 4 * 86400_000).toISOString();
  const pad = 'y'.repeat(4000);
  const rows = [meta('D', 'D:/x', 'codex_desktop')];
  for (let i = 0; i < 5000; i++) rows.push(user(old, `${i}${pad}`));
  rows.push(user(at, '최신 말'));
  fs.writeFileSync(f3, rows.join('\n') + '\n');
  let d = null;
  for (let i = 0; i < 10; i++) { d = get('D'); if (d?.prompts.at(-1)?.text === '최신 말') break; }
  assert.equal(d.prompts.at(-1).text, '최신 말');
  log.stop();
});

test('코덱스 기록(2차): 같은 offset까지 줄어든 교체를 알아채고, 마지막 줄만 최신인 큰 파일을 지우지 않는다 · stop 뒤에는 이어 읽지 않는다', async () => {
  const root = vault();
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home3-'));
  const day = path.join(h, 'sessions', '2026', '11', '19');
  fs.mkdirSync(day, { recursive: true });
  const at = new Date().toISOString();
  const old = new Date(Date.now() - 4 * 86400_000).toISOString();
  const keep = 3 * 86400_000;
  const log = createCodexLog({ store: createStore(root), home: h, stateFile: null });
  const get = (id) => log.live(1e12, keep).find((s) => s.id === id);
  // N1: 20MB 파일을 16MB까지 읽은 뒤 정확히 그 크기의 새 파일로 바꿔도 새 내용
  const f = path.join(day, 'rollout-n1.jsonl');
  const pad = 'p'.repeat(4000);
  const rows = [meta('OLD', 'D:/x', 'codex_desktop')];
  for (let i = 0; i < 5000; i++) rows.push(user(old, `${i}${pad}`));
  fs.writeFileSync(f, rows.join('\n') + '\n');
  get('OLD');
  const head = `${meta('NEW', 'D:/x', 'codex_desktop')}\n`;
  const fill = 16 * 1024 * 1024 - Buffer.byteLength(head);
  fs.writeFileSync(f, head + user(at, 'q'.repeat(fill - Buffer.byteLength(user(at, '')) - 1)) + '\n');
  assert.equal(fs.statSync(f).size, 16 * 1024 * 1024);
  let s = null;
  for (let i = 0; i < 5 && s?.id !== 'NEW'; i++) s = log.live(1e12, keep).find((x) => x.id === 'NEW');
  assert.equal(s?.id, 'NEW');
  // N2: 앞은 나흘 전, 줄바꿈 없는 마지막 답만 지금 — 한 번 다 읽은 뒤에도 답이 남는다
  const g = path.join(day, 'rollout-n2.jsonl');
  const r2 = [meta('N2', 'D:/x', 'codex_desktop')];
  for (let i = 0; i < 5000; i++) r2.push(user(old, `${i}${pad}`));
  fs.writeFileSync(g, r2.join('\n') + '\n' + done(at, 'FINAL'));
  let d = null;
  for (let i = 0; i < 5 && d?.last !== 'FINAL'; i++) d = get('N2');
  assert.equal(d.last, 'FINAL');
  assert.equal(get('N2').last, 'FINAL');   // 다음 조회에서도 처음부터 다시 읽지 않는다
  log.stop();
});

test('일회성 호출: 부른 Claude 세션을 찾으면 그 작업의 진행 로그에 한 줄로 붙고, 새 기록을 만들지 않는다', async () => {
  const root = vault();
  const store = createStore(root);
  const h = home();
  const mine = await store.createTask({ dept: '기획실', title: '와이어프레임 그리기', instruction: 'x', tags: ['바깥세션', 'cc-zz'] });
  const owner = (s) => (s.cwd.includes('게임A') ? mine : null);
  const log = createCodexLog({ store, home: h, stateFile: path.join(root, 'state.json'), owner, now: () => Date.parse('2026-11-19T01:00:00Z') });
  write(h, 'a1', [meta('a1', 'C:\\Work\\게임A\\ui\\sheets', 'codex_exec'), user('2026-11-19T00:51:00Z', '시트 그려줘'), done('2026-11-19T00:51:30Z', 'ok')]);
  write(h, 'a2', [meta('a2', 'C:\\Work\\게임A\\ui\\sheets_v2', 'codex_exec'), user('2026-11-19T00:52:00Z', '시트 다시'), done('2026-11-19T00:52:30Z', 'ok')]);
  write(h, 'b1', [meta('b1', 'C:\\Temp\\x1', 'codex_exec'), user('2026-11-19T00:53:00Z', '리뷰'), done('2026-11-19T00:53:30Z', 'ok')]);
  await log.tick();
  const body = store.readTask(mine).body;
  assert.match(body, /코덱스 호출 \d\d:\d\d · sheets · 시트 그려줘/);
  assert.match(body, /sheets_v2 · 시트 다시/);
  // 주인을 못 찾은 것만 날짜 기록으로
  const rest = store.listTasks().filter((t) => t.id !== mine);
  assert.equal(rest.length, 1);
  assert.match(store.readTask(rest[0].id).body, /x1 · 리뷰/);
  assert.doesNotMatch(store.readTask(rest[0].id).body, /시트/);
  // 상태 파일을 잃고 다시 읽어도 두 번 붙이지 않는다
  await createCodexLog({ store, home: h, stateFile: path.join(root, 'state-2.json'), owner }).tick();
  assert.equal((store.readTask(mine).body.match(/시트 그려줘/g) ?? []).length, 1);
});
