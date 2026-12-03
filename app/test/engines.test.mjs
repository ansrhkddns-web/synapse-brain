// 엔진 틀: 모델 규칙 · 추천 · 감지 모음 · spawn 공통 (실제 AI 호출 없음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { modelOk, modelHint, engineOfModel, MODEL_RULES } from '../lib/engines/models.mjs';
import { createEngines, suggest, capNotes, ENGINE_IDS } from '../lib/engines/index.mjs';
import { spawnLines, launchArgs } from '../lib/engines/cli.mjs';
import { createClaudeEngine } from '../lib/engines/claude.mjs';
import { fakeSpawn, fakeEngine, FIX } from './fixtures/engines/fake.mjs';

const collect = async (it) => { const out = []; for await (const x of it) out.push(x); return out; };

test('modelOk: 엔진별 통과·거절 표', () => {
  const table = [
    ['claude', 'claude-opus-5-5', true], ['claude', 'gpt-6.1-sol', false], ['claude', 'claude-x', false],
    ['codex', 'gpt-6.1-sol', true], ['codex', 'gpt-6-astra', true], ['codex', 'claude-opus-5-5', false], ['codex', 'GPT-5', false], ['codex', 'a', false],
    ['agy', 'gemini-4-neon-high', true], ['agy', 'claude-opus-5-5-high', true], ['agy', 'claude-sonnet-5-5-low', true],
    ['agy', 'claude-opus-5-5', false], ['agy', 'models/gemini:pro', true], ['agy', '', false],
    ['nope', 'gpt-5', false],
  ];
  for (const [e, m, ok] of table) assert.equal(modelOk(e, m), ok, `${e} ${m}`);
  assert.match(modelHint('codex'), /gpt-/);
  assert.equal(engineOfModel('claude-opus-5-5'), 'claude');
  assert.equal(engineOfModel('gpt-5'), null);
  assert.deepEqual(Object.keys(MODEL_RULES), ENGINE_IDS);
});

test('suggest: 쓸 수 있는 것 하나 · 여럿(Claude→Codex→agy 순) · 없음(설치만 된 것) · 아무것도', () => {
  const d = (id, installed, loggedIn) => ({ id, installed, loggedIn });
  assert.equal(suggest([d('claude', true, false), d('codex', true, true), d('agy', false, false)]), 'codex');
  assert.equal(suggest([d('agy', true, true), d('codex', true, true), d('claude', true, true)]), 'claude');
  assert.equal(suggest([d('claude', false, false), d('codex', false, false), d('agy', true, null)]), 'agy');
  assert.equal(suggest([d('codex', false, false)]), null);
});

test('detectAll: 한 엔진이 늦어도 나머지가 나오고, fresh면 캐시를 버린다', async () => {
  const slow = fakeEngine({ id: 'codex' });
  slow.detect = () => new Promise(() => {});
  let cleared = 0;
  const quick = fakeEngine({ id: 'agy', loggedIn: null });
  quick.clearCache = () => { cleared++; };
  const engines = createEngines({ builtins: false, extra: [fakeEngine({ id: 'claude' }), slow, quick], detectMs: 50 });
  const t0 = Date.now();
  const all = await engines.detectAll();
  assert.ok(Date.now() - t0 < 2000);
  const by = Object.fromEntries(all.map((x) => [x.id, x]));
  assert.equal(by.claude.usable, true);
  assert.equal(by.codex.error, '확인이 오래 걸려요');
  assert.equal(by.codex.loggedIn, null);
  assert.equal(by.agy.usable, false, '확인 안 됨(null)은 쓸 수 있는 것으로 세지 않는다');
  await engines.detectAll({ fresh: true });
  assert.equal(cleared, 1);
  assert.throws(() => engines.get('gemini'), (e) => e.status === 400);
  assert.ok(capNotes(slow).some((n) => /권한 결정 카드 없음/.test(n)));
});

