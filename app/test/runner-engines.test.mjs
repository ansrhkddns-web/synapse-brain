// Codex·agy(CLI 엔진) 실행 흐름 — 가짜 엔진으로 서버 전체를 시험한다 (실제 AI 호출 없음)
//   엔진 고르기 · 세션 접두사 · 도구 창구(토큰·Origin·검사) · 대화 기록 · 이어 하기 · 오류 문구 · 보관함 보호 2선
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { createEngines } from '../lib/engines/index.mjs';
import { fakeEngine } from './fixtures/engines/fake.mjs';

const REAL_VAULT = path.join(import.meta.dirname, '..', '..', 'vault');
const BAD_PORTS = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

// 작업 폴더는 보관함 밖 (보관함을 품으면 경고가 붙는다 — 따로 시험)
function tempVault({ workInside = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-eng-'));
  const work = workInside ? root : fs.mkdtempSync(path.join(os.tmpdir(), 'brain-engwork-'));
  for (const rel of ['CLAUDE.md', '지표/KPI.md', '부서/리서치부/규칙.md', '부서/비서실/규칙.md', '템플릿/작업.md', '템플릿/결정.md']) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.copyFileSync(path.join(REAL_VAULT, rel), path.join(root, rel));
  }
  for (const d of ['리서치부', '비서실']) {
    const f = path.join(root, '부서', d, '규칙.md');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^workdir: .*$/m, `workdir: ${work.replace(/\\/g, '/')}`).replace(/^model: .*\n/m, ''));
  }
  return { root, work };
}

// 가짜 엔진이 도구 창구를 진짜 HTTP로 부른다 (brain-mcp가 하는 일)
const tool = (name, args, { token = null, origin = null } = {}) => ({
  call: async (opts) => {
    const r = await fetch(`${opts.mcp.env.BRAIN_URL}/api/engine/tool`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-brain-run': token ?? opts.mcp.env.BRAIN_TOKEN, ...(origin ? { origin } : {}) },
      body: JSON.stringify({ task: opts.mcp.env.BRAIN_TASK, tool: name, args }),
    });
    (opts.replies ??= []).push({ status: r.status, json: await r.json() });
  },
});
const ok = (extra = {}) => ({ type: 'result', ok: true, subtype: 'success', ms: 1200, turns: 1, cost: null, tokens: 321, ...extra });

async function boot(script, { engineId = 'codex', workInside = false, runner = {} } = {}) {
  const { root, work } = tempVault({ workInside });
  const eng = fakeEngine({ id: engineId, script });
  eng.label = engineId === 'codex' ? 'Codex' : 'Antigravity';
  const engines = createEngines({ builtins: false, extra: [eng] });
  let srv, port;
  for (let i = 0; i < 5; i++) {
    srv = createServer({ root, port: 0, runner: { queryFn: () => { throw new Error('Claude를 부르면 안 됨'); }, engineOf: () => engineId, ...runner }, engines, externalDir: path.join(root, '.external') });
    port = await srv.listen();
    if (!BAD_PORTS.has(port)) break;
    srv.close();
  }
  const api = async (method, url, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json() };
  };
  const settle = async () => { for (let i = 0; i < 300 && !srv.runner.idle(); i++) await new Promise((r) => setTimeout(r, 10)); };
  return { root, work, srv, api, settle, eng, port };
}

const newTask = (api, instruction = '자료를 정리해 줘') => api('POST', '/api/tasks', { dept: '리서치부', title: '엔진 시험', instruction });

