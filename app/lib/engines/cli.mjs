// CLI 엔진 spawn 공통: 줄 나누기 · stdin 쓰고 바로 닫기 · 시간 감시(첫 줄·무신호) · 프로세스 나무 끝내기 · 표준 오류 꼬리.
//   프롬프트는 늘 stdin이나 파일로 넘긴다 — 인자에는 경로·모델 이름·설정 값만 (명령줄 한도·따옴표 사고를 줄인다).
//   표준 오류는 마지막 4KB만 들고 있다가 실패 문구·로그인 판별에만 쓰고 저장하지 않는다.
import { spawn as nodeSpawn, execFile } from 'node:child_process';
import { StoreError } from '../store.mjs';

export const MAX_LINE = 4 * 1024 * 1024;
const TAIL = 4096;
const envMs = (name, def) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : def; };
export const FIRST_MS = () => envMs('BRAIN_ENGINE_FIRST_MS', 60_000);
export const IDLE_MS = () => envMs('BRAIN_ENGINE_IDLE_MS', 20 * 60_000);

// 끝 코드가 0이 아니어도 거부하지 않는다: { code, stdout, stderr, error }
export const execFileP = (file, args, opts = {}) => new Promise((resolve) => {
  execFile(file, args, { encoding: 'utf8', windowsHide: true, ...opts }, (err, stdout, stderr) => {
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error: err && typeof err.code !== 'number' ? err.message : null, enoent: err?.code === 'ENOENT' });
  });
});

// 우리가 띄운 pid와 그 자식만 끝낸다. 윈도우는 taskkill /T, 그 밖은 프로세스 묶음(-pid)
export function killTree(child, platform = process.platform) {
  if (!child) return;
  const pid = child.pid;
  try {
    if (typeof pid !== 'number') { child.kill?.(); return; }
    if (platform === 'win32') execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    else { try { process.kill(-pid, 'SIGKILL'); } catch { child.kill?.('SIGKILL'); } }
  } catch { try { child.kill?.(); } catch { /* 이미 끝남 */ } }
}

// .cmd·.bat은 셸 없이 못 띄운다 → cmd.exe /d /s /c 를 거친다
//   cmd가 따옴표를 벗기는 규칙(/s) 때문에 줄 전체를 한 번 더 따옴표로 싸고 그대로(verbatim) 넘긴다
const cmdQuote = (a) => (a === '' || /[\s"&|<>^()%!]/.test(String(a)) ? `"${String(a).replace(/"/g, '""')}"` : String(a));
export function launchArgs(file, args, platform = process.platform) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(String(file))) {
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${[file, ...args].map(cmdQuote).join(' ')}"`], verbatim: true };
  }
  return { file, args, verbatim: false };
}