test('Claude 감지: auth status에서 세 칸만 꺼내고(메일 없음) 5초 캐시', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-eng-'));
  const exe = path.join(dir, 'claude.exe');
  fs.writeFileSync(exe, '');
  let n = 0;
  const eng = createClaudeEngine({ env: { BRAIN_CLAUDE_EXE: exe }, exec: async () => { n++; return { code: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"x@y.z"}' }; } });
  const s = await eng.status();
  assert.deepEqual(s, { loggedIn: true, method: 'claude.ai', apiProvider: 'firstParty', error: null });
  assert.equal(JSON.stringify(s).includes('x@y.z'), false);
  await eng.status();
  assert.equal(n, 1);
  assert.equal((await eng.detect()).installed, true);
});

test('spawnLines: 조각난 줄을 한 줄로, 표준 오류는 꼬리만, stdin은 쓰고 닫는다', async () => {
  const sp = fakeSpawn((c) => {
    c.stderr.write('x'.repeat(10_000) + '끝');
    c.stdout.write('{"a":');
    setImmediate(() => { c.stdout.write('1}\r\n{"b"'); setImmediate(() => { c.stdout.write(':2}\n'); c.end(3); }); });
  });
  const out = await collect(spawnLines({ file: 'x.exe', args: ['-'], stdin: '한글 지시', spawnFn: sp, platform: 'linux' }));
  assert.deepEqual(out.slice(0, 2), ['{"a":1}', '{"b":2}']);
  const end = out.at(-1);
  assert.equal(end.exit, 3);
  assert.ok(end.stderrTail.length <= 4096 && end.stderrTail.endsWith('끝'));
  assert.equal(sp.calls[0].child.stdinText, '한글 지시');
  assert.equal(sp.calls[0].child.stdinEnded, true);
});

test('spawnLines: 넘길 글이 없어도 stdin을 닫고, 첫 줄 시간 초과·abort면 끝낸다', async () => {
  const silent = fakeSpawn(() => {});
  const r1 = await collect(spawnLines({ file: 'x', spawnFn: silent, firstMs: 60, platform: 'linux' }));
  assert.equal(silent.calls[0].child.stdinEnded, true);
  assert.equal(silent.calls[0].child.killed, true);
  assert.equal(r1.at(-1).timedOut, 'first');
  const ac = new AbortController();
  const talk = fakeSpawn((c) => { c.stdout.write('{"x":1}\n'); setTimeout(() => ac.abort(), 20); });
  const r2 = await collect(spawnLines({ file: 'x', spawnFn: talk, signal: ac.signal, platform: 'linux' }));
  assert.equal(talk.calls[0].child.killed, true);
  assert.equal(r2.at(-1).aborted, true);
  // 무신호 시간 초과: 첫 줄 뒤 아무것도 없으면 끝낸다 (alive가 최근이면 기다린다)
  const idle = fakeSpawn((c) => c.stdout.write('{"x":1}\n'));
  const r3 = await collect(spawnLines({ file: 'x', spawnFn: idle, idleMs: 80, platform: 'linux' }));
  assert.equal(r3.at(-1).timedOut, 'idle');
});

test('.cmd는 cmd.exe /d /s /c 를 거치고 줄 전체를 따옴표로 싼다', () => {
  const l = launchArgs('C:\\a b\\codex.cmd', ['-m', 'gpt-5', '-'], 'win32');
  assert.match(l.file, /cmd/i);
  assert.deepEqual(l.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(l.args[3], '""C:\\a b\\codex.cmd" -m gpt-5 -"');
  assert.equal(l.verbatim, true);
  assert.deepEqual(launchArgs('C:\\x\\codex.exe', ['a'], 'win32'), { file: 'C:\\x\\codex.exe', args: ['a'], verbatim: false });
});

test('진짜 프로세스(가짜 실행 파일): 멈추면 무신호 감시가 프로세스 나무째 끝낸다', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-fakecli-'));
  const cmd = path.join(dir, 'fake.cmd');
  // cmd.exe는 .cmd를 시스템 코드 페이지로 읽는다 → 한글 경로(배포본 폴더)를 피하려고 임시 폴더로 복사
  const fake = path.join(dir, 'fake-cli.mjs');
  fs.copyFileSync(path.join(FIX, 'fake-cli.mjs'), fake);
  fs.writeFileSync(cmd, `@"${process.execPath}" "${fake}" %*\r\n`);
  const out = path.join(dir, 'out.json');
  const env = { ...process.env, FAKE_OUT: out, FAKE_FIXTURE: path.join(FIX, 'codex-0.167-new.jsonl'), FAKE_MODE: 'hang' };
  const t0 = Date.now();
  const r = await collect(spawnLines({ file: cmd, args: ['exec', '--json', '-'], env, stdin: '지시 한 줄', idleMs: 400 }));
  assert.equal(r.at(-1).timedOut, 'idle');
  assert.ok(Date.now() - t0 < 15_000);
  const seen = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.deepEqual(seen.args, ['exec', '--json', '-']);
  assert.equal(seen.stdin, '지시 한 줄');
});
