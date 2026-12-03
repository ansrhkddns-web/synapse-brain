// 처음 세팅의 AI 연결: Claude 실행 파일 찾기·로그인 상태·로그인 창·시험 호출, 부서 구성 제안, 코덱스·도구 감지, 선택 기능 상태.
// 로그인은 창(auth login)을 띄우기만 한다 — 입출력을 읽지 않고, 토큰·코드·비밀번호를 받는 길이 없다.
// auth status에서는 loggedIn·authMethod·apiProvider만 꺼내고 나머지(메일·조직 등)는 버린다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import { StoreError } from './store.mjs';
import { NAME_BAD, PROTECTED, COLORS } from './setup.mjs';

const MODEL_RE = /^claude-[a-z0-9.-]{3,60}$/;
const SUGGEST_MODEL = 'claude-sonnet-5-5';
const NO_TOOLS = ['Bash', 'PowerShell', 'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'Task', 'TodoWrite'];

// 끝 코드가 0이 아니어도 거부하지 않는다: { code, stdout, stderr }
export const execFileP = (file, args, opts = {}) => new Promise((resolve) => {
  execFile(file, args, { encoding: 'utf8', windowsHide: true, ...opts }, (err, stdout, stderr) => {
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error: err && typeof err.code !== 'number' ? err.message : null });
  });
});

// 답 글에서 첫 { ~ 마지막 } 을 JSON으로
export function pickJson(text) {
  const s = String(text ?? '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

const line = (s, max = 160) => String(s ?? '').replace(/\s*\r?\n\s*/g, ' ').trim().slice(0, max);
const lines = (a, max = 8) => (Array.isArray(a) ? a : []).map((x) => line(x)).filter(Boolean).slice(0, max);
const cleanName = (s, max) => String(s ?? '').replace(new RegExp(NAME_BAD.source, 'g'), '').replace(/[.\s]+$/, '').trim().slice(0, max);

// 부서 구성 제안을 규칙대로 다듬는다 (부서 2~8개, 이름·줄 길이·목록 길이, 보호·기존 이름 빼기, 안 쓴 색)
export function refineSuggestion(raw, { existing = [], usedColors = [], workdirOf = () => '' } = {}) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.depts)) return { depts: [], note: '제안을 읽지 못했어요 — 다시 해 보거나 꾸러미에서 고르세요' };
  const taken = new Set([...existing, ...Object.keys(PROTECTED)]);
  const used = new Set(usedColors.map((c) => String(c).toLowerCase()));
  const free = () => { const c = COLORS.find((x) => !used.has(x)) ?? COLORS[used.size % COLORS.length]; used.add(c); return c; };
  const depts = [];
  for (const d of raw.depts) {
    if (depts.length >= 8) break;
    const name = cleanName(d?.name, 20);
    if (!name || taken.has(name)) continue;
    taken.add(name);
    const r = d.role && typeof d.role === 'object' ? d.role : {};
    const seenUnit = new Set();
    const units = (Array.isArray(d.units) ? d.units : []).map((u) => ({ name: cleanName(u?.name, 20), summary: line(u?.summary) }))
      .filter((u) => u.name && !seenUnit.has(u.name) && seenUnit.add(u.name)).slice(0, 8);
    depts.push({
      name, summary: line(d.summary), route: line(d.route), color: free(), model: null, workdir: workdirOf(name), match: [],
      role: { intro: line(r.intro), duties: lines(r.duties), steps: lines(r.steps), rules: lines(r.rules), report: line(r.report), extra: '' },
      units,
    });
  }
  return { depts, note: line(raw.note, 300) };
}

