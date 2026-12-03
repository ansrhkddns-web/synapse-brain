// 처음 세팅의 AI 연결: Claude 실행 파일 찾기·로그인 상태·로그인 창·시험 호출, 부서 구성 제안, 코덱스·도구 감지, 선택 기능 상태.
// 로그인은 창(auth login)을 띄우기만 한다 — 입출력을 읽지 않고, 토큰·코드·비밀번호를 받는 길이 없다.
// auth status에서는 loggedIn·authMethod·apiProvider만 꺼내고 나머지(메일·조직 등)는 버린다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import { StoreError } from './store.mjs';
import { NAME_BAD, PROTECTED, COLORS } from './setup.mjs';
import { execFileP } from './engines/cli.mjs';
import { createClaudeEngine, pickJson } from './engines/claude.mjs';
import { modelOk, modelHint } from './engines/models.mjs';
import { ENGINE_LABEL } from './engines/index.mjs';

export { execFileP, pickJson };
const SUGGEST_MODEL = 'claude-sonnet-5-5';
export const codexHome = (home = os.homedir(), env = process.env) => env.CODEX_HOME || path.join(home, '.codex');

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
  // 멀티 엔진 (없으면 지금처럼 Claude만): engines = createEngines(), engineOf = 기본 엔진 id, engineModel(id) = 그 엔진 기본 모델, onVerified(id) = 시험 호출 성공
  engines = null, engineOf = () => 'claude', engineModel = () => null, onVerified = () => {}, env = process.env,
} = {}) {
  const busy = { test: false, suggest: false };
  let toolsCache = null;    // { at, value } 60초
  // Claude 감지·로그인·한 번 호출은 lib/engines/claude.mjs (동작·시간 제한·캐시 그대로)
  const claudeEng = engines?.has?.('claude') ? engines.get('claude') : createClaudeEngine({ appDir, queryFn, exec, spawnFn, now });
  const engineOr = (id) => (!id || id === 'claude' ? claudeEng : engines ? engines.get(id) : (() => { throw new StoreError(`모르는 엔진: ${String(id).slice(0, 20)}`, 400); })());
  const labelOf = (id) => ENGINE_LABEL[id] ?? engineOr(id).label ?? id;

  const claudeExe = () => claudeEng.claudeExe();
  const claude = () => claudeEng.authStatus();

  // Claude는 예전처럼 바로 던진다(동기), CLI 엔진은 Promise
  function login(engineId = 'claude') {
    return engineOr(engineId).login();
  }

  // 시험 호출: test(model) = Claude (예전 모양), test(model, engine) = 그 엔진
  async function test(modelIn, engineId = 'claude') {
    const eng = engineOr(engineId);
    let model;
    if (eng.id === 'claude' || eng.kind === 'sdk') {
      model = String(modelIn || getModel() || 'claude-opus-5-5');
      if (!modelOk('claude', model)) throw new StoreError(`모델 이름은 ${modelHint('claude')}`);
    } else {
      model = modelIn || engineModel(eng.id) || null;
      if (model != null && !eng.modelOk(model)) throw new StoreError(`모델 이름은 ${modelHint(eng.id)}`);
    }
    if (busy.test) throw new StoreError('시험 호출이 이미 도는 중이에요', 409);
    busy.test = true;
    try {
      const r = await eng.once({ prompt: '한 문장으로 인사해 줘.', model, systemPrompt: '한국어 한 문장으로만 답한다.', system: '한국어 한 문장으로만 답한다.', ms: 45_000, cwd: os.tmpdir() });
      const shown = model ?? 'CLI 기본값';
      if (r.error) return { ok: false, error: String(r.error).slice(0, 300), model: shown, ms: r.ms, engine: eng.id };
      if (eng.id !== 'claude') { try { onVerified(eng.id); } catch { /* 표시용 */ } }
      return { ok: true, text: String(r.text).slice(0, 200), ms: r.ms, model: shown, cost: r.cost ?? null, engine: eng.id, ...(r.tokens != null ? { tokens: r.tokens } : {}) };
    } finally { busy.test = false; }
  }

  const models = () => claudeEng.models();

  async function suggest(aboutIn, { existing = [], presetNames = [], usedColors = [], workdirOf = () => '' } = {}) {
    const about = String(aboutIn ?? '').trim();
    if (about.length < 20 || about.length > 2000) throw new StoreError('하는 일은 20~2000자로 적어 주세요');
    // 기본 엔진으로 돌린다 (Claude면 지금 코드 그대로)
    const eng = engines ? engineOr(engineOf() ?? 'claude') : claudeEng;
    if (eng.id === 'claude') {
      if (!(await claude()).loggedIn) throw new StoreError('Claude에 로그인해야 제안을 받을 수 있어요', 409);
    } else if ((await eng.status()).loggedIn === false) throw new StoreError(`${labelOf(eng.id)}에 로그인해야 제안을 받을 수 있어요`, 409);
    if (busy.suggest) throw new StoreError('제안을 만드는 중이에요 — 끝나면 다시', 409);
    busy.suggest = true;
    try {
      // 보내는 것은 사람이 적은 하는 일과 부서 이름 목록뿐 (경로·파일 목록은 보내지 않는다)
      const sys = suggestPrompt({ existing, presetNames });
      const r = eng.id === 'claude'
        ? await claudeEng.once({ prompt: `사용자가 하는 일:\n${about}`, model: SUGGEST_MODEL, systemPrompt: sys, ms: 90_000 })
        : await eng.once({ prompt: `사용자가 하는 일:\n${about}`, system: sys, model: engineModel(eng.id) || null, ms: 90_000, cwd: os.tmpdir() });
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
    // CODEX_HOME이 있으면 그 폴더 (이 PC는 C 드라이브 codex 폴더) — 없으면 ~/.codex
    const sessions = fs.existsSync(path.join(codexHome(home, env), 'sessions'));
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
