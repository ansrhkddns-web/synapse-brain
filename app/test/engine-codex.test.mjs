// Codex 엔진: 실행 파일 찾기 · 인자 조립 · stdin · 표본 JSONL → 공통 이벤트 (실제 호출 없음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCodexEngine, codexArgs, createCodexParser } from '../lib/engines/codex.mjs';
import { fakeSpawn, replay, fixtureLines } from './fixtures/engines/fake.mjs';

const collect = async (it) => { const out = []; for await (const x of it) out.push(x); return out; };
const parseAll = (name) => {
  const p = createCodexParser();
  const evs = fixtureLines(name).split('\n').filter(Boolean).flatMap((l) => p.feed(JSON.parse(l)));
  return [...evs, ...p.finish({ exit: 0, ms: 1000 })].filter((e) => e.type !== 'signal');
};
const noWhere = async () => ({ code: 1, stdout: '' });

test('실행 파일 찾기: 환경변수 → PATH → 앱 폴더(codex.exe가 있는 가장 새 해시 폴더)', async () => {
  const la = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-la-'));
  const bin = path.join(la, 'OpenAI', 'Codex', 'bin');
  for (const [h, has, t] of [['old', true, 1_000], ['mid', true, 2_000], ['newest-empty', false, 3_000]]) {
    fs.mkdirSync(path.join(bin, h), { recursive: true });
    if (has) fs.writeFileSync(path.join(bin, h, 'codex.exe'), '');
    fs.utimesSync(path.join(bin, h), t, t);
  }
  const ver = async (f, args) => (args[0] === '--version' ? { code: 0, stdout: 'codex-cli 0.167.0-alpha.4.1\n' } : noWhere());
  const app = createCodexEngine({ env: { LOCALAPPDATA: la }, platform: 'win32', exec: async (f, a) => (f === 'where.exe' ? noWhere() : ver(f, a)) });
  const d = await app.detect();
  assert.equal(d.path, path.join(bin, 'mid', 'codex.exe'));
  assert.equal(d.source, 'app');
  assert.equal(d.version, '0.167.0-alpha.4.1');
  const onPath = createCodexEngine({ env: { LOCALAPPDATA: la }, platform: 'win32', exec: async (f, a) => (f === 'where.exe' ? { code: 0, stdout: 'C:\\npm\\codex.cmd\r\n' } : ver(f, a)) });
  assert.equal((await onPath.detect()).source, 'path');
  const byEnv = createCodexEngine({ env: { LOCALAPPDATA: la, BRAIN_CODEX_EXE: 'D:\\x\\codex.exe' }, platform: 'win32', exec: ver });
  assert.deepEqual([(await byEnv.detect()).path, (await byEnv.detect()).source], ['D:\\x\\codex.exe', 'env']);
  const none = createCodexEngine({ env: { LOCALAPPDATA: path.join(la, '없음') }, platform: 'win32', exec: noWhere });
  assert.equal((await none.detect()).installed, false);
  assert.equal((await none.status()).loggedIn, false);
});

test('로그인: login status 끝 코드와 낱말 둘만 (5초 캐시)', async () => {
  let n = 0;
  const eng = createCodexEngine({ env: { BRAIN_CODEX_EXE: 'C:\\c.exe' }, exec: async (f, a) => { if (a[0] === 'login') n++; return a[0] === 'login' ? { code: 0, stdout: 'Logged in using ChatGPT (someone@example.com)' } : { code: 0, stdout: '' }; } });
  const s = await eng.status();
  assert.deepEqual(s, { loggedIn: true, method: 'ChatGPT', error: null });
  assert.equal(JSON.stringify(s).includes('@'), false);
  await eng.status();
  assert.equal(n, 1);
  const out = createCodexEngine({ env: { BRAIN_CODEX_EXE: 'C:\\c.exe' }, exec: async () => ({ code: 1, stdout: 'Not logged in' }) });
  assert.equal((await out.status()).loggedIn, false);
  assert.equal((await out.loginCommand()).manual, '& "C:\\c.exe" login');
});