export const suggestPrompt = ({ existing = [], presetNames = [] }) => [
  '너는 SYNAPSE BRAIN(개인용 AI 관제실)의 부서 구성을 제안한다.',
  'SYNAPSE BRAIN에서 부서 하나는 AI 세션이 받는 역할 문서 하나다. 사용자가 일을 맡기면 비서실이 알맞은 부서로 보낸다.',
  '사용자가 적은 "하는 일"을 읽고, 그 일에 맞는 부서 3~7개를 제안한다.',
  '',
  '규칙',
  `- 이미 있는 부서는 제안하지 않는다: ${existing.join(', ')}`,
  `- 참고로 미리 준비된 부서 이름: ${presetNames.join(', ')}. 맞는 것이 있으면 같은 이름을 쓴다.`,
  '- 부서 이름은 한국어 2~8자, "~부" 또는 "~실"로 끝낸다. 특수 문자를 쓰지 않는다.',
  '- 부서끼리 맡는 일이 겹치지 않게 한다.',
  '- 바깥으로 나가는 일(보내기·게시·결제·제출·서명)은 "초안까지 만들고 사람이 한다"를 지킬 것에 넣는다.',
  '- 사용자가 적지 않은 사실(회사 이름, 숫자, 경로)을 지어내지 않는다.',
  '- 답은 아래 JSON 하나만. 설명·코드 울타리 없이.',
  '',
  '{"depts":[{"name":"","summary":"한 줄(40자 안쪽)","route":"비서실이 이 부서로 보낼 일(40자 안쪽)",',
  '"role":{"intro":"한 문장","duties":["3~5줄"],"steps":["3~5줄"],"rules":["2~4줄"],"report":"한 문장"},',
  '"units":[{"name":"","summary":""}]}],"note":"구성 이유 한두 문장"}',
].join('\n');

