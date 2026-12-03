// Antigravity 엔진 (agy CLI): `agy -p … --output-format stream-json` 을 작업별 실행 폴더에서 돌린다.
//   실측(docs/멀티엔진/2_실측.md 3장):
//   - 실행 폴더의 .agents/mcp_config.json·AGENTS.md가 -p 모드에서 읽히고, --add-dir 폴더에 쓰기가 된다 → 설계 기본안(대안 B 안 씀)
//   - MCP 도구는 headless에서 거절된다 → --settings로 이 세션에만 mcp(brain/*) 허용 (사용자 settings.json은 안 건드림)
//   - 출력 키는 `event`: init · step_update(text_delta 조각, tool 단계) · result
//   사용자의 작업 폴더·~/.gemini에는 아무것도 쓰지 않는다. 자격 증명 파일은 보지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import { execClosed, spawnLines, createLoginWindow, clip } from './cli.mjs';
import { MODEL_RULES, modelOk, CLI_DEFAULT } from './models.mjs';

export const MODE = { read: 'plan', workspace: 'accept-edits', full: 'auto' };
export const MIN_VERSION = '1.1.1';
export const LONG_PROMPT = 6000;
const SETTINGS = JSON.stringify({ permissions: { allow: ['mcp(brain/*)'] } });
const AUTH_RE = /authentication required|not signed in|sign in to|please log ?in|unauthenticated/i;
const INSTALL_URL = 'https://antigravity.google/docs/cli';

// agy 도구 이름 → Claude 도구 이름 (화면의 한국어 문구를 그대로 쓰려고). 모르는 이름은 그대로
export const TOOL_NAMES = {
  write_file: 'Write', write_to_file: 'Write',
  replace_file_content: 'Edit', multi_replace_file_content: 'Edit', sed_file: 'Edit',
  read_file: 'Read', view_file: 'Read',
  run_command: 'Bash', grep_search: 'Grep', find_by_name: 'Glob', list_dir: 'Glob',
  search_web: 'WebSearch', read_url_content: 'WebFetch', notebook_edit: 'NotebookEdit',
};
const WRITES = new Set(['Write', 'Edit', 'NotebookEdit']);

export function versionLess(a, b) {
  const p = (v) => String(v ?? '').split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

// `agy models` 출력: 줄마다 "id<TAB>이름"
export function parseModels(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^([a-z0-9][a-z0-9._:/-]{1,80})\t+(.+)$/.exec(line.trim());
    if (m && modelOk('agy', m[1])) out.push({ id: m[1], label: m[2].trim() });
  }
  return out;
}

export function agyArgs({ prompt, access = 'workspace', effort = null, workdir = null, model = null, resume = null, readOnly = false, addDirs = [] }) {
  const a = ['-p', prompt, '--output-format', 'stream-json', '--mode', readOnly ? 'plan' : (MODE[access] ?? MODE.workspace)];
  if (effort) a.push('--effort', effort);
  for (const d of [workdir, ...addDirs].filter(Boolean)) a.push('--add-dir', d);
  a.push('--settings', SETTINGS);
  if (model) a.push('--model', model);
  if (resume) a.push('--conversation', resume);
  return a;
}