test('Codex 작업: 세션 접두사 · 도구 창구로 진행 기록·결과 · 대화 기록 · runtime.engine · 끝난 토큰은 401', async () => {
  let saved = null;
  const { srv, api, settle, eng, root } = await boot(async (opts, n) => {
    if (n === 0) {
      saved = opts;
      return [{ type: 'session', id: 'th-1' }, { type: 'text', text: '시작합니다' },
        { type: 'tool', name: 'mcp__brain__log_progress', input: { text: '자료 찾는 중' } }, tool('log_progress', { text: '자료 찾는 중' }),
        { type: 'tool', name: 'mcp__brain__submit_result', input: { summary: '정리 끝' } }, tool('submit_result', { summary: '정리 끝' }),
        { type: 'text', text: '끝났습니다' }, ok()];
    }
    return [ok()];
  });
  try {
    const { json: t } = await newTask(api);
    await settle();
    const task = srv.store.readTask(t.id);
    assert.equal(task.data.session, 'codex:th-1');
    assert.equal(task.data.status, '검수');
    assert.match(task.body, /자료 찾는 중/);
    assert.match(task.body, /정리 끝/);
    assert.deepEqual(saved.replies.map((r) => r.status), [200, 200]);
    // 실행에 넘긴 것: 작업 폴더 · 실행 폴더 · 규칙 글(작업 파일 경로 없음, brain 서버 도구) · MCP 환경
    const o = eng.runs[0];
    assert.equal(o.resume, null);
    assert.match(o.system, /brain 서버의 도구로만 바꾼다/);
    assert.ok(!o.system.includes(path.join(root, '작업')), '작업 파일 자리를 알려 주지 않는다');
    assert.equal(o.mcp.env.BRAIN_TASK, t.id);
    assert.match(o.mcp.env.BRAIN_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(o.mcp.env.BRAIN_TOKEN.length, 48);
    // 화면 칸
    const view = (await api('GET', '/api/state')).json.tasks.find((x) => x.id === t.id);
    assert.equal(view.runtime.engine, 'codex');
    assert.equal(view.runtime.lastRun.engine, 'codex');
    assert.equal(view.runtime.lastRun.tokens, 321);
    // 대화 보기·증거는 서버가 적은 기록 (토큰은 어디에도 없다)
    const msgs = (await api('GET', `/api/tasks/${t.id}/messages`)).json;
    assert.equal(msgs[0].role, 'user');
    assert.ok(msgs.some((m) => m.text === '끝났습니다'));
    assert.ok(msgs.some((m) => m.tools.includes('mcp__brain__log_progress')));
    const ev = (await api('GET', `/api/tasks/${t.id}/evidence`)).json;
    assert.equal(ev.found, true);
    assert.equal(ev.lastText, '끝났습니다');
    const raw = fs.readFileSync(path.join(root, '.data', 'runs', t.id, 'events.jsonl'), 'utf8');
    assert.ok(!raw.includes(o.mcp.env.BRAIN_TOKEN));
    assert.match(fs.readFileSync(path.join(root, '.data', 'engine-usage.jsonl'), 'utf8'), /"engine":"codex"/);
    // 실행이 끝난 토큰은 받지 않는다
    const late = await api('POST', '/api/engine/tool', { tool: 'log_progress', args: { text: 'x' } }, { 'x-brain-run': o.mcp.env.BRAIN_TOKEN });
    assert.equal(late.status, 401);
    assert.equal(srv.runner.ownsSession('codex', 'th-1'), true);
    assert.equal(srv.runner.ownsSession('codex', 'other'), false);
  } finally { srv.close(); }
});

test('도구 창구 응답 코드 (가짜 엔진이 받은 답)', async () => {
  let opts0 = null;
  const { srv, api, settle } = await boot(async (opts) => {
    opts0 = opts;
    return [
      { type: 'session', id: 'th-3' },
      tool('log_progress', { text: 'x' }, { origin: 'http://evil.example' }),
      tool('rm_rf', {}),
      tool('log_progress', { text: 42 }),
      { call: async (o) => {
        const r = await fetch(`${o.mcp.env.BRAIN_URL}/api/engine/tool`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-brain-run': o.mcp.env.BRAIN_TOKEN }, body: JSON.stringify({ task: 'W-000000-999', tool: 'log_progress', args: { text: 'x' } }) });
        (o.replies ??= []).push({ status: r.status });
      } },
      ok(),
    ];
  });
  try {
    assert.equal((await api('POST', '/api/engine/tool', { tool: 'log_progress', args: { text: 'x' } })).status, 401, '토큰 없음');
    const { json: t } = await newTask(api);
    await settle();
    assert.deepEqual(opts0.replies.map((r) => r.status), [403, 400, 400, 403]);
    // 도구를 한 번도 못 불렀으면 진행 로그에 경고, 보고가 없으니 검수
    const task = srv.store.readTask(t.id);
    assert.match(task.body, /두뇌 도구가 연결되지 않았음/);
    assert.equal(task.data.status, '검수');
  } finally { srv.close(); }
});

test('이어 하기: 메시지는 같은 세션(resume)으로, 규칙 글은 다시 주지 않는다 · 부서 모델이 Claude면 기본 모델로 안내', async () => {
  const { srv, api, settle, eng, root } = await boot(async (opts, n) => [{ type: 'session', id: 'th-9' }, { type: 'text', text: `답 ${n}` }, ok()]);
  try {
    const f = path.join(root, '부서', '리서치부', '규칙.md');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^workdir: /m, 'model: claude-opus-5-5\nworkdir: '));
    srv.store.refresh?.();
    await new Promise((r) => setTimeout(r, 50));
    const { json: t } = await newTask(api);
    await settle();
    await api('POST', `/api/tasks/${t.id}/messages`, { text: '조금 더' });
    await settle();
    assert.equal(eng.runs.length, 2);
    assert.equal(eng.runs[1].resume, 'th-9');
    assert.equal(eng.runs[1].system, null);
    assert.equal(eng.runs[1].prompt, '조금 더');
    assert.equal(eng.runs[0].model, null);
    assert.match(srv.store.readTask(t.id).body, /모델 claude-opus-5-5 는 Codex에서 쓸 수 없어 기본 모델로 실행/);
  } finally { srv.close(); }
});

