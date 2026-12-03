// Claude 엔진: 감지·로그인·모델·once. 실행(run)은 runner.mjs 안의 기존 SDK 경로 그대로다 (kind 'sdk').
//   setupai.mjs에 있던 claudeExe()·claude()(auth status)·login()·once()·models()를 동작·시간 제한·캐시(5초) 그대로 옮겼다.
//   auth status에서는 loggedIn·authMethod·apiProvider만 꺼내고 나머지(메일·조직 등)는 버린다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import { StoreError } from '../store.mjs';
import { execFileP } from './cli.mjs';
import { MODEL_RULES, modelOk } from './models.mjs';

export const CLAUDE_DEFAULT_MODEL = 'claude-opus-5-5';
const NO_TOOLS = ['Bash', 'PowerShell', 'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'Task', 'TodoWrite'];

// 답 글에서 첫 { ~ 마지막 } 을 JSON으로
export function pickJson(text) {
  const s = String(text ?? '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

export function createClaudeEngine({ appDir, queryFn = sdkQuery, exec = execFileP, spawnFn = spawn, now = () => Date.now(), env = process.env } = {}) {
  let statusCache = null;   // { at, value } 5초
  let loginAt = 0;          // 로그인 창이 떠 있는 동안 (exit 전, 10분까지)

  function claudeExe() {
    if (env.BRAIN_CLAUDE_EXE) return env.BRAIN_CLAUDE_EXE;
    const p = path.join(appDir ?? '', 'node_modules', '@anthropic-ai', `claude-agent-sdk-${process.platform}-${process.arch}`, process.platform === 'win32' ? 'claude.exe' : 'claude');
    return fs.existsSync(p) ? p : null;
  }

  // 옛 모양 (setupai.claude()): { found, loggedIn, authMethod, apiProvider, error }
  async function authStatus() {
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

  // 한 번 돌리고 글·비용·시간을 모은다 (도구 없음, 한 턴)
  async function once({ prompt, model, systemPrompt, system, ms = 45_000 }) {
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
          settingSources: [], systemPrompt: systemPrompt ?? system, stderr: () => {}, abortController: ac,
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
    return { text, cost, error, ms: Date.now() - t0, tokens: null };
  }

  const models = () => [
    { id: 'claude-opus-5-5', label: 'Opus — 깊게 생각하는 일', recommended: true },
    { id: 'claude-sonnet-5-5', label: 'Sonnet — 빠른 일' },
  ];

  return {
    id: 'claude', label: 'Claude', maker: 'Anthropic', kind: 'sdk',
    caps: { permissionCard: true, vaultGuard: 'hook', outsideHooks: true, cost: true, tokens: true, resume: true, effort: true },
    async detect() {
      const exe = claudeExe();
      const installed = !!exe && fs.existsSync(exe);
      return { installed, path: installed ? exe : null, version: null, source: env.BRAIN_CLAUDE_EXE ? 'env' : 'bundled', error: installed ? null : '실행 파일을 못 찾음' };
    },
    async status() {
      const s = await authStatus();
      return { loggedIn: s.found ? s.loggedIn : false, method: s.authMethod, apiProvider: s.apiProvider, error: s.error };
    },
    authStatus,
    loginCommand: () => ({ file: claudeExe(), args: ['auth', 'login'], manual: claudeExe() ? `& "${claudeExe()}" auth login` : null }),
    installHint: () => ({ text: 'SYNAPSE BRAIN 패키지에 들어 있어요 — 설치를 다시 해 주세요', url: null }),
    login,
    models,
    modelOk: (id) => modelOk('claude', id),
    rule: MODEL_RULES.claude,
    once,
    clearCache: () => { statusCache = null; },
    claudeExe,
  };
}