export function createAgyParser() {
  const st = { session: null, buf: new Map(), seenTool: new Set(), lastText: '', tokens: null, usage: null, ok: false, gotResult: false, turns: 0, denied: 0, authError: false };
  function feed(j) {
    if (!j || typeof j !== 'object') return [];
    const ev = j.event ?? j.type;
    if (ev === 'init') {
      st.session = j.conversation_id ?? j.init?.conversation_id ?? null;
      return st.session ? [{ type: 'session', id: st.session }] : [];
    }
    if (ev === 'step_update') {
      const s = j.step_update ?? {};
      const k = s.step_index;
      if (s.step_type === 'agent_response') {
        if (s.text_delta) st.buf.set(k, (st.buf.get(k) ?? '') + s.text_delta);
        if (s.state === 'DONE') {
          const t = String(st.buf.get(k) ?? '').trim();
          st.buf.delete(k);
          if (t) { st.lastText = t; return [{ type: 'text', text: t }]; }
        }
        return [{ type: 'signal' }];
      }
      if (s.step_type === 'tool') {
        if (s.state === 'ACTIVE' && !st.seenTool.has(k)) {
          st.seenTool.add(k);
          const info = s.tool_info ?? {};
          const raw = s.tool_name ?? info.name ?? '?';
          const p = info.parameters ?? {};
          if (raw === 'call_mcp_tool') return [{ type: 'tool', name: `mcp__${p.ServerName ?? 'brain'}__${p.ToolName ?? '?'}`, input: p.Arguments ?? {} }];
          const name = TOOL_NAMES[raw] ?? raw;
          const file = p.Path ?? p.TargetFile ?? p.AbsolutePath ?? p.FilePath ?? null;
          const input = name === 'Bash' ? { command: p.CommandLine ?? p.Command ?? '' } : file ? { file_path: file } : p;
          return [{ type: 'tool', name, input, ...(WRITES.has(name) && file ? { paths: [file] } : {}) }];
        }
        return [{ type: 'signal' }];
      }
      return [{ type: 'signal' }];
    }
    if (ev === 'result') {
      const r = j.result ?? {};
      st.gotResult = true;
      st.ok = String(r.status ?? '').toUpperCase() === 'SUCCESS';
      st.turns = r.num_turns ?? 0;
      st.denied = Array.isArray(r.denied_actions) ? r.denied_actions.length : 0;
      const u = r.usage;
      if (u) { st.usage = { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_tokens ?? 0 }; st.tokens = u.total_tokens ?? (st.usage.input + st.usage.output); }
      const t = String(r.response ?? '').trim();
      if (t && t !== st.lastText) { st.lastText = t; return [{ type: 'text', text: t }]; }
      return [];
    }
    if (ev === 'error' || j.error) {
      const m = String(j.message ?? j.error?.message ?? j.error ?? '오류');
      if (AUTH_RE.test(m)) { st.authError = true; return [{ type: 'error', message: clip(m), login: true }]; }
      return [{ type: 'signal' }];
    }
    return [];
  }
  function line(text) {   // JSON이 아닌 줄 (안내 글)
    if (AUTH_RE.test(text) && !st.authError) { st.authError = true; return [{ type: 'error', message: 'Antigravity 로그인이 필요함', login: true }]; }
    return [];
  }
  function finish({ exit = null, stderrTail = '', timedOut = null, aborted = false, ms = 0 } = {}) {
    const out = [];
    if (timedOut) out.push({ type: 'error', message: `Antigravity가 응답 없이 멈춰 끝냄 (${Math.round(ms / 1000)}초)` });
    else if (!st.authError && AUTH_RE.test(stderrTail)) out.push({ type: 'error', message: 'Antigravity 로그인이 필요함', login: true });
    else if (!aborted && exit !== 0 && !st.gotResult) {
      const why = stderrTail.split('\n').map((s) => s.trim()).filter(Boolean).at(-1) || `끝 코드 ${exit}`;
      out.push({ type: 'error', message: clip(why) });
    }
    const ok = st.ok && exit === 0 && !timedOut;
    out.push({ type: 'result', ok, subtype: ok ? 'success' : (timedOut ? 'timeout' : 'error'), ms, turns: st.turns, cost: null, tokens: st.tokens, usage: st.usage, text: st.lastText, denied: st.denied });
    return out;
  }
  return { feed, line, finish, state: st };
}

// 실행 폴더 쓰기: .agents/mcp_config.json(이번 실행의 brain MCP) · AGENTS.md(규칙 글) · 지시.md(긴 지시)
export function writeRunDir(runDir, { mcp = null, system = null }) {
  fs.mkdirSync(path.join(runDir, '.agents'), { recursive: true });
  const servers = mcp ? { brain: { command: mcp.command, args: mcp.args ?? [], env: { ...(mcp.env ?? {}) } } } : {};
  fs.writeFileSync(path.join(runDir, '.agents', 'mcp_config.json'), `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`);
  if (system != null) fs.writeFileSync(path.join(runDir, 'AGENTS.md'), String(system));
}
// 실행이 끝나면 토큰 칸을 비운 내용으로 다시 쓴다 (지우지 않는다)
export function clearRunToken(runDir) {
  const f = path.join(runDir, '.agents', 'mcp_config.json');
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const s of Object.values(j.mcpServers ?? {})) if (s?.env && 'BRAIN_TOKEN' in s.env) s.env.BRAIN_TOKEN = '';
    fs.writeFileSync(f, `${JSON.stringify(j, null, 2)}\n`);
  } catch { /* 없으면 그만 */ }
}
// 프롬프트: 짧으면 그대로(-p), 길면 지시.md에 쓰고 읽게 한다
export function agyPrompt(runDir, text, workdir) {
  const head = workdir ? `작업 폴더는 ${workdir} 이다. 파일 경로는 모두 절대 경로로 쓴다.\n\n` : '';
  const full = `${head}${text}`;
  if (full.length <= LONG_PROMPT) return full;
  fs.writeFileSync(path.join(runDir, '지시.md'), String(text));
  return `이 폴더의 지시.md를 읽고 그대로 수행한다.${workdir ? ` 작업 폴더는 ${workdir} 이다.` : ''}`;
}