test('오류: 로그인 필요 → 한국어 한 줄 · 설치 안 됨 → 찾지 못함 · 작업 폴더가 보관함을 품으면 경고', async () => {
  const a = await boot(async () => [{ type: 'error', message: 'Not logged in', login: true }, { type: 'result', ok: false, subtype: 'error', ms: 10 }]);
  try {
    const { json: t } = await newTask(a.api);
    await a.settle();
    assert.match(a.srv.store.readTask(t.id).body, /⚠ 오류: Codex 로그인이 필요함/);
  } finally { a.srv.close(); }

  const b = await boot(async () => [ok()]);
  b.eng.detect = async () => ({ installed: false, path: null, version: null, source: null, error: null });
  try {
    const { json: t } = await newTask(b.api);
    await b.settle();
    assert.match(b.srv.store.readTask(t.id).body, /Codex 을\(를\) 이 PC에서 찾지 못함/);
    assert.equal(b.eng.runs.length, 0);
  } finally { b.srv.close(); }

  const c = await boot(async () => [{ type: 'session', id: 'th-c' }, tool('submit_result', { summary: '끝' }), ok()], { workInside: true });
  try {
    const { json: t } = await newTask(c.api);
    await c.settle();
    assert.match(c.srv.store.readTask(t.id).body, /작업 폴더가 보관함을 포함해 미리 막지 못함/);
  } finally { c.srv.close(); }
});

test('보관함 보호 2선: 엔진이 고쳤다고 말한 작업 파일은 되돌리고, 누군지 모르는 변경은 「보호」 카드 → 되돌린다', async () => {
  let taskFile = null, memo = null;
  const { srv, api, settle, root } = await boot(async (opts) => {
    taskFile = path.join(root, '작업', `${opts.taskId}.md`);
    memo = path.join(root, '기억', '메모.md');
    return [
      { type: 'session', id: 'th-g' },
      // 서버가 결과를 쓴 뒤에 엔진이 작업 파일을 직접 고친다 (서버가 쓴 시각과 달라 엔진 탓)
      tool('submit_result', { summary: '끝' }),
      { wait: 20 },
      { call: async () => { fs.appendFileSync(taskFile, '\n엔진이 직접 씀\n'); fs.writeFileSync(memo, '몰래 생김'); } },
      { type: 'tool', name: 'Edit', input: { file_path: taskFile }, paths: [taskFile] },
      ok(),
    ];
  });
  try {
    fs.mkdirSync(path.join(root, '기억'), { recursive: true });
    const { json: t } = await newTask(api);
    await settle();
    const body = fs.readFileSync(taskFile, 'utf8');
    assert.ok(!body.includes('엔진이 직접 씀'), '엔진이 직접 고친 작업 파일은 되돌린다');
    assert.match(body, /보관함 보호: Codex이\(가\) 직접 고친 1개를 되돌림/);
    // 결과(submit_result)는 서버가 쓴 것이라 남는다
    assert.match(body, /끝/);
    const task = srv.store.readTask(t.id).data;
    assert.equal(task.status, '결정대기');
    const card = srv.store.listDecisions().find((d) => d.kind === '보호');
    assert.ok(card, '보호 카드');
    assert.equal(fs.existsSync(memo), true);
    await api('POST', `/api/decisions/${card.id}`, { choice: 1 });
    await settle();
    assert.equal(fs.existsSync(memo), false, '「되돌린다」 → 새로 생긴 파일은 after/로 옮겨진다');
    assert.equal(srv.store.readTask(t.id).data.status, '검수');
    assert.equal(srv.engines.list().find((e) => e.id === 'codex').runs.length, 1, '보호 카드 답은 세션에 보내지 않는다');
  } finally { srv.close(); }
});