test('인자 조립: 새 세션 · 이어 하기(−C·−s 없음) · 모델 없음 · 쓰기 범위 셋', () => {
  const mcp = { command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\app\\scripts\\brain-mcp.mjs'] };
  const a = codexArgs({ cwd: 'D:\\work\\분석', access: 'workspace', effort: 'high', mcp });
  assert.deepEqual(a.slice(0, 7), ['exec', '--json', '--skip-git-repo-check', '-C', 'D:/work/분석', '-s', 'workspace-write']);
  assert.ok(a.includes('approval_policy="never"'));
  assert.ok(a.includes('mcp_servers.brain.command="C:/Program Files/nodejs/node.exe"'));
  assert.ok(a.includes('mcp_servers.brain.args=["C:/app/scripts/brain-mcp.mjs"]'));
  assert.ok(a.includes('mcp_servers.brain.env_vars=["BRAIN_URL","BRAIN_TASK","BRAIN_TOKEN"]'));
  assert.ok(a.includes('mcp_servers.brain.default_tools_approval_mode="approve"'));
  assert.ok(!a.includes('-m'));
  assert.equal(a.at(-1), '-');
  const r = codexArgs({ resume: 'th-1', cwd: 'D:\\w', access: 'full', model: 'gpt-6.1-sol' });
  assert.deepEqual(r.slice(0, 5), ['exec', 'resume', 'th-1', '--json', '--skip-git-repo-check']);
  assert.ok(!r.includes('-C') && !r.includes('-s'));
  assert.ok(r.includes('sandbox_mode="danger-full-access"'));
  assert.deepEqual(r.slice(-3), ['-m', 'gpt-6.1-sol', '-']);
  assert.ok(codexArgs({ cwd: 'D:\\w', access: 'read' }).includes('read-only'));
  assert.ok(codexArgs({ cwd: 'D:\\w', access: 'full', readOnly: true }).includes('read-only'));
});

test('표본(0.167 새 세션) → 공통 이벤트: session · text · 도구 · result(토큰 = 입력 + 출력)', () => {
  const evs = parseAll('codex-0.167-new.jsonl');
  assert.deepEqual(evs.map((e) => e.type), ['session', 'text', 'tool', 'text', 'result']);
  assert.equal(evs[0].id, '01a23a2f-6d6a-75c1-93b4-0e2a2bcd8eff');
  assert.equal(evs[2].name, 'mcp__brain__log_progress');
  assert.deepEqual(evs[2].input, { text: '인사 시작' });
  const r = evs.at(-1);
  assert.equal(r.ok, true);
  assert.equal(r.turns, 1);
  assert.equal(r.cost, null);
  assert.equal(r.tokens, 97368 + 79);
  assert.deepEqual(r.usage, { input: 97368, cacheRead: 80000, output: 79 });
  const cmd = parseAll('codex-0.167-command.jsonl');
  assert.deepEqual(cmd.filter((e) => e.type === 'tool').map((e) => e.name), ['Bash'], '같은 item은 한 번만');
  // file_change → Edit (paths 전부)
  const p = createCodexParser();
  const fc = p.feed({ type: 'item.completed', item: { id: 'i9', type: 'file_change', changes: [{ path: 'D:\\a.md', kind: 'update' }, { path: 'D:\\b.md' }] } });
  assert.deepEqual(fc[0], { type: 'tool', name: 'Edit', input: { file_path: 'D:\\a.md' }, paths: ['D:\\a.md', 'D:\\b.md'] });
});

test('turn.failed·로그인 오류 → error, 끝 코드가 0이 아니면 표준 오류 꼬리로', () => {
  const p = createCodexParser();
  assert.deepEqual(p.feed({ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } }), [{ type: 'error', message: 'unexpected status 401 Unauthorized', login: true }]);
  assert.equal(p.finish({ exit: 1 }).at(-1).ok, false);
  const q = createCodexParser();
  q.feed({ type: 'item.completed', item: { id: 'x', type: 'error', message: '설정 경고' } });
  const fin = q.finish({ exit: 2, stderrTail: '무언가\n마지막 줄 오류\n' });
  assert.equal(fin[0].type, 'error');
  assert.equal(fin[0].message, '마지막 줄 오류');
  assert.equal(createCodexParser().finish({ exit: 0 }).at(-1).ok, true, '비치명 item error만으로는 실패가 아니다');
});