export function createAgyEngine({
  env = process.env, exec = execClosed, spawnFn = nodeSpawn, platform = process.platform, now = () => Date.now(), tmpDir = os.tmpdir(),
  verifiedAt = () => null,
} = {}) {
  let exeCache = null, verCache = null, statusCache = null, modelCache = null;
  const loginWin = createLoginWindow({ spawnFn, now, onFree: () => { statusCache = null; } });
  const call = (file, args, timeout) => Promise.resolve().then(() => exec(file, args, { timeout, windowsHide: true })).catch((e) => ({ code: -1, stdout: '', stderr: '', error: e.message }));

  async function findExe({ fresh = false } = {}) {
    if (!fresh && exeCache && now() - exeCache.at < 60_000) return exeCache.value;
    let value = null;
    if (env.BRAIN_AGY_EXE) value = { path: env.BRAIN_AGY_EXE, source: 'env' };
    else {
      const r = await call(platform === 'win32' ? 'where.exe' : 'which', ['agy'], 4000);
      const p = r.code === 0 ? String(r.stdout).split(/\r?\n/).map((s) => s.trim()).find(Boolean) : null;
      if (p) value = { path: p, source: 'path' };
      else if (platform === 'win32') {
        const a = path.join(env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe');
        if (fs.existsSync(a)) value = { path: a, source: 'app' };
      }
    }
    exeCache = { at: now(), value };
    return value;
  }
  const forget = () => { exeCache = null; verCache = null; statusCache = null; modelCache = null; };

  async function detect({ fresh = false } = {}) {
    const exe = await findExe({ fresh });
    if (!exe) return { installed: false, path: null, version: null, source: null, error: null };
    if (fresh || !verCache || verCache.path !== exe.path || now() - verCache.at >= 60_000) {
      const r = await call(exe.path, ['--version'], 4000);
      if (r.enoent) { forget(); return { installed: false, path: null, version: null, source: null, error: null }; }
      const m = /(\d+\.\d+\.\d+[^\s]*)/.exec(`${r.stdout ?? ''}\n${r.stderr ?? ''}`);
      verCache = { at: now(), path: exe.path, version: m ? m[1] : null };
    }
    const v = verCache.version;
    return { installed: true, path: exe.path, version: v, source: exe.source, error: v && versionLess(v, MIN_VERSION) ? `${MIN_VERSION} 이상으로 올려 주세요 (출력 멈춤 버그)` : null };
  }

  // 로그인 판별: `agy models` (상태 명령이 없다). 0 + 목록 → true, 인증 낱말 → false, 그 밖 → null(확인 안 됨)
  async function status({ fresh = false } = {}) {
    if (!fresh && statusCache && now() - statusCache.at < 5000) return statusCache.value;
    const exe = await findExe();
    let value;
    if (!exe) value = { loggedIn: false, method: null, error: null };
    else {
      const r = await call(exe.path, ['models'], 8000);
      const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
      const list = parseModels(r.stdout);
      if (AUTH_RE.test(out) || /\blog ?in\b/i.test(out) && r.code !== 0) value = { loggedIn: false, method: null, error: null };
      else if (r.code === 0 && list.length) { value = { loggedIn: true, method: 'Google', error: null }; modelCache = { at: now(), list }; }
      else value = { loggedIn: null, method: null, error: r.error && /timed out/i.test(r.error) ? '확인이 오래 걸려요' : null };
    }
    const v = verifiedAt();
    statusCache = { at: now(), value: { ...value, verifiedAt: v } };
    return statusCache.value;
  }

  async function models() {
    if (!modelCache || now() - modelCache.at >= 10 * 60_000) {
      const exe = await findExe();
      const r = exe ? await call(exe.path, ['models'], 8000) : { code: -1, stdout: '' };
      modelCache = { at: now(), list: r.code === 0 ? parseModels(r.stdout) : [] };
    }
    return [CLI_DEFAULT, ...modelCache.list];
  }

  async function* run(opts) {
    const { taskId, prompt, cwd: workdir, model, effort, resume, system, access = 'workspace', mcp, runDir, signal, onSpawn, alive, addDirs = [] } = opts;
    const exe = await findExe();
    if (!exe) { yield { type: 'error', message: 'Antigravity를 이 PC에서 찾지 못함 — AI 연결에서 확인' }; return; }
    writeRunDir(runDir, { mcp, system: resume ? null : system });
    const parser = createAgyParser();
    const args = agyArgs({ prompt: agyPrompt(runDir, prompt, resume ? null : workdir), access, effort, workdir, model, resume, addDirs });
    try {
      for await (const x of spawnLines({ file: exe.path, args, cwd: runDir, env: { ...env, BRAIN_TASK: taskId ?? '' }, stdin: null, signal, spawnFn, onSpawn, alive, platform, now })) {
        if (typeof x === 'string') {
          let j = null; try { j = JSON.parse(x); } catch { j = null; }
          for (const ev of j ? parser.feed(j) : parser.line(x)) yield ev;
        } else if (x.warn) yield { type: 'signal' };
        else if ('exit' in x) for (const ev of parser.finish(x)) yield ev;
      }
    } catch (e) {
      if (e.code === 'ENOENT') forget();
      yield { type: 'error', message: e.message };
    } finally { clearRunToken(runDir); }
  }

  async function once({ prompt, system, model = null, addDirs = [], ms = 45_000, signal: outer } = {}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    outer?.addEventListener?.('abort', () => ac.abort(), { once: true });
    const t0 = now();
    let text = '', error = null, tokens = null;
    try {
      const exe = await findExe();
      if (!exe) return { text: '', error: 'Antigravity를 이 PC에서 찾지 못함', ms: 0, cost: null, tokens: null };
      // 빈 폴더 하나 (읽을 곳은 --add-dir). 사용자 폴더에는 아무것도 쓰지 않는다
      fs.mkdirSync(path.join(tmpDir, 'brain-agy-once'), { recursive: true });
      const dir = fs.mkdtempSync(path.join(tmpDir, 'brain-agy-once', 'r-'));
      writeRunDir(dir, { mcp: null, system: system ?? null });
      const parser = createAgyParser();
      const args = agyArgs({ prompt: agyPrompt(dir, prompt, null), readOnly: true, model, addDirs });
      for await (const x of spawnLines({ file: exe.path, args, cwd: dir, env, signal: ac.signal, spawnFn, platform, now, firstMs: ms, idleMs: ms })) {
        let evs;
        if (typeof x === 'string') { let j = null; try { j = JSON.parse(x); } catch { j = null; } evs = j ? parser.feed(j) : parser.line(x); }
        else if ('exit' in x) evs = parser.finish(x);
        else continue;
        for (const ev of evs) {
          if (ev.type === 'text') text = ev.text;
          if (ev.type === 'error' && !error) error = ev.message;
          if (ev.type === 'result') tokens = ev.tokens;
        }
      }
    } catch (e) { error = e.message; } finally { clearTimeout(timer); }
    if (ac.signal.aborted && !text) error = `${Math.round(ms / 1000)}초 안에 답이 없었어요`;
    return { text, error: text ? null : error, ms: now() - t0, cost: null, tokens };
  }

  return {
    id: 'agy', label: 'Antigravity', maker: 'Google', kind: 'cli',
    caps: { permissionCard: false, vaultGuard: 'after', outsideHooks: false, cost: false, tokens: true, resume: true, effort: true },
    detect, status,
    async loginCommand() { const exe = await findExe(); return { file: exe?.path ?? null, args: [], manual: 'agy' }; },
    installHint: () => ({ text: 'Antigravity와 agy CLI를 설치하면 여기서 찾아요', url: INSTALL_URL }),
    async login() { const exe = await findExe(); if (!exe) throw Object.assign(new Error('Antigravity를 찾지 못했어요 — 먼저 설치해 주세요'), { status: 409 }); statusCache = null; return loginWin.open(exe.path, []); },
    models,
    modelOk: (id) => modelOk('agy', id),
    rule: MODEL_RULES.agy,
    run, once,
    clearCache: forget,
    notes: () => ['대화 보기는 두뇌가 띄운 세션만 · 바깥 Antigravity 세션은 기록하지 않아요'],
  };
}
