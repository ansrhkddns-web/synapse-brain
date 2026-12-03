// Codex 엔진 (OpenAI Codex CLI): `codex exec --json` 를 띄워 JSONL을 공통 이벤트로 바꾼다.
//   실측(docs/멀티엔진/2_실측.md 2장)에서 정한 것:
//   - MCP 도구는 approval_policy="never"만으로는 거절된다 → mcp_servers.brain.default_tools_approval_mode="approve"
//   - exec resume는 -C·-s를 받지 않는다 → spawn cwd = 작업 폴더, -c sandbox_mode="…"
//   - item.type "error"는 사용자 config 경고 같은 비치명 알림이다 (turn.failed·로그인 오류만 오류)
//   - 실행 파일은 %LOCALAPPDATA%\OpenAI\Codex\bin\<해시>\codex.exe 가운데 실제로 파일이 있는 가장 새 폴더
//   자격 증명 파일은 열지 않는다. 로그인은 `codex login status` 끝 코드와 ChatGPT·API key 두 낱말만 본다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import { execFileP, spawnLines, createLoginWindow, clip } from './cli.mjs';
import { MODEL_RULES, modelOk, CLI_DEFAULT } from './models.mjs';

// 고정 후보 (이 PC 코덱스 스킬이 쓰는 이름 — 기본 gpt-6.1-sol, 「코덱스 아스트라」 gpt-6-astra)
export const CODEX_MODELS = [
  { id: 'gpt-6.1-sol', label: 'gpt-6.1-sol' },
  { id: 'gpt-6-astra', label: 'gpt-6-astra — 아스트라' },
];
export const SANDBOX = { read: 'read-only', workspace: 'workspace-write', full: 'danger-full-access' };
const LOGIN_RE = /not logged in|login required|401|unauthorized/i;
const INSTALL_URL = 'https://developers.openai.com/codex/cli';

const fwd = (p) => String(p ?? '').replace(/\\/g, '/');
const toml = (s) => JSON.stringify(String(s));   // TOML 기본 문자열 (경로는 / 로 바꿔 넣어 \ 깨짐이 없다)

// 실행 인자. resume가 있으면 exec resume <id> (−C·−s 없음 — 실측)
export function codexArgs({ resume = null, cwd, access = 'workspace', effort = null, model = null, mcp = null, readOnly = false }) {
  const sandbox = readOnly ? 'read-only' : (SANDBOX[access] ?? SANDBOX.workspace);
  const a = resume ? ['exec', 'resume', resume, '--json', '--skip-git-repo-check'] : ['exec', '--json', '--skip-git-repo-check'];
  if (!resume) a.push('-C', fwd(cwd), '-s', sandbox);
  else a.push('-c', `sandbox_mode=${toml(sandbox)}`);
  a.push('-c', 'approval_policy="never"');
  if (effort) a.push('-c', `model_reasoning_effort=${toml(effort)}`);
  if (mcp) {
    a.push(
      '-c', `mcp_servers.brain.command=${toml(fwd(mcp.command))}`,
      '-c', `mcp_servers.brain.args=[${(mcp.args ?? []).map((x) => toml(fwd(x))).join(',')}]`,
      '-c', 'mcp_servers.brain.env_vars=["BRAIN_URL","BRAIN_TASK","BRAIN_TOKEN"]',
      '-c', 'mcp_servers.brain.startup_timeout_sec=20',
      '-c', 'mcp_servers.brain.default_tools_approval_mode="approve"',
    );
  }
  if (model) a.push('-m', model);
  a.push('-');
  return a;
}

