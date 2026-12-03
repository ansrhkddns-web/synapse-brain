// 작업별 실행 폴더 · 대화 기록(서버가 받은 공통 이벤트) · 엔진 토큰 장부 · 보조 호출 세션 기억.
//   엔진마다 기록 파일 형식을 읽는 대신 서버가 받은 이벤트를 직접 적어 둔다 (Codex·agy 작업의 대화 보기).
//   자리: <dataDir>/runs/<작업 id>/events.jsonl · <dataDir>/engine-usage.jsonl · <dataDir>/engine-once.json
//   실행 토큰은 어디에도 적지 않는다: append에 토큰을 주면 그 글자를 •••로 가린다.
import fs from 'node:fs';
import path from 'node:path';
import { toolLabel, argOf } from './ko.mjs';

const TEXT_MAX = 20_000;
const FILE_MAX = 20 * 1024 * 1024;
const ONCE_MAX = 500;
const SAFE_ID = /^[A-Za-z0-9._-]{1,80}$/;

export const engineOfSession = (s) => {
  const m = /^([a-z][a-z0-9]{1,15}):(.+)$/.exec(String(s ?? ''));
  return m ? m[1] : s ? 'claude' : null;
};
export const sessionIdOf = (s) => {
  const m = /^([a-z][a-z0-9]{1,15}):(.+)$/.exec(String(s ?? ''));
  return m ? m[2] : (s ?? null);
};

export function createRunlog({ dir, now = () => new Date() }) {
  const runsDir = path.join(dir, 'runs');
  const fileOf = (id) => {
    if (!SAFE_ID.test(String(id))) throw Object.assign(new Error(`작업 id가 이상함: ${String(id).slice(0, 40)}`), { status: 404 });
    return path.join(runsDir, id, 'events.jsonl');
  };
  const runNo = new Map();   // 작업 id → 이번 실행 번호

  function runDir(id) {
    const d = path.dirname(fileOf(id));
    fs.mkdirSync(d, { recursive: true });
    return d;
  }
  function beginRun(id) {
    const f = fileOf(id);
    let n = runNo.get(id);
    if (n == null) {
      n = 0;
      try { for (const l of fs.readFileSync(f, 'utf8').split('\n')) { if (!l) continue; try { n = Math.max(n, JSON.parse(l).run ?? 0); } catch { /* 깨진 줄 */ } } } catch { /* 처음 */ }
    }
    runNo.set(id, n + 1);
    return n + 1;
  }
  // ev: { role, text?, tool?: { name, input } }
  function append(id, ev, { token = null } = {}) {
    const f = fileOf(id);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    let size = 0;
    try { size = fs.statSync(f).size; } catch { size = 0; }
    if (size >= FILE_MAX) return false;
    const hide = (s) => {
      let t = String(s ?? '');
      if (token) t = t.split(token).join('•••');
      return t.length > TEXT_MAX ? `${t.slice(0, TEXT_MAX)}…` : t;
    };
    const line = { at: now().toISOString(), role: ev.role === 'user' ? 'user' : 'assistant', run: runNo.get(id) ?? 1 };
    if (ev.text != null) line.text = hide(ev.text);
    if (ev.tool) line.tool = { name: String(ev.tool.name ?? '?'), arg: hide(argOf(ev.tool.input ?? {}) ?? '') , ...(ev.tool.paths?.length ? { paths: ev.tool.paths.slice(0, 20).map(hide) } : {}) };
    let out = `${JSON.stringify(line)}\n`;
    if (size + Buffer.byteLength(out) >= FILE_MAX) out = `${JSON.stringify({ at: line.at, role: 'assistant', run: line.run, text: '기록이 길어 여기까지만' })}\n`;
    fs.appendFileSync(f, out);
    return true;
  }
  function lines(id) {
    let raw = '';
    try { raw = fs.readFileSync(fileOf(id), 'utf8'); } catch { return []; }
    return raw.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  }
  // 대화 보기 모양: { uuid, role, text, tools, toolDetails, at } — 이어지는 도구 줄은 한 덩어리로
  function read(id) {
    const out = [];
    lines(id).forEach((l, i) => {
      if (l.tool) {
        const last = out.at(-1);
        const d = { name: l.tool.name, label: toolLabel(l.tool.name, 1), arg: l.tool.arg ?? null };
        if (last && last.role === 'assistant' && last.run === l.run && !last.closed) { last.tools.push(l.tool.name); last.toolDetails.push(d); return; }
        out.push({ uuid: `${id}-${i}`, role: 'assistant', text: '', tools: [l.tool.name], toolDetails: [d], at: l.at, run: l.run });
        return;
      }
      out.push({ uuid: `${id}-${i}`, role: l.role, text: l.text ?? '', tools: [], toolDetails: [], at: l.at, run: l.run, closed: l.role === 'user' });
    });
    return out.map(({ closed, run, ...m }) => m);
  }
  // 결과 증거 (transcript의 evidence 모양)
  function evidence(id) {
    const ls = lines(id);
    if (!ls.length) return null;
    const files = [];
    let commands = 0, tools = 0, lastText = null;
    const runs = new Set();
    for (const l of ls) {
      runs.add(l.run);
      if (l.text && l.role === 'assistant' && l.text !== '기록이 길어 여기까지만') lastText = l.text;
      if (!l.tool) continue;
      tools += 1;
      if (l.tool.name === 'Bash') commands += 1;
      if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(l.tool.name)) for (const p of l.tool.paths ?? (l.tool.arg ? [l.tool.arg] : [])) if (p && !files.includes(p)) files.push(p);
    }
    return { evidence: { lastText, artifacts: [], files, commands, failed: 0, tools, turns: runs.size }, folded: 0 };
  }

  // 엔진 토큰 장부 (1차는 쓰기만)
  function usage(entry) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, 'engine-usage.jsonl'), `${JSON.stringify({ at: now().toISOString(), ...entry })}\n`);
    } catch { /* 장부 실패는 실행을 막지 않는다 */ }
  }

  // 보조 기능(once)이 만든 엔진 세션 id (작업이 없어 기록 읽기가 따로 거른다)
  const onceFile = path.join(dir, 'engine-once.json');
  let onceCache = null;
  function onceList() {
    if (onceCache) return onceCache;
    try { onceCache = JSON.parse(fs.readFileSync(onceFile, 'utf8')); } catch { onceCache = []; }
    if (!Array.isArray(onceCache)) onceCache = [];
    return onceCache;
  }
  function noteOnce(engine, sid) {
    if (!sid) return;
    const list = [...onceList().filter((x) => x.id !== sid), { engine, id: String(sid), at: now().toISOString() }].slice(-ONCE_MAX);
    onceCache = list;
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(onceFile, JSON.stringify(list)); } catch { /* 다음에 */ }
  }
  const isOnce = (engine, sid) => onceList().some((x) => x.engine === engine && x.id === sid);

  return { runDir, beginRun, append, read, evidence, usage, noteOnce, isOnce, has: (id) => lines(id).length > 0 };
}
