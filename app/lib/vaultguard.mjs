// 보관함 보호 2선 — Codex·agy 실행의 사후 감지와 되돌림 (Claude 경로는 지금 훅 protectVault 그대로이고 이것을 쓰지 않는다).
//   begin: 보호 폴더(작업/·결정/·기억/) 목록과 "되돌릴 수 있는 사본"(이 작업 파일·걸린 결정·최근 7일 파일, 2,000개·20MB까지)
//   noteServerWrite: 서버가 스스로 쓴 파일 (store onWrite) · blame: 엔진이 고쳤다고 스스로 말한 파일 (tool.paths)
//   end: 다시 떠서 비교 → 엔진이 말한 파일은 바로 되돌리고(지금 내용은 after/로), 누가 고쳤는지 모르는 변경은 「보호」 결정 카드
//   같은 때에 CLI 실행이 여럿이면 사본 하나를 함께 쓰고(참조 수), 카드는 마지막 실행이 끝날 때 한 번만.
//   지우지 않는다: 되돌릴 때 지금 내용은 <guard>/after/에 옮겨 둔다. 30일 지난 guard 폴더는 휴지통 도우미로.
import fs from 'node:fs';
import path from 'node:path';

export const GUARD_DIRS = ['작업', '결정', '기억'];
// 서버·예약 작업이 store를 거치지 않고 늘 덧붙이는 기억 파일 (배움·세션 지시·일정비서) — 감시하지 않는다
const ROUTINE = /^기억\/(배움-|세션지시-|일정비서-)/;
const DAY = 86_400_000;
export const GUARD_OPTIONS = ['되돌린다', '그대로 둔다'];

const pad = (n) => String(n).padStart(2, '0');
const stampOf = (d) => `${pad(d.getFullYear() % 100)}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}${String(d.getMilliseconds()).padStart(3, '0')}`;
const posix = (p) => p.split(path.sep).join('/');

