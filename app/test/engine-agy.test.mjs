// Antigravity(agy) 엔진: 실행 폴더 파일 · 토큰 비우기 · 긴 지시 · 표본 → 공통 이벤트 · 버전 경고 · 모델 목록 (실제 호출 없음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgyEngine, createAgyParser, parseModels, versionLess, agyArgs, LONG_PROMPT } from '../lib/engines/agy.mjs';
import { fakeSpawn, replay, fixtureLines } from './fixtures/engines/fake.mjs';

const collect = async (it) => { const out = []; for await (const x of it) out.push(x); return out; };
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const parseAll = (name) => {
  const p = createAgyParser();
  const evs = fixtureLines(name).split('\n').filter(Boolean).flatMap((l) => p.feed(JSON.parse(l)));
  return [...evs, ...p.finish({ exit: 0, ms: 1000 })].filter((e) => e.type !== 'signal');
};

test('run: 실행 폴더에 .agents/mcp_config.json·AGENTS.md를 쓰고, 작업 폴더·홈에는 아무것도 안 생기고, 끝나면 토큰이 없다', async () => {
  const runDir = tmp('brain-run-'), work = tmp('brain-work-'), home = tmp('brain-home-');
  let during = null;
  const sp = fakeSpawn((child, { opts }) => {
    during = JSON.parse(fs.readFileSync(path.join(opts.cwd, '.agents', 'mcp_config.json'), 'utf8'));
    replay(fixtureLines('agy-1.5.17-new.jsonl'))(child);
  });
  const eng = createAgyEngine({ env: { BRAIN_AGY_EXE: 'C:\\agy.exe', USERPROFILE: home }, spawnFn: sp, exec: async () => ({ code: 1, stdout: '' }) });
  const mcp = { command: 'node', args: ['brain-mcp.mjs'], env: { BRAIN_URL: 'http://127.0.0.1:1', BRAIN_TASK: 'W-1', BRAIN_TOKEN: 'tok-xyz' } };
  const evs = await collect(eng.run({ taskId: 'W-1', prompt: '인사해', system: '# 규칙\n규칙 글', cwd: work, runDir, access: 'workspace', effort: 'high', mcp }));
  assert.equal(during.mcpServers.brain.env.BRAIN_TOKEN, 'tok-xyz');
  assert.equal(fs.readFileSync(path.join(runDir, 'AGENTS.md'), 'utf8'), '# 규칙\n규칙 글');
  const after = JSON.parse(fs.readFileSync(path.join(runDir, '.agents', 'mcp_config.json'), 'utf8'));
  assert.equal(after.mcpServers.brain.env.BRAIN_TOKEN, '');
  assert.deepEqual(fs.readdirSync(work), []);
  assert.deepEqual(fs.readdirSync(home), []);
  const c = sp.calls[0];
  assert.equal(c.opts.cwd, runDir);
  assert.equal(c.child.stdinEnded, true);
  assert.ok(!c.args.some((a) => a.includes('tok-xyz')));
  assert.equal(c.args[c.args.indexOf('--mode') + 1], 'accept-edits');
  assert.equal(c.args[c.args.indexOf('--add-dir') + 1], work);
  assert.match(c.args[1], /^작업 폴더는 .* 이다\. 파일 경로는 모두 절대 경로로 쓴다\.\n\n인사해$/);
  assert.deepEqual(JSON.parse(c.args[c.args.indexOf('--settings') + 1]), { permissions: { allow: ['mcp(brain/*)'] } });
  assert.equal(evs.at(-1).type, 'result');
});

test('긴 지시는 지시.md에 쓰고 프롬프트는 읽으라는 한 줄', async () => {
  const runDir = tmp('brain-run-');
  const sp = fakeSpawn(replay(fixtureLines('agy-1.5.17-new.jsonl')));
  const eng = createAgyEngine({ env: { BRAIN_AGY_EXE: 'C:\\agy.exe' }, spawnFn: sp, exec: async () => ({ code: 1, stdout: '' }) });
  const long = '가'.repeat(LONG_PROMPT + 10);
  await collect(eng.run({ taskId: 'W-1', prompt: long, cwd: 'D:\\w', runDir, resume: 'conv-1' }));
  assert.equal(fs.readFileSync(path.join(runDir, '지시.md'), 'utf8'), long);
  const a = sp.calls[0].args;
  assert.equal(a[1], '이 폴더의 지시.md를 읽고 그대로 수행한다.');
  assert.equal(a[a.indexOf('--conversation') + 1], 'conv-1');
});