// JSONL 한 줄씩 → 공통 이벤트. 모르는 이벤트는 버린다(던지지 않는다)
export function createCodexParser() {
  const seen = new Set();
  const st = { turns: 0, input: 0, cached: 0, output: 0, failed: null, lastError: null, lastText: '', session: null };
  const tool = (it) => {
    if (seen.has(it.id)) return [];
    seen.add(it.id);
    switch (it.type) {
      case 'command_execution': return [{ type: 'tool', name: 'Bash', input: { command: it.command ?? '' } }];
      case 'mcp_tool_call': return [{ type: 'tool', name: `mcp__${it.server ?? 'brain'}__${it.tool ?? '?'}`, input: it.arguments ?? {} }];
      case 'web_search': return [{ type: 'tool', name: 'WebSearch', input: { query: it.query ?? '' } }];
      case 'todo_list': return [{ type: 'tool', name: 'TodoWrite', input: {} }];
      case 'file_change': {
        const paths = (it.changes ?? []).map((c) => c?.path).filter(Boolean);
        return [{ type: 'tool', name: 'Edit', input: { file_path: paths[0] ?? '' }, paths }];
      }
      default: seen.delete(it.id); return [];
    }
  };
  function feed(j) {
    if (!j || typeof j !== 'object') return [];
    switch (j.type) {
      case 'thread.started': st.session = j.thread_id ?? null; return st.session ? [{ type: 'session', id: st.session }] : [];
      case 'item.started': return j.item?.type === 'file_change' ? [{ type: 'signal' }] : [...tool(j.item ?? {}), { type: 'signal' }];
      case 'item.updated': return [{ type: 'signal' }];
      case 'item.completed': {
        const it = j.item ?? {};
        if (it.type === 'agent_message') {
          const t = String(it.text ?? '').trim();
          if (!t) return [];
          st.lastText = t;
          return [{ type: 'text', text: t }];
        }
        if (it.type === 'error') return [{ type: 'signal' }];   // 비치명 알림 (설정 경고 등)
        return [...tool(it), { type: 'signal' }];
      }
      case 'turn.completed': {
        const u = j.usage ?? {};
        st.turns += 1; st.input += u.input_tokens ?? 0; st.cached += u.cached_input_tokens ?? 0; st.output += u.output_tokens ?? 0;
        return [{ type: 'signal' }];
      }
      case 'turn.failed': {
        const m = String(j.error?.message ?? '턴 실패');
        st.failed = m;
        return [{ type: 'error', message: clip(m), login: LOGIN_RE.test(m) }];
      }
      case 'error': {
        const m = String(j.message ?? '오류');
        st.lastError = m;
        return LOGIN_RE.test(m) ? [{ type: 'error', message: clip(m), login: true }] : [{ type: 'signal' }];
      }
      default: return [];
    }
  }
  // 프로세스가 끝났을 때: 실패면 error, 늘 result 하나
  function finish({ exit = null, stderrTail = '', timedOut = null, aborted = false, ms = 0 } = {}) {
    const out = [];
    if (timedOut) out.push({ type: 'error', message: `Codex가 응답 없이 멈춰 끝냄 (${Math.round(ms / 1000)}초)` });
    else if (!aborted && exit !== 0 && !st.failed) {
      const why = st.lastError || stderrTail.split('\n').map((s) => s.trim()).filter(Boolean).at(-1) || `끝 코드 ${exit}`;
      out.push({ type: 'error', message: clip(why), login: LOGIN_RE.test(`${st.lastError ?? ''}\n${stderrTail}`) });
    }
    const ok = exit === 0 && !st.failed && !timedOut;
    out.push({ type: 'result', ok, subtype: ok ? 'success' : (timedOut ? 'timeout' : 'error'), ms, turns: st.turns, cost: null,
      tokens: st.input + st.output, usage: { input: st.input, cacheRead: st.cached, output: st.output }, text: st.lastText });
    return out;
  }
  return { feed, finish, state: st };
}