// 줄 단위로 내보내고, 끝나면 마지막에 { exit, signal, stderrTail, timedOut, aborted, ms } 하나.
//   alive(): 줄 말고도 "살아 있다"는 신호(도구 창구 호출 등)의 마지막 시각 — 무신호 감시가 함께 본다
export async function* spawnLines({
  file, args = [], cwd, env, stdin = null, signal, firstMs = FIRST_MS(), idleMs = IDLE_MS(),
  spawnFn = nodeSpawn, onSpawn = () => {}, alive = () => 0, platform = process.platform, now = () => Date.now(),
}) {
  const l = launchArgs(file, args, platform);
  const t0 = now();
  const child = spawnFn(l.file, l.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: platform !== 'win32', ...(l.verbatim ? { windowsVerbatimArguments: true } : {}) });
  const queue = [];
  let wake = null;
  const push = (x) => { queue.push(x); if (wake) { const w = wake; wake = null; w(); } };
  let carry = '';
  let tail = '';
  let lastLine = 0;
  let timedOut = null;
  let aborted = false;
  let done = false;
  let spawnErr = null;

  child.stdout?.setEncoding?.('utf8');
  child.stderr?.setEncoding?.('utf8');
  child.stdout?.on('data', (d) => {
    lastLine = now();
    const s = carry + String(d);
    const parts = s.split('\n');
    carry = parts.pop();
    if (carry.length > MAX_LINE) { carry = ''; push({ warn: `한 줄이 ${MAX_LINE / 1048576}MB를 넘어 버림` }); }
    for (const p of parts) { const x = p.replace(/\r$/, ''); if (x.trim()) push(x); }
  });
  child.stderr?.on('data', (d) => { tail = (tail + String(d)).slice(-TAIL); });
  child.on('error', (e) => { spawnErr = e; push({ end: true }); });
  child.on('close', (code, sig) => {
    if (carry.trim()) push(carry.replace(/\r$/, ''));
    carry = '';
    push({ end: true, code, sig });
  });
  // stdin: 넘길 글을 쓰고 곧바로 닫는다. 넘길 글이 없어도 닫는다 (agy 멈춤 버그 대응)
  try {
    if (stdin != null) child.stdin?.write(stdin, 'utf8');
    child.stdin?.end?.();
  } catch { /* 이미 끝난 자식 */ }
  if (typeof child.pid === 'number') { try { onSpawn(child.pid); } catch { /* 측정용일 뿐 */ } }

  const stopAll = (why) => { if (!done) { timedOut = timedOut ?? why; killTree(child, platform); } };
  const onAbort = () => { aborted = true; killTree(child, platform); };
  if (signal?.aborted) onAbort();
  else signal?.addEventListener?.('abort', onAbort, { once: true });
  const watch = setInterval(() => {
    const t = now();
    if (!lastLine && t - t0 > firstMs) stopAll('first');
    else if (lastLine && t - Math.max(lastLine, alive() || 0) > idleMs) stopAll('idle');
  }, Math.max(20, Math.min(1000, Math.floor(Math.min(firstMs, idleMs) / 4))));
  watch.unref?.();

  try {
    for (;;) {
      if (!queue.length) await new Promise((r) => { wake = r; });
      const x = queue.shift();
      if (typeof x === 'string') { yield x; continue; }
      if (x.warn) { yield { warn: x.warn }; continue; }
      if (x.end) {
        done = true;
        if (spawnErr) {
          const e = new Error(spawnErr.code === 'ENOENT' ? `실행 파일을 찾지 못함: ${file}` : spawnErr.message);
          e.code = spawnErr.code;
          throw e;
        }
        yield { exit: x.code ?? null, signal: x.sig ?? null, stderrTail: tail, timedOut, aborted, ms: now() - t0 };
        return;
      }
    }
  } finally {
    clearInterval(watch);
    signal?.removeEventListener?.('abort', onAbort);
    if (!done) killTree(child, platform);
  }
}

// 한 줄 요약 (오류 문구에 붙일 때 120자)
export const clip = (s, n = 120) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// 로그인 창: 새 콘솔 창으로 띄우기만 한다 (입출력을 읽지 않는다). 10분 중복 방지
export function createLoginWindow({ spawnFn = nodeSpawn, now = () => Date.now(), onFree = () => {} }) {
  let at = 0;
  return {
    open(file, args) {
      if (!file) throw new StoreError('실행 파일을 못 찾았어요', 409);
      if (at && now() - at < 10 * 60_000) throw new StoreError('로그인 창이 이미 열려 있어요', 409);
      const l = launchArgs(file, args);
      const child = spawnFn(l.file, l.args, { detached: true, stdio: 'ignore', windowsHide: false, ...(l.verbatim ? { windowsVerbatimArguments: true } : {}) });
      at = now();
      const free = () => { at = 0; onFree(); };
      child?.on?.('exit', free);
      child?.on?.('error', free);
      child?.unref?.();
      onFree();
      return { started: true };
    },
    busy: () => !!at && now() - at < 10 * 60_000,
  };
}

// stdin을 닫은 채(NUL) 띄워 출력을 모은다 — agy처럼 stdin을 기다리다 멈추는 CLI용. 모양은 execFileP와 같다
export const execClosed = (file, args, { timeout = 8000, cwd, env } = {}) => new Promise((resolve) => {
  const l = launchArgs(file, args);
  let out = '', err = '', killed = false;
  let child;
  try { child = nodeSpawn(l.file, l.args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...(l.verbatim ? { windowsVerbatimArguments: true } : {}) }); } catch (e) { resolve({ code: -1, stdout: '', stderr: '', error: e.message, enoent: e.code === 'ENOENT' }); return; }
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => { out = (out + d).slice(-256 * 1024); });
  child.stderr.on('data', (d) => { err = (err + d).slice(-TAIL); });
  const t = setTimeout(() => { killed = true; killTree(child); }, timeout);
  child.on('error', (e) => { clearTimeout(t); resolve({ code: -1, stdout: out, stderr: err, error: e.message, enoent: e.code === 'ENOENT' }); });
  child.on('close', (code) => { clearTimeout(t); resolve({ code: killed ? -1 : code, stdout: out, stderr: err, error: killed ? 'timed out' : null, enoent: false }); });
});