export function createSetupAi({
  appDir, home = os.homedir(), queryFn = sdkQuery, exec = execFileP, spawnFn = spawn, getModel = () => null,
  notifyStatus = () => ({}), kpiCount = () => 0, fetchFn = globalThis.fetch, platform = process.platform, now = () => Date.now(),
} = {}) {
  const busy = { test: false, suggest: false };
  let statusCache = null;   // { at, value } 5초
  let toolsCache = null;    // { at, value } 60초
  let loginAt = 0;          // 로그인 창이 떠 있는 동안 (exit 전, 10분까지)

  function claudeExe() {
    if (process.env.BRAIN_CLAUDE_EXE) return process.env.BRAIN_CLAUDE_EXE;
    const p = path.join(appDir, 'node_modules', '@anthropic-ai', `claude-agent-sdk-${process.platform}-${process.arch}`, process.platform === 'win32' ? 'claude.exe' : 'claude');
    return fs.existsSync(p) ? p : null;
  }

  async function claude() {
    if (statusCache && now() - statusCache.at < 5000) return statusCache.value;
    const exe = claudeExe();
    let value;
    if (!exe || !fs.existsSync(exe)) value = { found: false, loggedIn: false, authMethod: null, apiProvider: null, error: '실행 파일을 못 찾음' };
    else {
      let r;
      try { r = await exec(exe, ['auth', 'status'], { timeout: 15000, windowsHide: true }); } catch (e) { r = { code: -1, stdout: '', error: e.message }; }
      const j = pickJson(r?.stdout);
      value = j && typeof j === 'object'
        ? { found: true, loggedIn: j.loggedIn === true, authMethod: typeof j.authMethod === 'string' ? j.authMethod : null, apiProvider: typeof j.apiProvider === 'string' ? j.apiProvider : null, error: null }
        : { found: true, loggedIn: false, authMethod: null, apiProvider: null, error: '상태를 읽지 못함' };
    }
    statusCache = { at: now(), value };
    return value;
  }

  function login() {
    const exe = claudeExe();
    if (!exe || !fs.existsSync(exe)) throw new StoreError('실행 파일을 못 찾았어요 — 패키지 설치를 다시 해 주세요', 409);
    if (loginAt && now() - loginAt < 10 * 60_000) throw new StoreError('로그인 창이 이미 열려 있어요', 409);
    // Windows에서 detached면 자기 콘솔 창이 새로 뜬다. 브라우저 열기와 로그인은 그 창과 사람이 한다
    const child = spawnFn(exe, ['auth', 'login'], { detached: true, stdio: 'ignore', windowsHide: false });
    loginAt = now();
    const free = () => { loginAt = 0; statusCache = null; };
    child?.on?.('exit', free);
    child?.on?.('error', free);
    child?.unref?.();
    statusCache = null;
    return { started: true };
  }

  // 한 번 돌리고 글·비용·시간을 모은다
  async function once({ prompt, model, systemPrompt, ms }) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    let text = '', cost = 0, error = null;
    const t0 = Date.now();
    try {
      const it = queryFn({
        prompt,
        options: {
          cwd: os.tmpdir(), model, maxTurns: 1, allowedTools: [], disallowedTools: NO_TOOLS,
          canUseTool: async () => ({ behavior: 'deny', message: '도구를 쓰지 않는다' }),
          settingSources: [], systemPrompt, stderr: () => {}, abortController: ac,
        },
      });
      for await (const m of it) {
        if (m.type === 'assistant' && !m.parent_tool_use_id) {
          const t = (m.message?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
          if (t) text = t;
        } else if (m.type === 'result') {
          if (typeof m.result === 'string' && m.result.trim()) text = m.result.trim();
          cost = m.total_cost_usd ?? 0;
          if (m.is_error || (m.subtype && m.subtype !== 'success')) error = text || `실패 (${m.subtype ?? '오류'})`;
        }
      }
    } catch (e) {
      error = ac.signal.aborted ? `${Math.round(ms / 1000)}초 안에 답이 없었어요` : e.message;
    } finally { clearTimeout(timer); }
    return { text, cost, error, ms: Date.now() - t0 };
  }

  async function test(modelIn) {
    const model = String(modelIn || getModel() || 'claude-opus-5-5');
    if (!MODEL_RE.test(model)) throw new StoreError('모델 이름은 claude-로 시작하는 영문·숫자·점·빼기 3~60자');
    if (busy.test) throw new StoreError('시험 호출이 이미 도는 중이에요', 409);
    busy.test = true;
    try {
      const r = await once({ prompt: '한 문장으로 인사해 줘.', model, systemPrompt: '한국어 한 문장으로만 답한다.', ms: 45_000 });
      if (r.error) return { ok: false, error: String(r.error).slice(0, 300), model, ms: r.ms };
      return { ok: true, text: r.text.slice(0, 200), ms: r.ms, model, cost: r.cost };
    } finally { busy.test = false; }
  }

  const models = () => [
    { id: 'claude-opus-5-5', label: 'Opus — 깊게 생각하는 일', recommended: true },
    { id: 'claude-sonnet-5-5', label: 'Sonnet — 빠른 일' },
  ];

  async function suggest(aboutIn, { existing = [], presetNames = [], usedColors = [], workdirOf = () => '' } = {}) {
    const about = String(aboutIn ?? '').trim();
    if (about.length < 20 || about.length > 2000) throw new StoreError('하는 일은 20~2000자로 적어 주세요');
    if (!(await claude()).loggedIn) throw new StoreError('Claude에 로그인해야 제안을 받을 수 있어요', 409);
    if (busy.suggest) throw new StoreError('제안을 만드는 중이에요 — 끝나면 다시', 409);
    busy.suggest = true;
    try {
      // 보내는 것은 사람이 적은 하는 일과 부서 이름 목록뿐 (경로·파일 목록은 보내지 않는다)
      const r = await once({ prompt: `사용자가 하는 일:\n${about}`, model: SUGGEST_MODEL, systemPrompt: suggestPrompt({ existing, presetNames }), ms: 90_000 });
      if (r.error && !r.text) return { depts: [], note: `제안을 받지 못했어요 — ${String(r.error).slice(0, 120)}` };
      return refineSuggestion(pickJson(r.text), { existing, usedColors, workdirOf });
    } finally { busy.suggest = false; }
  }

  // ── 감지 ──
  const run = (file, args, timeout = 4000) => Promise.resolve().then(() => exec(file, args, { timeout, windowsHide: true })).catch((e) => ({ code: -1, stdout: '', stderr: e.message }));
  async function where(name) {
    const r = await run(platform === 'win32' ? 'where.exe' : 'which', [name]);
    if (r.code !== 0) return [];
    return r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }
  const firstLine = (r) => `${r.stdout || ''}\n${r.stderr || ''}`.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? null;
  async function ping(url) {
    if (!fetchFn) return false;
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 1500);
    try { const r = await fetchFn(url, { signal: ac.signal }); return r.ok; } catch { return false; } finally { clearTimeout(t); }
  }

  async function codex() {
    const sessions = fs.existsSync(path.join(home, '.codex', 'sessions'));
    const found = await where('codex');
    return { sessions, cli: found[0] ?? null };
  }

  async function tools() {
    if (toolsCache && now() - toolsCache.at < 60_000) return toolsCache.value;
    const tool = async (key, label, note, find) => {
      try { return { key, label, note, ...(await find()) }; } catch { return { key, label, note, found: false, version: null }; }
    };
    const byWhere = (name, verArgs, pick = firstLine) => async () => {
      const p = (await where(name))[0];
      if (!p) return { found: false, version: null };
      return { found: true, path: p, version: pick(await run(p, verArgs)) };
    };
    const value = await Promise.all([
      tool('node', 'Node.js', '', async () => ({ found: true, path: process.execPath, version: process.versions.node })),
      tool('git', 'Git', '저장소를 새로 받거나 갱신할 때 써요', byWhere('git', ['--version'])),
      tool('python', 'Python', '파이썬 작업의 진행률 신호(brainbeat.py)에 써요', async () => {
        // 스토어 바로가기(WindowsApps\python.exe)만 잡히면 없는 것으로
        const p = (await where('python')).find((x) => !/\\WindowsApps\\/i.test(x));
        if (!p) return { found: false, version: null };
        return { found: true, path: p, version: firstLine(await run(p, ['--version'])) };
      }),
      tool('ffmpeg', 'FFmpeg', '영상 변환 진행률(ffprog.mjs)에 써요', async () => {
        const p = (process.env.FFMPEG && fs.existsSync(process.env.FFMPEG) ? process.env.FFMPEG : null) ?? (await where('ffmpeg'))[0];
        if (!p) return { found: false, version: null };
        return { found: true, path: p, version: firstLine(await run(p, ['-version'])) };
      }),
      tool('nvidia', 'NVIDIA GPU', '사용량 계기판의 GPU 칸만 비어요', byWhere('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'])),
      tool('ollama', 'Ollama', '이 PC에서 도는 AI가 없어도 됩니다', async () => {
        const [p, on] = await Promise.all([where('ollama').then((x) => x[0] ?? null), ping('http://127.0.0.1:11434/api/version')]);
        return { found: !!(p || on), path: p, version: on ? '켜져 있음' : p ? '설치됨 · 꺼져 있음' : null };
      }),
      tool('comfy', 'ComfyUI', '켜져 있을 때만 보여요', async () => {
        const on = await ping('http://127.0.0.1:8188/system_stats');
        return { found: on, version: on ? '켜져 있음' : null };
      }),
      tool('dotnet', '.NET SDK', '트레이 프로그램을 빌드할 때만 필요해요', byWhere('dotnet', ['--version'])),
    ]);
    toolsCache = { at: now(), value };
    return value;
  }

  async function extras() {
    let registered = false;
    if (platform === 'win32') registered = (await run('schtasks', ['/Query', '/TN', 'AI-Brain-Server'], 8000)).code === 0;
    let phone = false;
    try { phone = !!notifyStatus()?.phone; } catch { phone = false; }
    let kpi = 0;
    try { kpi = kpiCount(); } catch { kpi = 0; }
    return {
      autostart: { registered },
      tray: { built: fs.existsSync(path.join(appDir, 'desktop', 'SYNAPSE BRAIN.exe')) },
      notify: { phone },
      kpi: { set: kpi > 0 },
      commands: {
        autostart: `powershell -ExecutionPolicy Bypass -File "${path.join(appDir, 'scripts', 'autostart.ps1')}" install`,
        tray: `powershell -ExecutionPolicy Bypass -File "${path.join(appDir, 'desktop', 'build.ps1')}"`,
        notify: `Set-Content -Encoding utf8 -Path "${path.join(appDir, 'notify.json')}" -Value '{"ntfy": "https://ntfy.sh/<주제>"}'`,
      },
    };
  }

  return { claude, login, test, suggest, codex, tools, extras, models, claudeExe };
}
