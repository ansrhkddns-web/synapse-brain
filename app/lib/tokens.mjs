// Claude 사용량 (ccusage 방식): 이 PC의 Claude Code 대화 기록(~/.claude/projects/*/*.jsonl)에서 assistant 응답의 usage를 모은다.
//   오늘(자정부터) · 최근 5시간 창 · 세션별 · 모델별. 같은 응답이 블록마다 여러 줄로 남으므로 message.id(+requestId)로 한 번만 센다.
//   두뇌 세션도 SDK가 같은 곳에 기록을 남기므로 함께 잡힌다. 돈 대신 토큰으로 보인다(구독이면 금액이 의미 없다).
// 파일은 커진 만큼만 이어 읽는다. 서버가 멈추지 않게:
//   - 처음 보는 파일은 오늘(과 5시간 창) 이전 부분을 건너뛴다 — 기록 줄의 timestamp로 이분 탐색해 읽기 시작할 자리를 찾는다
//   - 한 번에 읽는 양은 BUDGET까지. 남은 것은 잠깐 쉬었다가 뒤에서 이어 읽고, 그동안 snapshot은 partial: true
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { timed } from './timing.mjs';

const CACHE_MS = 30_000;
const WINDOW_MS = 5 * 3600_000;
const CHUNK = 4 * 1024 * 1024;
const BUDGET = 24 * 1024 * 1024;   // 한 차례에 읽는 최대 바이트 (디스크가 바빠도 1초 안팎)
const SEEK_MIN = 2 * 1024 * 1024;  // 이보다 작은 파일은 처음부터 읽는다
const PROBE = 256 * 1024;          // 이분 탐색에서 한 자리마다 읽는 양
const MARGIN_MS = 3600_000;        // 줄 순서가 조금 어긋나도 놓치지 않게 한 시간 앞에서 시작
const KEYS = ['input', 'output', 'cacheRead', 'cacheWrite'];

const startOfDay = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const zero = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, calls: 0 });
const add = (a, u) => { for (const k of KEYS) a[k] += u[k]; a.total += u.input + u.output + u.cacheRead + u.cacheWrite; a.calls += 1; return a; };
const STAMP = /"timestamp":"([^"]{10,40})"/;

// 기록 한 줄 → 사용량 하나 (아니면 null)
export function usageOf(line) {
  if (!line.includes('"usage"')) return null;
  let j;
  try { j = JSON.parse(line); } catch { return null; }
  const m = j.message;
  const u = m?.usage;
  if (j.type !== 'assistant' || !u || !m.id) return null;
  const t = Date.parse(j.timestamp);
  if (!Number.isFinite(t)) return null;
  return {
    key: `${m.id}:${j.requestId ?? ''}`, t, session: j.sessionId ?? null, model: m.model ?? '?',
    input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0,
  };
}

// pos 뒤 첫 온전한 줄들에서 처음 보이는 timestamp (못 찾으면 null)
function stampAfter(fd, pos, size) {
  const n = Math.min(PROBE, size - pos);
  if (n <= 0) return null;
  const buf = Buffer.alloc(n);
  const got = fs.readSync(fd, buf, 0, n, pos);
  let text = buf.toString('utf8', 0, got);
  if (pos > 0) { const nl = text.indexOf('\n'); if (nl < 0) return null; text = text.slice(nl + 1); }
  const t = Date.parse(text.match(STAMP)?.[1] ?? '');
  return Number.isFinite(t) ? t : null;
}

// 큰 파일에서 cutoff 이전 줄을 건너뛴 읽기 시작 자리. 기록은 시간 순으로 쌓이므로 이분 탐색한다.
//   timestamp를 못 찾은 자리는 "새것일 수도"로 보고 앞쪽을 남긴다 (덜 건너뛸 뿐 빠뜨리지는 않는다)
export function seekStart(file, size, cutoff) {
  if (size < SEEK_MIN) return 0;
  const fd = fs.openSync(file, 'r');
  try {
    let lo = 0, hi = size;
    while (hi - lo > SEEK_MIN) {
      const mid = Math.floor((lo + hi) / 2);
      const t = stampAfter(fd, mid, size);
      if (t != null && t < cutoff) lo = mid; else hi = mid;
    }
    return lo;
  } finally { fs.closeSync(fd); }
}