test('run: 프롬프트는 인자가 아니라 stdin(규칙 글 + 지시)으로, stdin은 닫히고, 토큰은 환경변수로', async () => {
  const sp = fakeSpawn(replay(fixtureLines('codex-0.167-new.jsonl')));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-home-'));
  const eng = createCodexEngine({ env: { BRAIN_CODEX_EXE: 'C:\\c.exe', USERPROFILE: home }, spawnFn: sp, exec: noWhere });
  const pids = [];
  const evs = await collect(eng.run({ taskId: 'W-1', prompt: '비밀 지시 글', system: '규칙 글', cwd: 'D:\\work', access: 'workspace', effort: 'high', mcp: { command: 'node', args: ['brain-mcp.mjs'], env: { BRAIN_URL: 'http://127.0.0.1:1', BRAIN_TASK: 'W-1', BRAIN_TOKEN: 'tok-123' } }, onSpawn: (p) => pids.push(p) }));
  const c = sp.calls[0];
  assert.ok(!c.args.some((a) => a.includes('비밀 지시') || a.includes('tok-123')));
  assert.equal(c.child.stdinText, '규칙 글\n\n---\n\n비밀 지시 글');
  assert.equal(c.child.stdinEnded, true);
  assert.equal(c.opts.env.BRAIN_TOKEN, 'tok-123');
  assert.equal(c.opts.env.BRAIN_TASK, 'W-1');
  assert.equal(c.opts.cwd, 'D:\\work');
  assert.equal(evs.filter((e) => e.type === 'result').length, 1);
  // 이어 하기: 메시지만 + 한 줄 머리말
  const sp2 = fakeSpawn(replay(fixtureLines('codex-0.167-resume.jsonl')));
  const eng2 = createCodexEngine({ env: { BRAIN_CODEX_EXE: 'C:\\c.exe' }, spawnFn: sp2, exec: noWhere });
  await collect(eng2.run({ taskId: 'W-1', prompt: '이어서', system: '규칙 글', cwd: 'D:\\work', resume: 'th-9' }));
  assert.equal(sp2.calls[0].child.stdinText, 'brain 서버의 도구 규칙은 그대로다.\n\n이어서');
  assert.deepEqual(sp2.calls[0].args.slice(0, 3), ['exec', 'resume', 'th-9']);
  assert.deepEqual(fs.readdirSync(home), [], '임시 홈 폴더에 아무 파일도 안 생긴다');
});

test('ENOENT 뒤 실행 파일을 다시 찾아 한 번 더 돈다', async () => {
  let finds = 0;
  const sp = fakeSpawn((child, { n }) => {
    if (n === 0) { const e = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }); child.emit('error', e); return; }
    replay(fixtureLines('codex-0.167-new.jsonl'))(child);
  });
  const eng = createCodexEngine({ env: {}, platform: 'linux', spawnFn: sp, exec: async (f) => { if (f === 'which') { finds++; return { code: 0, stdout: `/bin/codex${finds}\n` }; } return { code: 0, stdout: '' }; } });
  const evs = await collect(eng.run({ taskId: 'W-1', prompt: 'p', cwd: '/w' }));
  assert.equal(sp.calls.length, 2);
  assert.equal(sp.calls[1].file, '/bin/codex2');
  assert.equal(evs.at(-1).type, 'result');
});

test('once: 읽기만(read-only)·MCP 없음, 마지막 답과 thread id 기록', async () => {
  const threads = [];
  const sp = fakeSpawn(replay(fixtureLines('codex-0.167-new.jsonl')));
  const eng = createCodexEngine({ env: { BRAIN_CODEX_EXE: 'C:\\c.exe' }, spawnFn: sp, exec: noWhere, onOnceThread: (t) => threads.push(t) });
  const r = await eng.once({ prompt: '질문', system: '읽기만 한다', cwd: 'D:\\v', ms: 5000 });
  assert.equal(r.text, '안녕하세요, 반갑습니다!');
  assert.equal(r.error, null);
  const a = sp.calls[0].args;
  assert.ok(a.includes('read-only'));
  assert.ok(!a.some((x) => x.includes('mcp_servers')));
  assert.deepEqual(threads, ['01a23a2f-6d6a-75c1-93b4-0e2a2bcd8eff']);
});
