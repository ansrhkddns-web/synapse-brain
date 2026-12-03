// 엔진 시험 도우미: 가짜 자식 프로세스(spawn 자리) · 가짜 엔진 객체 · 표본 읽기
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';

export const FIX = import.meta.dirname;
export const fixtureLines = (name) => fs.readFileSync(path.join(FIX, name), 'utf8');

// script(child, { file, args, opts }) 가 표준 출력에 쓰고 close를 낸다. 기본: 글을 한 번에 쓰고 끝 코드 0
export function fakeSpawn(script) {
  const calls = [];
  const fn = (file, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdinText = '';
    child.stdinEnded = false;
    child.stdin = new Writable({ write(c, _e, cb) { child.stdinText += c.toString('utf8'); cb(); }, final(cb) { child.stdinEnded = true; cb(); } });
    child.killed = false;
    child.kill = () => { if (child.killed) return; child.killed = true; setImmediate(() => { child.stdout.end(); child.emit('close', null, 'SIGKILL'); }); };
    child.end = (code = 0) => setImmediate(() => { if (child.killed) return; child.stdout.end(); setImmediate(() => child.emit('close', code, null)); });
    calls.push({ file, args, opts, child });
    setImmediate(() => script(child, { file, args, opts, n: calls.length - 1 }));
    return child;
  };
  fn.calls = calls;
  return fn;
}

// 표본 글을 그대로 흘리고 끝낸다
export const replay = (text, { code = 0, stderr = '' } = {}) => (child) => {
  if (stderr) child.stderr.write(stderr);
  child.stdout.write(text);
  child.end(code);
};

// 대본대로 공통 이벤트를 내는 가짜 CLI 엔진 (runner 시험용)
export function fakeEngine({ id = 'fake', script, installed = true, loggedIn = true } = {}) {
  const runs = [];
  const eng = {
    id, label: '가짜', maker: '시험', kind: 'cli',
    caps: { permissionCard: false, vaultGuard: 'after', outsideHooks: false, cost: false, tokens: true, resume: true, effort: true },
    detect: async () => ({ installed, path: installed ? 'C:/fake.exe' : null, version: '1.0.0', source: 'env', error: null }),
    status: async () => ({ loggedIn, method: '시험', error: null }),
    loginCommand: async () => ({ file: null, args: [], manual: 'fake login' }),
    installHint: () => ({ text: '가짜', url: null }),
    login: async () => ({ started: true }),
    models: () => [{ id: null, label: 'CLI 기본값 따름', recommended: true }],
    modelOk: (m) => /^fake-/.test(String(m ?? '')),
    async *run(opts) {
      const n = runs.push(opts) - 1;
      opts.onSpawn?.(4242);
      for (const ev of await script(opts, n)) {
        if (opts.signal?.aborted) return;
        if (ev.wait) { await new Promise((r) => { const t = setTimeout(r, ev.wait); opts.signal?.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); }); continue; }
        if (ev.call) { await ev.call(opts); continue; }
        yield ev;
      }
    },
    once: async ({ prompt, system }) => ({ text: eng.onceReply?.({ prompt, system }) ?? '', error: null, ms: 1, cost: null, tokens: 3 }),
    clearCache: () => {},
    notes: () => [],
    runs,
  };
  return eng;
}