test('표본(1.5.17) → 공통 이벤트: session · 도구(Read, mcp__brain__log_progress) · 조각 답을 모은 text · result', () => {
  const evs = parseAll('agy-1.5.17-new.jsonl');
  assert.deepEqual(evs.map((e) => e.type), ['session', 'tool', 'tool', 'text', 'result']);
  assert.equal(evs[0].id, '43eee2db-fa15-4cfe-86ce-212e40e18394');
  assert.equal(evs[1].name, 'Read');
  assert.equal(evs[2].name, 'mcp__brain__log_progress');
  assert.deepEqual(evs[2].input, { text: '인사 시작' });
  assert.equal(evs[3].text, '안녕하세요, 오늘도 좋은 하루 보내시길 바랍니다! (규칙 읽음)');
  assert.equal(evs[4].ok, true);
  assert.equal(evs[4].tokens, 16569);
  // 거절된 표본: write_file은 Write + paths, 거절 수
  const den = parseAll('agy-1.5.17-denied.jsonl');
  const w = den.find((e) => e.name === 'Write');
  assert.deepEqual(w.paths, ['C:\\work\\agy-work\\hello.txt']);
  assert.equal(den.at(-1).denied, 1);
});

test('로그인 필요 글 → error login, 멈춤 → 응답 없이 멈춰 끝냄', () => {
  const p = createAgyParser();
  assert.equal(p.line('Error: authentication required. Run agy to sign in.')[0].login, true);
  const q = createAgyParser();
  const f = q.finish({ exit: null, timedOut: 'idle', ms: 61_000 });
  assert.equal(f[0].message, 'Antigravity가 응답 없이 멈춰 끝냄 (61초)');
  assert.equal(f.at(-1).ok, false);
});

test('버전 1.1.1 미만은 경고(실행은 막지 않음) · models 출력 읽기와 실패 때 빈 목록', async () => {
  assert.equal(versionLess('1.1.0', '1.1.1'), true);
  assert.equal(versionLess('1.5.17', '1.1.1'), false);
  const old = createAgyEngine({ env: { BRAIN_AGY_EXE: 'C:\\agy.exe' }, exec: async (f, a) => (a[0] === '--version' ? { code: 0, stdout: '1.0.9\n' } : { code: 0, stdout: '' }) });
  const d = await old.detect();
  assert.equal(d.installed, true);
  assert.match(d.error, /1\.1\.1 이상으로 올려 주세요/);
  const list = parseModels(fixtureLines('agy-1.5.17-models.txt'));
  assert.equal(list.length, 20);
  assert.ok(list.some((m) => m.id === 'claude-opus-5-5-high'));
  const ok = createAgyEngine({ env: { BRAIN_AGY_EXE: 'C:\\agy.exe' }, exec: async (f, a) => (a[0] === 'models' ? { code: 0, stdout: fixtureLines('agy-1.5.17-models.txt') } : { code: 0, stdout: '1.5.17' }) });
  assert.equal((await ok.status()).loggedIn, true);
  const ms = await ok.models();
  assert.equal(ms[0].id, null);
  assert.equal(ms.length, 21);
  const bad = createAgyEngine({ env: { BRAIN_AGY_EXE: 'C:\\agy.exe' }, exec: async () => ({ code: -1, stdout: '', error: 'timed out' }) });
  assert.equal((await bad.status()).loggedIn, null, '알 수 없으면 확인 안 됨');
  assert.deepEqual((await bad.models()).map((m) => m.id), [null]);
  const out = createAgyEngine({ env: { BRAIN_AGY_EXE: 'C:\\agy.exe' }, exec: async () => ({ code: 1, stdout: '', stderr: 'authentication required' }) });
  assert.equal((await out.status()).loggedIn, false);
});

test('once: plan 모드 · 빈 폴더 · 읽을 곳은 --add-dir', async () => {
  const sp = fakeSpawn(replay(fixtureLines('agy-1.5.17-new.jsonl')));
  const t = tmp('brain-tmp-');
  const eng = createAgyEngine({ env: { BRAIN_AGY_EXE: 'C:\\agy.exe' }, spawnFn: sp, exec: async () => ({ code: 1, stdout: '' }), tmpDir: t });
  const r = await eng.once({ prompt: '질문', system: '읽기만', addDirs: ['D:\\vault'], ms: 5000 });
  assert.match(r.text, /규칙 읽음/);
  const a = sp.calls[0].args;
  assert.equal(a[a.indexOf('--mode') + 1], 'plan');
  assert.equal(a[a.indexOf('--add-dir') + 1], 'D:\\vault');
  assert.ok(sp.calls[0].opts.cwd.startsWith(t));
  assert.deepEqual(agyArgs({ prompt: 'x', access: 'full' }).slice(0, 6), ['-p', 'x', '--output-format', 'stream-json', '--mode', 'auto']);
});