export function createTokens({ projectsDir = path.join(os.homedir(), '.claude', 'projects'), now = () => Date.now(), budget = BUDGET, background = true } = {}) {
  const files = new Map();   // 파일 → { offset, rest, skip }
  const seen = new Map();    // 응답 key → 사용량 (하루치만 들고 있는다)
  const names = new Map();   // 세션 id → 제목
  let cache = null;
  let builtAt = 0;
  let pending = false;       // 아직 다 못 읽은 파일이 있다
  let timer = null;

  // 남은 예산을 돌려준다
  function readFrom(file, st, left, cutoff) {
    let f = files.get(file);
    if (!f || st.size < f.offset) {
      // 처음 보는 파일(또는 줄어든 파일): 오늘 이전 부분은 건너뛴다. 중간에서 시작하면 첫 줄은 잘린 줄이라 버린다
      const start = seekStart(file, st.size, cutoff);
      f = { offset: start, rest: '', skip: start > 0 };
    }
    if (st.size === f.offset) { files.set(file, f); return left; }
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(CHUNK, st.size - f.offset));
      while (f.offset < st.size && left > 0) {
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, st.size - f.offset, left), f.offset);
        if (n <= 0) break;
        f.offset += n;
        left -= n;
        const text = f.rest + buf.toString('utf8', 0, n);
        const lines = text.split('\n');
        f.rest = lines.pop();
        if (f.skip && lines.length) { lines.shift(); f.skip = false; }
        // 조각 경계에서 한글이 잘려도 줄 단위로만 쓰므로, 덜 끝난 줄은 다음 조각과 합친다
        if (f.rest.length > 8 * 1024 * 1024) f.rest = '';   // 비정상적으로 긴 줄(이미지 등)은 버린다
        for (const line of lines) {
          // 세션 이름 (사이드바 제목) — 지금 안 보이는 세션도 이름으로 보이게
          if (line.includes('"custom-title"')) { try { const j = JSON.parse(line); if (j.customTitle && j.sessionId) names.set(j.sessionId, j.customTitle); } catch { /* 깨진 줄 */ } }
          const u = usageOf(line);
          if (u && !seen.has(u.key)) seen.set(u.key, u);
        }
      }
    } finally { fs.closeSync(fd); }
    files.set(file, f);
    if (f.offset < st.size) pending = true;
    return left;
  }

  function scan(t) {
    const day = Math.min(startOfDay(t), t - WINDOW_MS);
    pending = false;
    let left = budget;
    let dirs = [];
    try { dirs = fs.readdirSync(projectsDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return; }
    for (const d of dirs) {
      const dir = path.join(projectsDir, d.name);
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      // 세션 기록 + 서브에이전트 기록(<세션 id>/subagents/agent-*.jsonl — 페이블·탐색 에이전트 등도 실제 사용량이다).
      //   서브에이전트는 부모 세션이 도는 동안에만 생기므로, 오늘 바뀐 세션 기록의 폴더만 들여다본다 (세션 폴더 수백 개를 매번 stat하지 않게)
      const dirsOf = new Set(ents.filter((e) => e.isDirectory()).map((e) => e.name));
      const list = ents.filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => path.join(dir, e.name));
      for (let i = 0; i < list.length; i++) {
        const file = list[i];
        let st;
        try { st = fs.statSync(file); } catch { continue; }
        const sid = path.basename(file, '.jsonl');
        // 부모 기록이 어제부터 조용해도(자정 전에 띄운 서브에이전트가 자정 뒤에 쓰는 경우) 서브에이전트는 본다 — 코덱스 리뷰 #14
        if (!file.includes(`${path.sep}subagents${path.sep}`) && dirsOf.has(sid) && st.mtimeMs >= day - 86400_000) {
          try { for (const n of fs.readdirSync(path.join(dir, sid, 'subagents'))) if (n.endsWith('.jsonl')) list.push(path.join(dir, sid, 'subagents', n)); } catch { /* 서브에이전트 없음 */ }
        }
        if (st.mtimeMs < day) continue;
        if (left <= 0) { const f = files.get(file); if (!f || f.offset < st.size) pending = true; continue; }
        try { left = readFrom(file, st, left, day - MARGIN_MS); } catch { /* 읽다 실패한 파일은 다음에 */ }
      }
    }
    for (const [k, u] of seen) if (u.t < day) seen.delete(k);
  }

  // 다 못 읽었으면 잠깐 쉬었다가 뒤에서 이어 읽는다 (요청이 없어도 따라잡게)
  function catchUp() {
    if (!background || timer || !pending) return;
    timer = setTimeout(() => {
      timer = null;
      cache = null;
      try { build(); } catch { /* 다음에 */ }
    }, 300);
    timer.unref?.();
  }

  function build() {
    const t = now();
    timed('토큰 집계', () => scan(t));
    const day = startOfDay(t);
    const today = zero(), win = zero();
    const bySession = new Map(), byModel = new Map();
    let winStart = null;
    for (const u of seen.values()) {
      if (u.t >= day) {
        add(today, u);
        add(bySession.get(u.session) ?? bySession.set(u.session, { id: u.session, ...zero() }).get(u.session), u);
        add(byModel.get(u.model) ?? byModel.set(u.model, { model: u.model, ...zero() }).get(u.model), u);
      }
      if (u.t >= t - WINDOW_MS) { add(win, u); winStart = winStart == null ? u.t : Math.min(winStart, u.t); }
    }
    cache = {
      at: t, partial: pending, today, window: { ...win, since: winStart ? new Date(winStart).toISOString() : null, hours: 5 },
      sessions: [...bySession.values()].sort((a, b) => b.total - a.total).slice(0, 30).map((s) => ({ ...s, title: names.get(s.id) ?? null })),
      models: [...byModel.values()].sort((a, b) => b.total - a.total),
    };
    builtAt = now();   // 캐시 나이는 다 만든 시각부터 (응답의 at은 시작 시각 그대로)
    catchUp();
    return cache;
  }

  function snapshot({ titles = new Map() } = {}) {
    const t = now();
    // 자정을 넘기면 캐시를 버린다 (어제 합계를 오늘 것으로 내주지 않게 — 코덱스 리뷰 #3)
    const c = cache && t - builtAt < CACHE_MS && startOfDay(cache.at) === startOfDay(t) ? cache : build();
    return titles.size ? { ...c, sessions: c.sessions.map((s) => ({ ...s, title: titles.get(s.id) ?? s.title })) } : c;
  }

  const stop = () => { if (timer) clearTimeout(timer); timer = null; };
  return { snapshot, stop };
}