export function createVaultGuard({ store, dataDir, trash = null, now = () => new Date(), maxFiles = 2000, maxBytes = 20 * 1024 * 1024, emit = () => {} }) {
  const root = store.root;
  const guardRoot = path.join(dataDir, 'guard');
  let cur = null;

  const abs = (rel) => path.join(root, ...rel.split('/'));
  const relOf = (p) => {
    const r = path.relative(root, path.resolve(String(p)));
    if (!r || r.startsWith('..') || path.isAbsolute(r)) return null;
    const rel = posix(r);
    return GUARD_DIRS.some((d) => rel.startsWith(`${d}/`)) ? rel : null;
  };
  function list() {
    const out = new Map();
    const walk = (dir) => {
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile() && !e.name.endsWith('.tmp')) {
          const rel = posix(path.relative(root, p));
          if (ROUTINE.test(rel)) continue;
          try { const st = fs.statSync(p); out.set(rel, { size: st.size, mtime: st.mtimeMs }); } catch { /* 사이에 사라짐 */ }
        }
      }
    };
    for (const d of GUARD_DIRS) walk(path.join(root, d));
    return out;
  }
  function copyIn(rel) {
    if (!cur || cur.copied.has(rel)) return;
    const info = cur.before.get(rel);
    if (!info || cur.copied.size >= maxFiles || cur.bytes + info.size > maxBytes) return;
    const to = path.join(cur.dir, 'before', ...rel.split('/'));
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(abs(rel), to);
      cur.copied.add(rel); cur.bytes += info.size;
    } catch { /* 사본 실패 — 「사본 없음」으로 남는다 */ }
  }
  function copyTask(taskId) {
    copyIn(`작업/${taskId}.md`);
    try { for (const d of store.listDecisions()) if (String(d.task ?? '').includes(taskId)) copyIn(`결정/${d.id}.md`); } catch { /* 목록 실패 */ }
  }

  function begin(taskId) {
    if (!cur) {
      const t = now();
      cur = { dir: path.join(guardRoot, `${taskId}-${stampOf(t)}`), before: list(), copied: new Set(), bytes: 0, refs: 0, tasks: [], blamed: new Map(), server: new Map() };
      copyTask(taskId);
      const recent = [...cur.before.entries()].filter(([, v]) => t.getTime() - v.mtime < 7 * DAY).sort((a, b) => b[1].mtime - a[1].mtime);
      for (const [rel] of recent) copyIn(rel);
    } else copyTask(taskId);
    cur.refs += 1;
    cur.tasks.push(taskId);
    return cur.dir;
  }

  // 서버가 쓴 파일: rel(보관함 기준 '/' 경로) 또는 절대 경로. 쓴 뒤의 수정 시각을 적어 둔다
  function noteServerWrite(p) {
    if (!cur || !p) return;
    const rel = path.isAbsolute(String(p)) ? relOf(p) : posix(String(p));
    if (!rel || !GUARD_DIRS.some((d) => rel.startsWith(`${d}/`))) return;
    let m;
    try { m = fs.statSync(abs(rel)).mtimeMs; } catch { m = 'gone'; }
    cur.server.set(rel, m);
    // 서버가 쓴 내용 사본 (엔진이 그 뒤에 고치면 이것으로 되돌린다). 지워졌으면 사본을 옆으로 치운다
    const to = path.join(cur.dir, 'server', ...rel.split('/'));
    try {
      if (m === 'gone') { if (fs.existsSync(to)) fs.renameSync(to, `${to}.gone-${Date.now()}`); }
      else { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(abs(rel), to); }
    } catch { /* 사본 실패 — 실행 전 사본으로 되돌린다 */ }
  }
  function blame(taskId, paths = []) {
    if (!cur) return [];
    const hit = [];
    for (const p of paths) {
      const rel = relOf(p);
      if (!rel || ROUTINE.test(rel)) continue;
      if (!cur.blamed.has(taskId)) cur.blamed.set(taskId, new Set());
      cur.blamed.get(taskId).add(rel);
      hit.push(rel);
    }
    return hit;
  }

  function changesOf(g) {
    const now2 = list();
    const out = [];
    const explained = (rel, info) => g.server.has(rel) && (info ? g.server.get(rel) === info.mtime : g.server.get(rel) === 'gone');
    for (const [rel, info] of now2) {
      const b = g.before.get(rel);
      if (b && b.size === info.size && Math.abs(b.mtime - info.mtime) < 2) continue;
      if (explained(rel, info)) continue;
      out.push({ rel, what: b ? '바뀜' : '생김', copy: b ? g.copied.has(rel) : true });
    }
    for (const rel of g.before.keys()) if (!now2.has(rel) && !explained(rel, null)) out.push({ rel, what: '없어짐', copy: g.copied.has(rel) });
    return out;
  }

  // 한 파일을 begin 때로: 지금 내용은 after/로 옮기고(지우지 않음) 사본을 다시 쓴다(수정 시각도 그때로)
  function putBack(dir, c, beforeInfo = null) {
    const now0 = abs(c.rel);
    const after = path.join(dir, 'after', ...c.rel.split('/'));
    const before = path.join(dir, 'before', ...c.rel.split('/'));
    // 서버가 실행 중에 쓴 파일은 서버가 마지막으로 쓴 내용으로 (진행 로그·결과를 잃지 않게), 아니면 실행 전 사본으로
    const server = path.join(dir, 'server', ...c.rel.split('/'));
    const fromServer = fs.existsSync(server);
    const src = fromServer ? server : before;
    if (c.what !== '생김' && !fs.existsSync(src)) return false;
    try {
      if (fs.existsSync(now0)) {
        fs.mkdirSync(path.dirname(after), { recursive: true });
        if (fs.existsSync(after)) fs.renameSync(after, `${after}.${Date.now()}`);
        try { fs.renameSync(now0, after); } catch { fs.copyFileSync(now0, after); fs.unlinkSync(now0); }
      }
      if (c.what !== '생김' || fromServer) {
        fs.mkdirSync(path.dirname(now0), { recursive: true });
        fs.copyFileSync(src, now0);
        if (beforeInfo && !fromServer) { const t = beforeInfo.mtime / 1000; try { fs.utimesSync(now0, t, t); } catch { /* 시각만 */ } }
      }
      return true;
    } catch { return false; }
  }

  // → { restored, unknown, dir, decision }
  async function end(taskId) {
    if (!cur) return null;
    const g = cur;
    const mine = g.blamed.get(taskId) ?? new Set();
    const restored = [];
    for (const c of changesOf(g).filter((x) => mine.has(x.rel))) if (putBack(g.dir, c, g.before.get(c.rel))) restored.push(c.rel);
    if (restored.length) { try { store.refresh?.(); } catch { /* 감시가 다시 읽는다 */ } }
    g.refs -= 1;
    if (g.refs > 0) return { restored, unknown: [], dir: g.dir, decision: null, pending: true };
    cur = null;
    // 마지막 실행이 끝날 때: 누가 고쳤는지 모르는 변경은 되돌리지 않고 카드로 묻는다 (사람이 옵시디언에서 고쳤을 수 있다)
    const unknown = changesOf(g);
    let decision = null;
    if (unknown.length) {
      const prev = (() => { try { return store.readTask(taskId).data.status; } catch { return null; } })();
      const meta = { dir: g.dir, files: unknown, status: prev, tasks: [...new Set(g.tasks)] };
      try { fs.mkdirSync(g.dir, { recursive: true }); fs.writeFileSync(path.join(g.dir, 'report.json'), JSON.stringify(meta, null, 2)); } catch { /* 카드에도 있다 */ }
      const lines = unknown.slice(0, 40).map((c) => `- \`${c.rel}\` — ${c.what}${c.copy ? '' : ' (되돌릴 사본 없음)'}`);
      try {
        decision = await store.createDecision({
          task: taskId, kind: '보호', title: `보관함 보호 폴더가 바뀜: ${unknown.length}개`, options: GUARD_OPTIONS, recommended: null,
          background: [
            `Codex·Antigravity 실행(${meta.tasks.map((t) => `[[${t}]]`).join(' ')}) 동안 보관함의 작업·결정·기억 폴더에서 누가 고쳤는지 모르는 변경이 있었다. 사람이 옵시디언에서 고쳤을 수도 있다.`,
            '', ...lines, unknown.length > 40 ? `- … 외 ${unknown.length - 40}개` : '',
            '', `사본 위치: \`${g.dir}\` (before = 실행 전, 되돌리면 지금 내용은 after 로)`,
            '', '```guard', JSON.stringify(meta), '```',
          ].filter((x) => x !== '').join('\n'),
        });
        emit('decision', { id: decision, task: taskId });
      } catch (e) { console.error('보호 카드 실패:', e.message); }
    }
    return { restored, unknown, dir: g.dir, decision };
  }

  // 「되돌린다」: 카드 본문의 guard 묶음대로 되돌린다 → { restored, missing, status(카드 전 작업 상태) }
  function restore(body) {
    let meta = null;
    try { meta = JSON.parse(String(body ?? '').match(/```guard\s*([\s\S]*?)```/)?.[1] ?? 'null'); } catch { meta = null; }
    if (!meta?.dir || !Array.isArray(meta.files)) return { restored: [], missing: [], status: null };
    const dir = path.resolve(meta.dir);
    if (!dir.startsWith(path.resolve(guardRoot) + path.sep)) return { restored: [], missing: [], status: meta.status ?? null };   // guard 폴더 밖은 손대지 않는다
    const restored = [], missing = [];
    for (const c of meta.files) {
      if (!c?.rel || !relOf(abs(String(c.rel)))) continue;
      (putBack(dir, { rel: String(c.rel), what: c.what }) ? restored : missing).push(c.rel);
    }
    if (restored.length) { try { store.refresh?.(); } catch { /* 감시 */ } }
    return { restored, missing, status: meta.status ?? null };
  }

  // 30일 지난 guard 폴더 → 휴지통 도우미 (지우지 않는다)
  async function cleanup() {
    if (!trash) return 0;
    let n = 0;
    let ents = [];
    try { ents = fs.readdirSync(guardRoot, { withFileTypes: true }); } catch { return 0; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const p = path.join(guardRoot, e.name);
      try { if (now().getTime() - fs.statSync(p).mtimeMs > 30 * DAY) { await trash(p); n++; } } catch { /* 다음에 */ }
    }
    return n;
  }

  return { begin, noteServerWrite, blame, end, restore, cleanup, active: () => !!cur, guardRoot };
}
