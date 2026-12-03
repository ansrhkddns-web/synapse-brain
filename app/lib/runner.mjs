// 세션 관리자: 작업 하나 = Claude Agent SDK 세션 하나.
// 첫 실행은 지시문으로 시작하고, 이후(사용자 메시지·결정 답)는 같은 세션을 resume 한다.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { query as sdkQuery, tool, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { linkTarget } from './vault.mjs';
import { shortTitle } from './store.mjs';
import { toolLabel, argOf, now as koNow } from './ko.mjs';
import { BRAIN_TOOLS, brainTools, checkArgs } from './braintools.mjs';
import { engineOfSession, sessionIdOf } from './runlog.mjs';
import { modelOk } from './engines/models.mjs';

export const DEFAULT_MODEL = 'claude-opus-5-5';
const WRITE_TOOLS = /^(Write|Edit|MultiEdit|NotebookEdit)$/;

const text = (t) => ({ content: [{ type: 'text', text: t }] });
const GUARD_RE = new RegExp('```guard\\s*([\\s\\S]*?)```');
const guardStatus = (body) => { try { return JSON.parse(String(body ?? '').match(GUARD_RE)?.[1] ?? 'null')?.status ?? null; } catch { return null; } };

export function createRunner({
  store,
  emit = () => {},
  queryFn = sdkQuery,
  maxRunning = 3,
  permissionMode = 'auto',
  effort = 'high',
  defaultModel = () => DEFAULT_MODEL,   // 부서 문서에 model이 없을 때 (처음 세팅의 기본 모델)
  // ── 멀티 엔진 (없으면 Claude만 — 지금 동작 그대로) ──
  engines = null,                       // lib/engines createEngines()
  engineOf = () => 'claude',            // 기본 엔진 (늦게 읽는다 — setup.json의 engine)
  engineModel = () => null,             // (엔진 id) → 그 엔진의 기본 모델 (setup.json engines.<id>.model)
  engineAccess = () => 'workspace',     // (엔진 id) → 쓰기 범위 read|workspace|full
  runlog = null,                        // lib/runlog.mjs — 실행 폴더·대화 기록·토큰 장부
  vaultguard = null,                    // lib/vaultguard.mjs — 보관함 보호 2선
  brainUrl = () => null,                // 도구 창구 주소 (http://127.0.0.1:<포트>)
  mcpServer = null,                     // brain-mcp 띄우는 법 { command, args }
} = {}) {
  const live = new Map();      // 작업 ID → { abort, phase: '실행' | '대기열' }
  const inbox = new Map();     // 작업 ID → 실행 중에 들어온 메시지들
  const queue = [];            // 자리가 없어 기다리는 { id, prompt }
  const waiters = new Map();   // 권한 결정 ID → resolve(choice)
  const lastText = new Map();
  const lastRun = new Map();  // 작업 ID → 마지막 실행 요약  // 작업 ID → 마지막 응답 한 줄

  const runningCount = () => [...live.values()].filter((x) => x.phase === '실행').length;
  const vaultDirs = ['작업', '결정', '기억'].map((d) => path.join(store.root, d).toLowerCase());

  function protectVault(input) {
    const p = input?.tool_input?.file_path ?? input?.tool_input?.notebook_path;
    if (!p) return {};
    const full = path.resolve(String(p)).toLowerCase();
    if (!vaultDirs.some((d) => full.startsWith(d + path.sep))) return {};
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: '작업·결정 파일은 직접 고치지 않는다. mcp__brain__ 도구를 쓴다.',
      },
    };
  }

  function brainServer(id) {
    // 도구 9개의 이름·설명·모양·실행은 lib/braintools.mjs 한 곳 (Codex·agy의 brain-mcp와 함께 쓴다)
    const tools = brainTools({ store, emit, start: (nid) => start(nid) })
      .map((t) => tool(t.name, t.description, t.shape, async (a) => text(await t.run(id, a))));
    const server = createSdkMcpServer({ name: 'brain', tools, alwaysLoad: true });
    // 테스트의 가짜 세션이 도구를 직접 부를 수 있게 (SDK로는 넘어가지 않음)
    Object.defineProperty(server, 'brainTools', { value: tools, enumerable: false });
    return server;
  }

  // 작업이 부서의 하위 항목에 속하면 그 항목 설명도 붙인다
  function unitRules(task) {
    if (!task.unit) return [];
    const u = store.units(task.dept).find((x) => x.name === task.unit);
    return u ? ['', `## 하위 항목: ${task.dept} › ${u.name}`, u.rules] : [];
  }

  // 기억 카드: 사람이 승인한 규칙 가운데 이 작업의 부서·하위 항목에 맞는 것 (모두 대상인 카드 포함, 최근 40개)
  function memoryCards(task) {
    const cards = (store.listCards?.() ?? [])
      .filter((c) => c.status === '사용' && (!c.dept || c.dept === task.dept) && (!c.unit || c.unit === task.unit))
      .slice(0, 40);
    if (!cards.length) return [];
    return ['', '## 기억 카드 — 사람이 정한 규칙 (반드시 지킨다)', ...cards.map((c) => `- ${c.rule} ([[${c.id}]])`)];
  }

  // 이름이 지시 첫머리를 자른 것 그대로인가 (createTask가 title 없이 만든 작업)
  function autoTitled(id, task) {
    try {
      const instruction = store.readTask(id).body.split('## 진행 로그')[0].replace('## 지시', '').trim();
      return !!instruction && task.title === shortTitle(instruction);
    } catch { return false; }
  }

  // 기본값이면 예전 글 그대로. CLI 엔진은 toolPrefix 'brain 서버의 ' + hideTaskFile(작업 파일 자리를 알려 주지 않는 것이 첫 번째 보호)
  function systemAppend(id, task, dept, { toolPrefix = 'mcp__brain__', hideTaskFile = false } = {}) {
    const common = fs.readFileSync(path.join(store.root, 'CLAUDE.md'), 'utf8');
    return [
      '# SYNAPSE BRAIN 작업 세션',
      hideTaskFile ? `너는 SYNAPSE BRAIN의 ${dept.name}다. 지금 작업은 ${id} "${task.title}"이다.` : `너는 SYNAPSE BRAIN의 ${dept.name}다. 지금 작업은 ${id} "${task.title}"이고, 작업 파일은 ${path.join(store.root, '작업', `${id}.md`)} 이다.`,
      toolPrefix === 'mcp__brain__' ? '작업·결정 파일은 직접 고치지 않고 mcp__brain__ 도구로만 바꾼다:' : `작업·결정 파일은 직접 고치지 않고 ${toolPrefix}도구로만 바꾼다:`,
      '- log_progress: 단계마다 한 줄 기록',
      '- request_decision: 사람이 골라야 할 때. 부른 뒤 턴을 끝낸다',
      '- create_task: 다른 부서 일',
      '- write_report: 보고서 파일',
      '- rename_task: 사용자가 이 작업 이름을 바꿔 달라고 할 때 (다른 부서에 맡기지 말고 직접)',
      '- note_learning: 일하다 새로 알게 된 방법·주의점(오류와 해결)·사람 선호를 한 줄로 — 쌓이면 스킬이 된다. 사람이 고쳐 말하면 꼭 남긴다',
      '- submit_result: 끝낼 때 반드시 한 번',
      // 화면 입력창으로 만든 작업은 이름이 지시 첫머리라서, 첫 실행 때 짧은 이름을 붙이게 한다
      ...(autoTitled(id, task) ? ['', `**지금 이름 "${task.title}"은 지시 첫머리를 자른 임시 이름이다.** 일을 시작하며 rename_task로 한 번, 무슨 일인지 알 수 있는 20자 안팎의 명사형 이름을 붙인다 (예: "경쟁사 주간 동향 리서치", "영혼의 카니발 나레이션"). 대상(작품·사람·폴더)을 앞에, 할 일을 뒤에. 문장·존댓말·따옴표·작업 번호는 넣지 않는다.`] : []),
      '',
      '## 공통 규칙 (vault/CLAUDE.md)',
      common,
      `## ${dept.name} 규칙`,
      dept.rules,
      ...unitRules(task),
      ...memoryCards(task),
    ].join('\n');
  }

  async function canUseTool(id, toolName, input, { signal }) {
    const shown = JSON.stringify(input, null, 2);
    const did = await store.createDecision({
      task: id, kind: '권한', title: `권한 요청: ${toolName}`, options: ['허용', '거부'], recommended: null,
      background: `도구 \`${toolName}\`을(를) 쓰려 한다.\n\n\`\`\`json\n${shown.length > 1500 ? `${shown.slice(0, 1500)}\n…` : shown}\n\`\`\``,
    });
    emit('decision', { id: did, task: id });
    const choice = await new Promise((resolve) => {
      waiters.set(did, resolve);
      signal.addEventListener('abort', () => resolve(2), { once: true });
    });
    waiters.delete(did);
    return choice === 1
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: '사용자가 거부했다. 다른 방법을 찾거나 request_decision으로 물어본다.' };
  }

  async function run(id, prompt) {
    const abort = new AbortController();
    // 실행 정보: 시작 시각·마지막 신호·도구 수·지금 단계 (화면의 세션 카드용)
    const info = { abort, phase: '실행', startedAt: Date.now(), lastSignal: Date.now(), tools: 0, step: '세션 여는 중' };
    live.set(id, info);
    emit('runtime', { id, phase: '실행' });
    let reported = false;
    try {
      const { data: task } = store.readTask(id);
      const dept = store.dept(task.dept);
      // 엔진 고르기 (세션 접두사 > 부서 engine > 기본 엔진 > claude). engines가 없으면 Claude만 — 아래 SDK 가지 그대로
      const eng = engines ? pickEngine(task, dept) : null;
      if (eng) info.engine = eng.id;
      if (eng?.kind === 'cli') { reported = await runCli(id, prompt, task, dept, eng, info, abort); } else {
      const q = queryFn({
        prompt,
        options: {
          cwd: dept.workdir,
          additionalDirectories: [store.root],
          model: dept.model ?? defaultModel() ?? DEFAULT_MODEL,
          effort,
          permissionMode,
          resume: task.session ?? undefined,
          abortController: abort,
          systemPrompt: { type: 'preset', preset: 'claude_code', append: systemAppend(id, task, dept) },
          mcpServers: { brain: brainServer(id) },
          allowedTools: BRAIN_TOOLS.map((t) => `mcp__brain__${t}`),
          canUseTool: (name, input, opts) => canUseTool(id, name, input, opts),
          hooks: { PreToolUse: [{ matcher: 'Write|Edit|MultiEdit|NotebookEdit', hooks: [async (input) => protectVault(input)] }] },
          stderr: () => {},
          // 세션 프로세스 pid를 기억해 둔다 — 사용량 측정기가 이 pid의 프로세스 나무를 작업 몫으로 센다
          spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
            const child = spawn(command, args, { cwd, env: { ...env, BRAIN_TASK: id }, signal, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
            child.stderr.resume();
            info.pid = child.pid;
            return child;
          },
        },
      });
      for await (const m of q) {
        if (m.type === 'system' && m.subtype === 'init' && m.session_id !== task.session) {
          await store.patchTask(id, { session: m.session_id });
        } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
          for (const b of m.message.content) {
            if (b.type === 'text' && b.text.trim()) {
              lastText.set(id, b.text.trim());
              info.lastSignal = Date.now(); info.step = '답 쓰는 중'; info.tool = null;
              emit('text', { id, text: b.text });
            } else if (b.type === 'tool_use') {
              if (b.name === 'mcp__brain__submit_result' || b.name === 'mcp__brain__request_decision') reported = true;
              // 지금 하는 일은 한국어 문장으로 (화면에 도구 원이름을 말로 띄우지 않는다). 원이름은 tool.name에
              info.tools += 1; info.lastSignal = Date.now();
              info.tool = { name: b.name, arg: argOf(b.input) };
              info.step = koNow(info.tool, '작업중');
              emit('tool', { id, name: b.name, label: toolLabel(b.name, 1), now: info.step });
            }
          }
        } else if (m.type === 'result') {
          if (m.subtype !== 'success') await store.appendLog(id, `⚠ 세션 오류로 멈춤 (${m.subtype})`);
          else if (/not logged in/i.test(m.result ?? '')) throw new Error('Claude Code 로그인이 필요함');
          // 마지막 실행 결과(시간·턴·비용 추정·토큰)를 남겨 둔다
          lastRun.set(id, { ms: m.duration_ms, turns: m.num_turns, cost: m.total_cost_usd, tokens: ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce((n, k) => n + (m.usage?.[k] ?? 0), 0), at: Date.now() });
          emit('result', { id, subtype: m.subtype, cost: m.total_cost_usd });
        }
      }
      }   // SDK 가지 끝
    } catch (e) {
      reported = false;
      await store.appendLog(id, abort.signal.aborted ? '사용자가 멈춤' : `⚠ 오류: ${e.message}`).catch(() => {});
    }

    // 보고 없이 끝났고 더 받을 메시지가 없으면 사람에게 넘긴다.
    // 마무리 기록을 다 쓸 때까지는 실행 중으로 둬서, 그사이 온 메시지가 겹쳐 시작되지 않게 한다
    const { data: after } = store.readTask(id);
    if (!(inbox.get(id) ?? []).length && after.status === '실행중' && !reported) {
      await store.appendLog(id, '세션이 결과 보고 없이 끝남 → 검수');
      await store.patchTask(id, { status: '검수' });
    }
    live.delete(id);
    const pending = inbox.get(id) ?? [];
    if (pending.length) {
      inbox.delete(id);
      enqueue(id, pending.join('\n\n'));
    }
    emit('runtime', { id, phase: null });
    emit('task', { id });
    pump();
  }

  // ── 멀티 엔진 ──
  // 엔진 고르기: 세션 접두사 > 부서 engine > 기본 엔진(setup.json) > claude. 없거나 모르는 엔진이면 오류 (다른 엔진으로 넘어가지 않는다)
  function pickEngine(task, dept) {
    const id = (task.session ? engineOfSession(task.session) : null) ?? dept.engine ?? engineOf() ?? 'claude';
    if (!engines.has(id)) throw new Error(`모르는 엔진: ${String(id).slice(0, 20)} — AI 연결에서 확인`);
    return engines.get(id);
  }

  // 실행 토큰 → { taskId, engine, calls, reported } (실행이 끝나면 지운다)
  const runTokens = new Map();
  const ownSessions = new Set();   // 이번 서버가 연 엔진 세션 'codex:<id>' (기록 읽기가 거른다)
  function findToken(token) {
    const t = Buffer.from(String(token ?? ''));
    if (t.length !== 48) return null;
    for (const [k, v] of runTokens) {
      const kb = Buffer.from(k);
      if (kb.length === t.length && crypto.timingSafeEqual(kb, t)) return v;
    }
    return null;
  }

  // 도구 창구(brain-mcp → POST /api/engine/tool): → { status, text } | { status, error }
  async function toolCall(token, toolName, args, taskId = null) {
    const entry = findToken(token);
    if (!entry) return { status: 401, error: '실행 토큰이 맞지 않거나 이미 끝난 실행' };
    if (taskId != null && taskId !== entry.taskId) return { status: 403, error: '이 실행의 작업이 아님' };
    if (!BRAIN_TOOLS.includes(toolName)) return { status: 400, error: `모르는 도구: ${String(toolName).slice(0, 40)}` };
    const c = checkArgs(toolName, args ?? {});
    if (!c.ok) return { status: 400, error: c.error };
    const t = brainTools({ store, emit, start: (nid) => start(nid) }).find((x) => x.name === toolName);
    try {
      const out = await t.run(entry.taskId, c.data);
      entry.calls += 1;
      entry.at = Date.now();
      if (toolName === 'submit_result' || toolName === 'request_decision') entry.reported = true;
      return { status: 200, text: out };
    } catch (e) {
      return { status: e.status && e.status < 500 ? e.status : 500, error: e.message };
    }
  }

  function ownsSession(engine, sid) {
    const key = `${engine}:${sid}`;
    if (ownSessions.has(key)) return true;
    try { return store.listTasks().some((t) => t.session === key); } catch { return false; }
  }

  // 작업 폴더가 보관함을 품는가 (그러면 엔진 샌드박스로 미리 막지 못한다)
  const holdsVault = (workdir) => {
    if (!workdir) return false;
    const r = path.relative(path.resolve(workdir), path.resolve(store.root));
    return !r || (!r.startsWith('..') && !path.isAbsolute(r));
  };

  // CLI 엔진(Codex·agy) 한 번 실행 → 보고했는가
  async function runCli(id, prompt, task, dept, eng, info, abort) {
    const d = await eng.detect();
    if (!d.installed) throw new Error(`${eng.label} 을(를) 이 PC에서 찾지 못함 — AI 연결에서 확인`);
    const okModel = (m) => !!m && (eng.modelOk ? eng.modelOk(m) : modelOk(eng.id, m));
    let model = null;
    if (dept.model && okModel(dept.model)) model = dept.model;
    else {
      const fallback = engineModel(eng.id);
      model = okModel(fallback) ? fallback : null;
      if (dept.model) await store.appendLog(id, `모델 ${dept.model} 는 ${eng.label}에서 쓸 수 없어 ${model ? `${model}(으)로` : '기본 모델로'} 실행`).catch(() => {});
    }
    const resume = task.session && engineOfSession(task.session) === eng.id ? sessionIdOf(task.session) : null;
    if (holdsVault(dept.workdir)) await store.appendLog(id, '⚠ 작업 폴더가 보관함을 포함해 미리 막지 못함 — 사후 검사만').catch(() => {});

    const token = crypto.randomBytes(24).toString('hex');
    const entry = { taskId: id, engine: eng.id, calls: 0, reported: false, at: 0 };
    runTokens.set(token, entry);
    const url = brainUrl();
    const mcp = mcpServer && url ? { command: mcpServer.command, args: mcpServer.args ?? [], env: { BRAIN_URL: url, BRAIN_TASK: id, BRAIN_TOKEN: token } } : null;
    const runDir = runlog ? runlog.runDir(id) : null;
    runlog?.beginRun(id);
    const log = (ev) => { try { runlog?.append(id, ev, { token }); } catch { /* 기록 실패는 실행을 막지 않는다 */ } };
    log({ role: 'user', text: prompt });
    let guarded = false;
    let result = null, err = null, parsedReport = false, seenBrain = 0;
    try {
      if (vaultguard) { vaultguard.begin(id); guarded = true; }
      const it = eng.run({
        taskId: id, prompt, cwd: dept.workdir, runDir, model, effort, resume, access: engineAccess(eng.id),
        system: resume ? null : systemAppend(id, task, dept, { toolPrefix: 'brain 서버의 ', hideTaskFile: true }),
        mcp, signal: abort.signal, onSpawn: (pid) => { info.pid = pid; }, alive: () => entry.at,
      });
      for await (const ev of it) {
        info.lastSignal = Date.now();
        if (ev.type === 'session' && ev.id) {
          const key = `${eng.id}:${ev.id}`;
          ownSessions.add(key);
          if (key !== task.session) { await store.patchTask(id, { session: key }); task.session = key; }
        } else if (ev.type === 'text' && String(ev.text ?? '').trim()) {
          lastText.set(id, ev.text.trim());
          info.step = '답 쓰는 중'; info.tool = null;
          emit('text', { id, text: ev.text });
          log({ role: 'assistant', text: ev.text });
        } else if (ev.type === 'tool') {
          if (ev.name === 'mcp__brain__submit_result' || ev.name === 'mcp__brain__request_decision') parsedReport = true;
          if (String(ev.name).startsWith('mcp__brain__')) seenBrain += 1;
          info.tools += 1;
          info.tool = { name: ev.name, arg: argOf(ev.input ?? {}) };
          info.step = koNow(info.tool, '작업중');
          emit('tool', { id, name: ev.name, label: toolLabel(ev.name, 1), now: info.step });
          log({ role: 'assistant', tool: { name: ev.name, input: ev.input ?? {}, paths: ev.paths } });
          const paths = ev.paths ?? (WRITE_TOOLS.test(ev.name) && ev.input?.file_path ? [ev.input.file_path] : []);
          if (guarded && paths.length) vaultguard.blame(id, paths);
        } else if (ev.type === 'error') {
          err = err ?? ev;
        } else if (ev.type === 'result') {
          result = ev;
        }
      }
    } finally {
      runTokens.delete(token);
      if (guarded) {
        try {
          const g = await vaultguard.end(id);
          if (g?.restored?.length) await store.appendLog(id, `⚠ 보관함 보호: ${eng.label}이(가) 직접 고친 ${g.restored.length}개를 되돌림 (${g.restored.slice(0, 5).join(', ')}${g.restored.length > 5 ? ' …' : ''})`).catch(() => {});
          if (g?.decision) entry.reported = true;   // 보호 카드가 작업을 결정대기로 둔다
        } catch (e) { console.error('보관함 보호 검사 실패:', e.message); }
      }
    }

    lastRun.set(id, { ms: result?.ms ?? Date.now() - info.startedAt, turns: result?.turns ?? null, cost: null, tokens: result?.tokens ?? null, at: Date.now(), engine: eng.id });
    runlog?.usage({ task: id, engine: eng.id, model, tokens: result?.tokens ?? null, usage: result?.usage ?? null, ms: result?.ms ?? null, ok: !!result?.ok });
    emit('result', { id, subtype: result?.subtype ?? 'error', cost: null, engine: eng.id });
    if (abort.signal.aborted) throw new Error('멈춤');
    if (!result?.ok) {
      if (err?.login) throw new Error(`${eng.label} 로그인이 필요함`);
      throw new Error(err?.message ?? `${eng.label} 실행이 실패함`);
    }
    if (result.denied > 0) await store.appendLog(id, `⚠ ${eng.label}이(가) 권한 밖이라 거절된 동작 ${result.denied}번 — 쓰기 범위는 AI 연결에서`).catch(() => {});
    if (entry.calls === 0 && seenBrain === 0) await store.appendLog(id, '⚠ 두뇌 도구가 연결되지 않았음 (이번 실행에서 도구 호출 0번)').catch(() => {});
    return entry.reported || parsedReport;
  }

  function enqueue(id, prompt) {
    queue.push({ id, prompt });
    live.set(id, { abort: null, phase: '대기열' });
    emit('runtime', { id, phase: '대기열' });
    pump();
  }

  function pump() {
    while (queue.length && runningCount() < maxRunning) {
      const { id, prompt } = queue.shift();
      run(id, prompt);
    }
  }

  // 첫 실행: 작업의 지시문을 그대로 준다
  function start(id) {
    const { body } = store.readTask(id);
    const instruction = body.split('## 진행 로그')[0].replace('## 지시', '').trim();
    enqueue(id, instruction);
  }

  // 사용자 메시지: 실행 중이면 끝난 뒤 이어서 보낸다
  async function send(id, message) {
    const { data } = store.readTask(id);
    if (['완료', '취소'].includes(data.status)) throw Object.assign(new Error(`${data.status}된 작업`), { status: 409 });
    await store.appendLog(id, `사용자: ${message.slice(0, 80)}`);
    if (live.has(id)) {
      inbox.set(id, [...(inbox.get(id) ?? []), message]);
      return '대기';
    }
    if (data.status !== '실행중') await store.patchTask(id, { status: '실행중' });
    if (!data.session) start(id); else enqueue(id, message);
    return '시작';
  }

  async function answer(decisionId, choice, note) {
    const { decision, taskId } = await store.answerDecision(decisionId, choice, note);
    emit('decision', { id: decisionId, task: taskId });
    const waiter = waiters.get(decisionId);
    if (waiter) { waiter(choice); return decision; }
    // 보관함 보호 카드: 세션에 메시지를 보내지 않는다. 「되돌린다」면 사본으로 되돌리고, 작업은 카드 전 상태로
    if (decision.kind === '보호') {
      let status = null;
      try {
        const body = store.readDecision(decisionId).body;
        if (choice === 1 && vaultguard) {
          const r = vaultguard.restore(body);
          status = r.status;
          await store.appendLog(taskId, `보관함 보호: ${r.restored.length}개를 실행 전으로 되돌림${r.missing.length ? ` (사본 없음 ${r.missing.length}개)` : ''}`);
        } else {
          status = guardStatus(body);
          await store.appendLog(taskId, '보관함 보호: 바뀐 그대로 둠');
        }
      } catch (e) { console.error('보호 카드 처리 실패:', e.message); }
      const back = !status || status === '실행중' || status === '결정대기' ? '검수' : status;
      if (!live.has(taskId)) await store.patchTask(taskId, { status: back }).catch(() => {});
      emit('task', { id: taskId });
      return decision;
    }
    const picked = decision.options[choice - 1];
    const msg = decision.kind === '권한'
      ? `[${decisionId}] ${decision.title} → 사용자가 "${picked}"을(를) 골랐다.${decision.note ? ` 메모: ${decision.note}` : ''} 이어서 진행한다.`
      : `[${decisionId}] "${decision.title}" → 사용자가 ${choice}번 "${picked}"을(를) 골랐다.${decision.note ? ` 메모: ${decision.note}` : ''} 이어서 진행한다.`;
    if (live.has(taskId)) inbox.set(taskId, [...(inbox.get(taskId) ?? []), msg]);
    else enqueue(taskId, msg);
    return decision;
  }

  function stop(id) {
    const x = live.get(id);
    if (!x) return false;
    if (x.abort) x.abort.abort();
    else {
      const i = queue.findIndex((q) => q.id === id);
      if (i >= 0) queue.splice(i, 1);
      live.delete(id);
      emit('runtime', { id, phase: null });
    }
    return true;
  }

  return {
    start, send, answer, stop, toolCall, ownsSession,
    runtime: (id) => ({
      phase: live.get(id)?.phase ?? null, lastText: lastText.get(id) ?? null,
      startedAt: live.get(id)?.startedAt ?? null, lastSignal: live.get(id)?.lastSignal ?? null,
      engine: live.get(id)?.engine ?? lastRun.get(id)?.engine ?? null, tools: live.get(id)?.tools ?? 0, step: live.get(id)?.step ?? null, now: live.get(id)?.step ?? null, tool: live.get(id)?.tool ?? null, lastRun: lastRun.get(id) ?? null, waitingPermission: [...waiters.keys()].filter((d) => linkTarget(store.readDecision(d).data.task) === id) }),
    idle: () => live.size === 0,
    // 지금 도는 세션들의 프로세스 pid (사용량 측정용)
    sessions: () => [...live].filter(([, x]) => x.phase === '실행' && x.pid).map(([id, x]) => ({ id, pid: x.pid, startedAt: x.startedAt })),
  };
}
