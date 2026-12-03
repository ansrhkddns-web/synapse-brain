// AI 연결(멀티 엔진) 세팅 경로 — 가짜 엔진 셋으로 서버를 띄워 칸·저장·거절 코드를 본다 (실제 AI·CLI 호출 없음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { createEngines } from '../lib/engines/index.mjs';
import { fakeEngine } from './fixtures/engines/fake.mjs';

function makeBrain() {
  const brain = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-seteng-'));
  const root = path.join(brain, 'vault');
  const work = path.join(brain, 'work');
  fs.mkdirSync(work, { recursive: true });
  const put = (rel, text) => { const p = path.join(brain, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  const dept = (name, order, workdir, extra = '') => put(`vault/부서/${name}/규칙.md`,
    `---\ntype: 부서\nname: ${name}\norder: ${order}\nsummary: ${name} 설명\nworkdir: '${workdir}'\ncolor: "#7c6cf0"\n${extra}---\n# ${name}\n\n일한다.\n`);
  put('vault/CLAUDE.md', '# 공통 규칙\n\n- 모든 글은 한국어로 쓴다. 코드·파일명·고유명사만 원래 언어로.\n');
  put('vault/비서실장.md', '---\ntype: 총괄\nname: 관제실\n---\n# 관제실\n\n## 거느리는 부서\n\n- [[부서:비서실|01 비서실]] — 설명\n\n부서를 더하거나 빼면 이 목록도 고친다.\n');
  dept('비서실', 1, root, '');
  dept('개발부', 2, work, 'model: claude-opus-5-5\n');
  return { brain, root, work };
}

function fakeEngines({ codex = true, agy = null } = {}) {
  const claude = fakeEngine({ id: 'claude' });
  Object.assign(claude, {
    label: 'Claude', maker: 'Anthropic', kind: 'sdk',
    authStatus: async () => ({ loggedIn: true, method: 'claude.ai', apiProvider: 'firstParty', error: null }),
    claudeExe: () => 'C:/claude.exe',
    models: () => [{ id: 'claude-opus-5-5', label: 'Opus', recommended: true }],
    modelOk: (m) => /^claude-/.test(m),
  });
  const cx = fakeEngine({ id: 'codex', loggedIn: codex });
  Object.assign(cx, { label: 'Codex', maker: 'OpenAI', modelOk: (m) => /^gpt-/.test(m), loginCommand: async () => ({ file: 'C:/codex.exe', args: ['login'], manual: '& "C:/codex.exe" login' }), installHint: () => ({ text: 'Codex 설치', url: 'https://example.invalid/codex' }) });
  const ag = fakeEngine({ id: 'agy', loggedIn: agy });
  Object.assign(ag, { label: 'Antigravity', maker: 'Google' });
  return createEngines({ builtins: false, extra: [claude, cx, ag] });
}

async function boot(opts = {}) {
  const b = makeBrain();
  let srv, port;
  for (let i = 0; i < 5; i++) {
    srv = createServer({ root: b.root, brainDir: b.brain, port: 0, runner: { queryFn: () => { throw new Error('호출 안 함'); } }, engines: fakeEngines(opts), externalDir: path.join(b.root, '.external'), setup: { hooks: { file: path.join(b.brain, '가짜설정', 'settings.json') }, trash: async () => {}, home: path.join(b.brain, '홈') } });
    port = await srv.listen();
    if (![6000, 6665, 6666, 6667, 6668, 6669, 6697, 10080].includes(port)) break;
    srv.close();
  }
  const api = async (method, url, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { ...b, srv, api };
}

test('GET /api/setup/ai: 옛 칸 그대로 + engines[]·engine·effective·suggested, 카드 칸', async () => {
  const { srv, api } = await boot();
  try {
    const r = await api('GET', '/api/setup/ai?fresh=1');
    assert.equal(r.status, 200);
    for (const k of ['claude', 'codex', 'models', 'defaultModel', 'hooks', 'engines', 'engine', 'effective', 'suggested']) assert.ok(k in r.body, k);
    assert.equal(r.body.engine, null);
    assert.equal(r.body.effective, 'claude');
    assert.equal(r.body.suggested, 'claude');
    const by = Object.fromEntries(r.body.engines.map((e) => [e.id, e]));
    assert.deepEqual(Object.keys(by), ['claude', 'codex', 'agy']);
    assert.equal(by.codex.usable, true);
    assert.equal(by.codex.access, 'workspace');
    assert.equal(by.codex.model, null);
    assert.equal(by.codex.manual.login, '& "C:/codex.exe" login');
    assert.equal(by.codex.manual.install, 'https://example.invalid/codex');
    assert.equal(by.codex.installHint.text, 'Codex 설치');
    assert.equal(typeof by.codex.log.sessions, 'boolean');
    assert.ok(by.codex.notes.some((n) => /권한 결정 카드 없음/.test(n)));
    assert.deepEqual(by.codex.unguarded, ['비서실'], '보관함을 품은 작업 폴더');
    assert.deepEqual(by.claude.unguarded, []);
    assert.equal(by.claude.model, 'claude-opus-5-5');
    assert.equal(by.agy.loggedIn, null);
    assert.equal(by.agy.usable, false);
    assert.equal(by.agy.noticed, false);
    assert.equal(by.agy.verifiedAt, null);
    assert.ok(!('log' in by.agy));
  } finally { srv.close(); }
});

test('기본 엔진 고르기: 쓸 수 있으면 저장(상태에도 보임) · 못 쓰면 409 · agy는 약관 확인 전 428 · null이면 Claude', async () => {
  const { srv, api } = await boot({ agy: true });
  try {
    const r = await api('POST', '/api/setup/ai/engine', { engine: 'codex' });
    assert.deepEqual(r.body, { engine: 'codex', effective: 'codex' });
    assert.equal((await api('GET', '/api/setup/status')).body.state.engine, 'codex');
    assert.equal((await api('POST', '/api/setup/ai/engine', { engine: 'gemini' })).status, 400);
    const need = await api('POST', '/api/setup/ai/engine', { engine: 'agy' });
    assert.equal(need.status, 428);
    assert.match(need.body.error, /약관/);
    const yes = await api('POST', '/api/setup/ai/engine', { engine: 'agy', noticed: true });
    assert.deepEqual(yes.body, { engine: 'agy', effective: 'agy' });
    assert.equal((await api('GET', '/api/setup/ai')).body.engines.find((e) => e.id === 'agy').noticed, true);
    assert.equal((await api('POST', '/api/setup/ai/engine', { engine: 'agy' })).status, 200, '한 번 본 뒤에는 묻지 않는다');
    assert.deepEqual((await api('POST', '/api/setup/ai/engine', { engine: null })).body, { engine: null, effective: 'claude' });
    assert.equal((await api('POST', '/api/setup/ai/engine', { engine: 'codex' }, { origin: 'http://evil.example' })).status, 403);
    // PUT /state로는 엔진 칸을 못 고친다
    await api('PUT', '/api/setup/state', { engine: 'codex', engines: { codex: { access: 'full' } } });
    const st = (await api('GET', '/api/setup/status')).body.state;
    assert.equal(st.engine, null);
    assert.equal(st.engines.codex?.access, undefined);
  } finally { srv.close(); }
  const b2 = await boot({ codex: false });
  try {
    const no = await b2.api('POST', '/api/setup/ai/engine', { engine: 'codex' });
    assert.equal(no.status, 409);
    assert.match(no.body.error, /로그인/);
  } finally { b2.srv.close(); }
});

test('모델·쓰기 범위: 엔진별 이름 규칙 · Claude는 문자열 필수 · full은 확인 필요', async () => {
  const { srv, api } = await boot();
  try {
    assert.deepEqual((await api('POST', '/api/setup/ai/model', { engine: 'codex', model: 'gpt-6.1-sol' })).body, { defaultModel: 'claude-opus-5-5', engine: 'codex', model: 'gpt-6.1-sol' });
    assert.equal((await api('POST', '/api/setup/ai/model', { engine: 'codex', model: 'claude-opus-5-5' })).status, 400);
    assert.equal((await api('POST', '/api/setup/ai/model', { engine: 'codex', model: null })).body.model, null);
    assert.equal((await api('POST', '/api/setup/ai/model', { model: 'gpt-5' })).status, 400, '엔진 없으면 Claude 규칙');
    assert.equal((await api('POST', '/api/setup/ai/model', { engine: 'claude', model: null })).status, 400);
    const c = await api('POST', '/api/setup/ai/model', { model: 'claude-sonnet-5-5' });
    assert.deepEqual(c.body, { defaultModel: 'claude-sonnet-5-5', engine: 'claude', model: 'claude-sonnet-5-5' });
    assert.equal((await api('POST', '/api/setup/ai/access', { engine: 'codex', access: 'full' })).status, 400);
    assert.deepEqual((await api('POST', '/api/setup/ai/access', { engine: 'codex', access: 'full', confirm: true })).body, { access: 'full' });
    assert.deepEqual((await api('POST', '/api/setup/ai/access', { engine: 'agy', access: 'read' })).body, { access: 'read' });
    assert.equal((await api('POST', '/api/setup/ai/access', { engine: 'codex', access: 'all' })).status, 400);
    assert.equal((await api('POST', '/api/setup/ai/access', { engine: 'claude', access: 'read' })).status, 400);
    const card = (await api('GET', '/api/setup/ai')).body.engines.find((e) => e.id === 'codex');
    assert.equal(card.access, 'full');
    assert.equal(card.model, null);
  } finally { srv.close(); }
});

test('시험 호출·로그인: engine을 주면 그 엔진 · 성공하면 verifiedAt (agy)', async () => {
  const { srv, api } = await boot({ agy: true });
  try {
    const ag = srv.engines.get('agy');
    ag.onceReply = () => '안녕하세요';
    const t = await api('POST', '/api/setup/ai/test', { engine: 'agy' });
    assert.equal(t.body.ok, true);
    assert.equal(t.body.engine, 'agy');
    assert.equal(t.body.model, 'CLI 기본값');
    assert.match((await api('GET', '/api/setup/status')).body.state.engines.agy.verifiedAt, /^\d{4}-\d{2}-\d{2}$/);
    const l = await api('POST', '/api/setup/ai/login', { engine: 'codex' });
    assert.equal(l.status, 200);
    assert.equal(l.body.started, true);
  } finally { srv.close(); }
});

test('자동 선택: 엔진이 비었고 세팅 전이고 쓸 수 있는 것이 하나일 때만 쓴다', async () => {
  // claude도 쓸 수 있어 둘 → 쓰지 않고 추천만
  const a = await boot();
  try {
    assert.deepEqual((await a.api('POST', '/api/setup/ai/auto', {})).body, { engine: null, picked: false, suggested: 'claude' });
  } finally { a.srv.close(); }
  const b = await boot({ codex: true });
  try {
    b.srv.engines.get('claude').authStatus = async () => ({ loggedIn: false, method: null, apiProvider: null, error: null });
    b.srv.engines.get('claude').status = async () => ({ loggedIn: false, method: null, error: null });
    const r = await b.api('POST', '/api/setup/ai/auto', {});
    assert.deepEqual(r.body, { engine: 'codex', picked: true, suggested: 'codex' });
    const sk = await b.api('POST', '/api/learn/propose', {});
    assert.equal(sk.status, 409, 'Claude 로그인이 없으면 스킬 묶기를 막는다');
    assert.match(sk.body.error, /스킬 만들기는 Claude Code가 있어야 해요/);
    await b.api('POST', '/api/setup/complete', {});
    await b.api('POST', '/api/setup/ai/engine', { engine: null });
    assert.equal((await b.api('POST', '/api/setup/ai/auto', {})).body.picked, false, '세팅을 끝낸 뒤에는 쓰지 않는다');
  } finally { b.srv.close(); }
});

test('부서 계획·적용: engine 칸 (목록에 보이고, 그대로 둘 부서도 엔진을 바꾸고, 엔진 규칙으로 모델을 본다)', async () => {
  const { srv, api, root } = await boot();
  try {
    const list = (await api('GET', '/api/setup/depts')).body.depts;
    assert.equal(list.find((d) => d.name === '개발부').engine, null);
    const keepAll = (over = {}) => ({ depts: list.map((d) => ({ ...d, from: d.name, keep: true, engine: null, ...(over[d.name] ?? {}) })), remove: [], createDirs: true });
    const bad = await api('POST', '/api/setup/depts/plan', keepAll({ 개발부: { engine: 'gemini' } }));
    assert.equal(bad.body.ok, false);
    assert.ok(bad.body.errors.some((e) => /엔진은 claude·codex·agy/.test(e)));
    const input = keepAll({ 개발부: { engine: 'codex' } });
    const plan = await api('POST', '/api/setup/depts/plan', input);
    assert.equal(plan.body.ok, true, plan.body.errors?.join(' / '));
    const ok = await api('POST', '/api/setup/depts/apply', { ...input, hash: plan.body.hash, confirmed: [] });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.check.errors, 0);
    assert.match(fs.readFileSync(path.join(root, '부서', '개발부', '규칙.md'), 'utf8'), /^engine: codex$/m);
    assert.equal((await api('GET', '/api/setup/depts')).body.depts.find((d) => d.name === '개발부').engine, 'codex');
    // 새 부서: codex 엔진에 claude 모델은 거절
    const neu = { ...keepAll(), depts: [...keepAll().depts, { name: '새부', summary: '새 부서', route: '새 일', color: '#7c6cf0', model: 'claude-opus-5-5', engine: 'codex', workdir: path.join(root, '..', 'work', '새부'), match: [], role: {}, units: [] }] };
    const p2 = await api('POST', '/api/setup/depts/plan', neu);
    assert.ok(p2.body.errors.some((e) => /새부: 모델 이름이 이상해요 \(/.test(e)));
  } finally { srv.close(); }
});

test('화면(bits.jsx)과 서버의 모델 이름 규칙이 세 엔진 모두 같다 (agy는 claude-…-high 같은 이름도 받는다)', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'src', 'setup', 'bits.jsx'), 'utf8');
  const screen = Object.fromEntries([...src.matchAll(/^\s*(claude|codex|agy):\s*\{\s*re:\s*(\/.*?\/),/gm)].map((m) => [m[1], m[2]]));
  return import('../lib/engines/models.mjs').then(({ MODEL_RULES }) => {
    assert.equal(screen.claude, String(MODEL_RULES.claude.re));
    assert.equal(screen.codex, String(MODEL_RULES.codex.re));
    assert.equal(screen.agy, String(MODEL_RULES.agy.re));
  });
});