export function createCodexEngine({
  env = process.env, exec = execFileP, spawnFn = nodeSpawn, platform = process.platform, now = () => Date.now(), onOnceThread = () => {},
} = {}) {
  let exeCache = null;      // { at, value: { path, source } | null } 60초
  let verCache = null;      // { at, path, version } 60초
  let statusCache = null;   // { at, value } 5초
  const loginWin = createLoginWindow({ spawnFn, now, onFree: () => { statusCache = null; } });

  async function where(name) {
    const r = await Promise.resolve().then(() => exec(platform === 'win32' ? 'where.exe' : 'which', [name], { timeout: 4000, windowsHide: true })).catch(() => ({ code: -1, stdout: '' }));
    if (r.code !== 0) return [];
    return String(r.stdout).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }
  // 코덱스 앱 내장: 해시 폴더 가운데 codex.exe가 실제로 있는 것, 폴더 수정 시각이 가장 새것 (같으면 exe 시각)
  function appExe() {
    if (platform === 'win32') {
      const base = path.join(env.LOCALAPPDATA || '', 'OpenAI', 'Codex', 'bin');
      let dirs = [];
      try { dirs = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(base, d.name)); } catch { return null; }
      const hits = dirs.map((d) => {
        const exe = path.join(d, 'codex.exe');
        try { return { exe, dir: fs.statSync(d).mtimeMs, file: fs.statSync(exe).mtimeMs }; } catch { return null; }
      }).filter(Boolean).sort((a, b) => (b.dir - a.dir) || (b.file - a.file));
      return hits[0]?.exe ?? null;
    }
    if (platform === 'darwin') { const p = '/Applications/Codex.app/Contents/Resources/codex'; return fs.existsSync(p) ? p : null; }
    return null;
  }
  async function findExe({ fresh = false } = {}) {
    if (!fresh && exeCache && now() - exeCache.at < 60_000) return exeCache.value;
    let value = null;
    if (env.BRAIN_CODEX_EXE) value = { path: env.BRAIN_CODEX_EXE, source: 'env' };
    else {
      const p = (await where('codex'))[0];
      if (p) value = { path: p, source: 'path' };
      else { const a = appExe(); if (a) value = { path: a, source: 'app' }; }
    }
    exeCache = { at: now(), value };
    return value;
  }
  const forget = () => { exeCache = null; verCache = null; statusCache = null; };

  async function detect({ fresh = false } = {}) {
    const exe = await findExe({ fresh });
    if (!exe) return { installed: false, path: null, version: null, source: null, error: null };
    if (fresh || !verCache || verCache.path !== exe.path || now() - verCache.at >= 60_000) {
      const r = await Promise.resolve().then(() => exec(exe.path, ['--version'], { timeout: 4000, windowsHide: true })).catch((e) => ({ code: -1, stdout: '', error: e.message }));
      const m = /(\d+\.\d+\.\d+[^\s]*)/.exec(`${r.stdout ?? ''}`);
      verCache = { at: now(), path: exe.path, version: m ? m[1] : null, ok: r.code === 0, enoent: r.enoent };
      if (r.enoent) { forget(); return { installed: false, path: null, version: null, source: null, error: null }; }
    }
    return { installed: true, path: exe.path, version: verCache.version, source: exe.source, error: verCache.ok ? null : '버전을 읽지 못함' };
  }

  async function status({ fresh = false } = {}) {
    if (!fresh && statusCache && now() - statusCache.at < 5000) return statusCache.value;
    const exe = await findExe();
    let value;
    if (!exe) value = { loggedIn: false, method: null, error: null };
    else {
      const r = await Promise.resolve().then(() => exec(exe.path, ['login', 'status'], { timeout: 8000, windowsHide: true })).catch((e) => ({ code: -1, stdout: '', stderr: '', error: e.message }));
      const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
      const method = /ChatGPT/.test(out) ? 'ChatGPT' : /API key/i.test(out) ? 'API key' : null;
      if (r.error && /timed? ?out|ETIMEDOUT|killed/i.test(r.error)) value = { loggedIn: null, method: null, error: '로그인 확인이 오래 걸려요' };
      else value = { loggedIn: r.code === 0, method: r.code === 0 ? method : null, error: null };
    }
    statusCache = { at: now(), value };
    return value;
  }

  async function* run(opts) {
    const { taskId, prompt, cwd, model, effort, resume, system, access = 'workspace', mcp, signal, onSpawn, alive } = opts;
    for (let attempt = 0; attempt < 2; attempt++) {
      const exe = await findExe();
      if (!exe) { yield { type: 'error', message: 'Codex를 이 PC에서 찾지 못함 — AI 연결에서 확인' }; return; }
      const parser = createCodexParser();
      const args = codexArgs({ resume, cwd, access, effort, model, mcp });
      // 새 세션: 규칙 글 + 지시. 이어 하기: 메시지만 (규칙 글은 세션에 이미 있다)
      const stdin = resume ? `brain 서버의 도구 규칙은 그대로다.\n\n${prompt}` : `${system ? `${system}\n\n---\n\n` : ''}${prompt}`;
      const childEnv = { ...env, ...(mcp?.env ?? {}), BRAIN_TASK: taskId ?? mcp?.env?.BRAIN_TASK ?? '' };
      try {
        for await (const x of spawnLines({ file: exe.path, args, cwd, env: childEnv, stdin, signal, spawnFn, onSpawn, alive, platform, now })) {
          if (typeof x === 'string') {
            let j; try { j = JSON.parse(x); } catch { continue; }
            for (const ev of parser.feed(j)) yield ev;
          } else if (x.warn) yield { type: 'signal' };
          else if ('exit' in x) { for (const ev of parser.finish(x)) yield ev; }
        }
        return;
      } catch (e) {
        if (e.code === 'ENOENT' && attempt === 0) { forget(); continue; }   // 앱이 갱신돼 해시 폴더가 바뀜 → 한 번 더 찾는다
        yield { type: 'error', message: e.message };
        return;
      }
    }
  }

  // 도구 없이(읽기만) 한 번 → { text, error, ms, cost, tokens }
  async function once({ prompt, system, model = null, cwd, ms = 45_000, signal: outer } = {}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    outer?.addEventListener?.('abort', () => ac.abort(), { once: true });
    const t0 = now();
    let text = '', error = null, tokens = null;
    try {
      const exe = await findExe();
      if (!exe) return { text: '', error: 'Codex를 이 PC에서 찾지 못함', ms: 0, cost: null, tokens: null };
      const parser = createCodexParser();
      const args = codexArgs({ cwd, model, readOnly: true });
      const stdin = `${system ? `${system}\n\n---\n\n` : ''}${prompt}`;
      for await (const x of spawnLines({ file: exe.path, args, cwd, env, stdin, signal: ac.signal, spawnFn, platform, now, firstMs: ms, idleMs: ms })) {
        if (typeof x !== 'string') { if ('exit' in x) for (const ev of parser.finish(x)) { if (ev.type === 'error' && !error) error = ev.message; if (ev.type === 'result') tokens = ev.tokens; } continue; }
        let j; try { j = JSON.parse(x); } catch { continue; }
        for (const ev of parser.feed(j)) {
          if (ev.type === 'session') { try { onOnceThread(ev.id); } catch { /* 기록 실패는 무시 */ } }
          if (ev.type === 'text') text = ev.text;
          if (ev.type === 'error' && !error) error = ev.message;
        }
      }
    } catch (e) { error = e.message; } finally { clearTimeout(timer); }
    if (ac.signal.aborted && !text) error = `${Math.round(ms / 1000)}초 안에 답이 없었어요`;
    return { text, error: text ? null : error, ms: now() - t0, cost: null, tokens };
  }

  return {
    id: 'codex', label: 'Codex', maker: 'OpenAI', kind: 'cli',
    caps: { permissionCard: false, vaultGuard: 'after', outsideHooks: false, cost: false, tokens: true, resume: true, effort: true },
    detect, status,
    async loginCommand() {
      const exe = await findExe();
      return { file: exe?.path ?? null, args: ['login'], manual: exe ? `& "${exe.path}" login` : 'codex login' };
    },
    installHint: () => ({ text: 'Codex 앱이나 CLI를 설치하면 여기서 찾아요', url: INSTALL_URL }),
    async login() { const c = await this.loginCommand(); if (!c.file) throw Object.assign(new Error('Codex를 찾지 못했어요 — 먼저 설치해 주세요'), { status: 409 }); statusCache = null; return loginWin.open(c.file, c.args); },
    models: () => [CLI_DEFAULT, ...CODEX_MODELS],
    modelOk: (id) => modelOk('codex', id),
    rule: MODEL_RULES.codex,
    run, once,
    clearCache: forget,
    notes: () => ['Codex CLI의 비대화형 실행(codex exec)을 씁니다.', '윈도우에서는 「작업 폴더만」도 엔진이 막지 못할 수 있어요 — 실행 뒤 검사로 보호해요'],
  };
}
