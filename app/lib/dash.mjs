// 데스크 대시보드 집계 (기획서 app/docs/데스크대시보드/기획서_v1.md §4·§6·§7)
//   보관함은 store.files()(이미 읽어 둔 캐시)로만 본다 — 파일을 따로 동기로 읽지 않는다.
//   JSON 곁자료(일정비서 모음·완료, 토큰 일별)는 수정 시각이 바뀔 때만 비동기로 다시 읽는다.
//   진행 로그 줄은 "- HH:MM"뿐이라 날짜는 추정한다(lib/timeline.mjs와 같은 규칙) — meta.dateInference: "추정".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildTimeline } from './timeline.mjs';
import { weekBounds } from './autokpi.mjs';
import { keysOf } from './today.mjs';
import { parseSchedule, nextFor } from './schedule.mjs';
import { timed } from './timing.mjs';
import { lineHash } from './eventlog.mjs';

const pad = (n) => String(n).padStart(2, '0');
export const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const atOf = (d) => `${dayOf(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const addDays = (day, n) => { const d = new Date(`${day}T00:00`); d.setDate(d.getDate() + n); return dayOf(d); };
const minOf = (at) => Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16));
const isWeekend = (day) => [0, 6].includes(new Date(`${day}T00:00`).getDay());
const OPEN = ['대기예약', '실행중', '결정대기', '검수'];
const GOALS = [10, 25, 50, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 7500, 10000];

// ── 사건 종류 (§4.2) ──
export function eventKind(text, bundle) {
  if (bundle) return /^호출 \d\d:\d\d/.test(text) ? 'codex' : null;
  if (/^(사람|사용자): /.test(text)) return /^사람: The app was quit while you were working/.test(text) ? null : 'say';
  if (/^턴 끝/.test(text)) return 'turn';
  if (/^코덱스 턴 끝/.test(text)) return 'codexTurn';
  if (/^코덱스 호출 /.test(text)) return 'codex';
  if (/^판정 완료/.test(text)) return 'verdict';
  if (/^결과 제출/.test(text)) return 'submit';
  if (/^결정 요청/.test(text)) return 'ask';
  if (/^작업 생성/.test(text)) return 'create';
  if (/^사용자가 상태 변경/.test(text)) return 'state';
  return null;
}

const runnerOf = (tags = []) => (tags.includes('코덱스호출') ? 'codexBundle' : tags.includes('코덱스') ? 'codex' : tags.includes('바깥세션') ? 'claude' : 'brain');

// 작업 파일 하나의 진행 로그 줄 전부 → 날짜를 바로잡은 사건 (오래된 것이 앞) — 대시보드와 기록(타임라인) 화면이 함께 쓴다
//   1) 사건 장부에 (HH:MM, 내용 해시)가 같은 줄이 있으면 그 날짜 (exact)
//   2) 코덱스 호출 묶음은 태그 cxg-YYMMDD의 날짜 + 줄의 "호출 HH:MM"
//   3) 그 밖엔 작업을 만든 날에서 이어 센 추정 날짜, 단 작업의 updated 날짜를 넘지 않게
export function datedEvents(f, ledger = []) {
  const d = f.data;
  // 장부 짝짓기: (HH:MM, 내용 해시)별 줄 (오래된 것이 앞). 진행 로그를 **최신 줄부터** 훑으며 같은 열쇠의 가장 늦은 장부 줄을 가져간다.
  //   장부는 어느 날부터 쌓이기 시작하므로, 뒤에서부터 짝지어야 장부 전의 옛 줄이 새 장부 줄을 가로채지 않는다 (코덱스 리뷰 #8).
  //   열쇠별 대기열이라 한 번 훑기로 끝난다 (#7 — 예전엔 줄마다 장부 전체를 훑었다)
  const queues = new Map();
  for (const r of [...ledger].sort((a, b) => String(a.t).localeCompare(String(b.t)))) {
    const k = `${r.hm}|${r.h}`;
    (queues.get(k) ?? queues.set(k, []).get(k)).push(r);
  }
  const exactAt = (hm, text) => {
    if (!queues.size) return null;
    const q = queues.get(`${hm}|${lineHash(text)}`);
    const r = q?.pop();
    return r ? String(r.t).slice(0, 16) : null;
  };
  const tags = (d.tags ?? []).map(String);
  const bundle = tags.includes('코덱스호출');
  const upDay = typeof d.updated === 'string' ? d.updated.slice(0, 10) : null;
  const bundleDay = (() => {
    const t = tags.find((x) => /^cxg-\d{6}/.test(x));
    if (t) return `20${t.slice(4, 6)}-${t.slice(6, 8)}-${t.slice(8, 10)}`;
    const m = String(d.title ?? '').match(/코덱스 호출 · (\d\d)-(\d\d)/);
    return m && typeof d.created === 'string' ? `${d.created.slice(0, 4)}-${m[1]}-${m[2]}` : null;
  })();
  const out = [];
  // buildTimeline은 최신이 앞 — 그 순서 그대로 짝짓고 끝에 뒤집는다
  for (const e of buildTimeline([f])) {
    const exact = bundle ? null : exactAt(e.at.slice(11, 16), e.text);
    let at = exact ?? e.at;
    const call = bundle ? e.text.match(/^호출 (\d\d:\d\d)/) : null;
    if (call && bundleDay) at = `${bundleDay}T${call[1]}`;
    else if (!exact && upDay && at.slice(0, 10) > upDay) at = `${upDay}${at.slice(10)}`;
    // 세션에 붙은 코덱스 호출 줄은 적힌 때가 아니라 호출한 때로 (적힌 시각보다 늦으면 전날 호출 — 코덱스 리뷰 #11)
    const attached = !bundle ? e.text.match(/^코덱스 호출 (\d\d:\d\d)/) : null;
    if (attached) {
      const day = attached[1] > at.slice(11, 16) ? (() => { const x = new Date(`${at.slice(0, 10)}T00:00`); x.setDate(x.getDate() - 1); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; })() : at.slice(0, 10);
      at = `${day}T${attached[1]}`;
    }
    out.push({ ...e, at, exact: !!exact || !!(call && bundleDay) });
  }
  return out.reverse();
}

// 여러 작업 파일 → 기록 화면용 사건 (최신이 위) — lib/timeline.mjs의 buildTimeline에 날짜 바로잡기를 더한 것
export function correctedTimeline(files, ledgerByTask = new Map()) {
  const events = [];
  for (const f of files) {
    if (f.data?.type !== '작업' || typeof f.data.created !== 'string' || String(f.rel ?? '').startsWith('템플릿/')) continue;
    events.push(...datedEvents(f, ledgerByTask.get(f.data.id) ?? []));
  }
  events.sort((a, b) => b.at.localeCompare(a.at) || a.task.localeCompare(b.task) || b.seq - a.seq);
  return events;
}

// 작업 파일 하나 → 파생 값 (§4.3)
// ledger: 사건 장부의 이 작업 줄들 [{ t, hm, h }] — (HH:MM, 내용 해시)가 같은 줄이 있으면 그 날짜를 쓴다(exact)
// humanStart: 작업을 연 말 자체가 사람의 지시인가 — 바깥 세션(첫 말은 「지시」 칸에만 있다)·화면에서 시킨 두뇌 작업.
//   그러면 "작업 생성" 줄을 지시 1번으로도 센다 (코덱스 리뷰 #12 — 한 번 시키고 끝난 세션이 지시 0번으로 잡히던 것)
export function deriveTask(f, ledger = [], humanStart = null) {
  const d = f.data;
  const runner = runnerOf((d.tags ?? []).map(String));
  const bundle = runner === 'codexBundle';
  const firstSay = humanStart ?? (runner === 'claude' || runner === 'codex');
  const events = [];
  let created = false;
  for (const e of datedEvents(f, ledger)) {
    const kind = eventKind(e.text, bundle);
    if (kind) events.push({ at: e.at, kind, exact: e.exact || bundle });
    if (kind === 'create' && firstSay && !created) { events.push({ at: e.at, kind: 'say', exact: true, first: true }); created = true; }
  }
  events.sort((a, b) => a.at.localeCompare(b.at));
  const count = (k) => events.filter((e) => k.includes(e.kind)).length;
  const first = events[0]?.at ?? d.created ?? null;
  const last = events.at(-1)?.at ?? null;
  // 끝낸 때: 나중에 붙은 코덱스 호출 줄은 빼고 마지막 사건 (끝난 뒤 붙은 호출이 완료일을 미루지 않게 — 코덱스 리뷰 #11)
  const lastWork = events.filter((e) => e.kind !== 'codex').at(-1)?.at ?? null;
  const doneAt = d.status === '완료' ? (lastWork ?? last ?? (typeof d.updated === 'string' ? d.updated : null)) : null;
  const spanMin = first && last ? Math.max(0, Math.round((new Date(last) - new Date(first)) / 60000)) : 0;
  return {
    id: d.id, title: d.title ?? d.id, dept: d.dept ?? null, unit: d.unit ?? null, status: d.status, runner, bundle,
    startAt: d.created ?? null, doneAt, schedule: d.schedule ?? null,
    says: count(['say']), turns: count(['turn', 'codexTurn']), codexCalls: count(['codex']), spanMin,
    activeDays: new Set(events.map((e) => e.at.slice(0, 10))).size, events,
  };
}

// 기억 기록에서 날짜별 사실 (판정·결정·배움)
function memoryFacts(files) {
  const verdicts = [];      // { at, kind: 완료|다시|취소 }
  const decidedAt = new Map();   // 결정 id → 사람이 고른 때 'YYYY-MM-DDTHH:MM' (주인말의 결정 줄)
  const ordered = new Set();     // 사람이 화면에서 시킨 작업 id (주인말의 지시 줄)
  const learned = new Map();     // 날짜 → 줄 수
  for (const f of files) {
    const t = f.data?.type;
    const date = typeof f.data?.date === 'string' ? f.data.date : (f.name.match(/(\d{4}-\d{2}-\d{2})$/)?.[1] ?? null);
    if (!date) continue;
    if (t === '검수판정') {
      for (const m of f.body.matchAll(/^- (\d\d:\d\d) \*\*(완료|다시 열기|다시|취소)\*\*/gm)) verdicts.push({ at: `${date}T${m[1]}`, kind: m[2].startsWith('다시') ? '다시' : m[2] });
    } else if (t === '주인말') {
      for (const m of f.body.matchAll(/^- (\d\d:\d\d) \*\*결정\*\* \[\[(D-\d{6}-\d{3})\]\]/gm)) if (!decidedAt.has(m[2])) decidedAt.set(m[2], `${date}T${m[1]}`);
      for (const m of f.body.matchAll(/^- \d\d:\d\d \*\*지시\*\* \[\[(W-\d{6}-\d{3})\]\]/gm)) ordered.add(m[1]);
    } else if (t === '배움') {
      learned.set(date, (learned.get(date) ?? 0) + (f.body.match(/^- /gm) ?? []).length);
    }
  }
  return { verdicts, decidedAt, ordered, learned };
}

// 가동 시간: 사건 시각을 15분 간격으로 잇고 구간 길이를 더한다 (최소 1분)
export function activeMinutes(ats) {
  const ms = [...ats].map((a) => new Date(a).getTime()).sort((a, b) => a - b);
  let total = 0, s = null, e = null;
  for (const t of ms) {
    if (s == null) { s = e = t; continue; }
    if (t - e <= 15 * 60000) { e = t; continue; }
    total += Math.max(1, Math.round((e - s) / 60000)); s = e = t;
  }
  if (s != null) total += Math.max(1, Math.round((e - s) / 60000));
  return total;
}

// 스트릭 (§6.1): 평일은 이어져야 하고, 쉰 주말은 건너뛰고, 일한 주말은 +1. 오늘 아직이면 어제까지로
export function streakOf(worked, today, firstDay) {
  const walk = (from) => {
    let n = 0;
    for (let d = from; d >= firstDay; d = addDays(d, -1)) {
      if (worked.has(d)) n++;
      else if (!isWeekend(d)) break;
    }
    return n;
  };
  const todayCounted = worked.has(today);
  const current = todayCounted ? walk(today) : walk(addDays(today, -1));
  // 역대 최장: 날마다 거꾸로 걷는 대신 앞으로 한 번 훑는다
  let best = 0, run = 0;
  for (let d = firstDay; d <= today; d = addDays(d, 1)) {
    if (worked.has(d)) { run++; best = Math.max(best, run); } else if (!isWeekend(d) && d !== today) run = 0;
  }
  return { current, best: Math.max(best, current), todayCounted };
}

const median = (xs) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const quartiles = (xs) => { const s = [...xs].sort((a, b) => a - b); if (!s.length) return [1, 2, 3]; const q = (p) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; return [Math.max(1, q(0.25)), Math.max(1, q(0.5)), Math.max(1, q(0.75))]; };

// ── 기간 (§4.4) ──
export function rangeOf(key, now, firstDay) {
  const today = dayOf(now);
  const nowAt = atOf(now);
  const back = (days) => { const d = new Date(now); d.setDate(d.getDate() - days); return atOf(d); };
  if (key === 'today') return { key, from: `${today}T00:00`, to: nowAt, prevFrom: `${addDays(today, -1)}T00:00`, prevTo: back(1), spark: 'hour' };
  if (key === '30d') return { key, from: `${addDays(today, -29)}T00:00`, to: nowAt, prevFrom: `${addDays(today, -59)}T00:00`, prevTo: `${addDays(today, -30)}T23:59`, spark: 'day30' };   // 직전 30일은 이번 30일 시작 1분 전까지 (경계 자정이 두 번 세지지 않게 — 코덱스 리뷰 #16)
  if (key === 'all') return { key, from: `${firstDay}T00:00`, to: nowAt, prevFrom: null, prevTo: null, spark: 'week' };
  const { thisWeek, lastWeek } = weekBounds(now.getTime());
  return { key: 'week', from: thisWeek, to: nowAt, prevFrom: lastWeek, prevTo: back(7), spark: 'week7' };
}
const inR = (at, from, to) => at != null && at >= from && at <= to;

// ── 코어: 파일 목록 → 작업 파생 + 기억 사실 (판이 바뀔 때만) ──
export function buildCore(filesIn, memo = new Map(), ledger = new Map()) {
  const files = filesIn.filter((f) => !String(f.rel ?? '').startsWith('템플릿/'));   // 틀(W-YYMMDD-NNN·2026-01-01)은 실제 기록이 아니다
  const facts = memoryFacts(files);
  const tasks = [];
  const seen = new Set();
  for (const f of files) {
    if (f.data?.type !== '작업' || typeof f.data.created !== 'string') continue;
    seen.add(f.rel);
    const rows = ledger.get(f.data.id) ?? [];
    // 화면에 보이는 값(제목 포함)과 장부·사람 지시 여부가 바뀌면 다시 센다 (코덱스 리뷰 #15 — 같은 분에 제목만 고친 것이 남던 것)
    const human = facts.ordered.has(f.data.id) ? true : null;
    const key = `${f.body.length}|${f.data.updated}|${f.data.status}|${f.data.dept}|${f.data.unit}|${f.data.title}|${(f.data.tags ?? []).join(',')}|${rows.length}|${human}`;
    let m = memo.get(f.rel);
    if (!m || m.key !== key) { m = { key, derived: deriveTask(f, rows, human) }; memo.set(f.rel, m); }
    tasks.push(m.derived);
  }
  for (const k of memo.keys()) if (!seen.has(k)) memo.delete(k);
  const decisions = files.filter((f) => f.data?.type === '결정').map((f) => f.data);
  const depts = files.filter((f) => f.data?.type === '부서').map((f) => f.data).sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
  const cards = files.filter((f) => f.data?.type === '기억카드' && f.data.status === '사용').length;
  return { tasks, decisions, depts, cards, facts };
}

// ── 보기: 코어 + 곁자료 + 기간·부서 → 응답 (§7.2) ──
export function buildView(core, extras, { range: rangeKey = 'week', dept = null, now = new Date() } = {}) {
  const today = dayOf(now);
  const all = core.tasks.filter((t) => !dept || t.dept === dept);
  const work = all.filter((t) => !t.bundle);
  const events = [];
  for (const t of all) for (const e of t.events) events.push({ ...e, task: t });
  const schedAts = dept ? [] : (extras.cleared ?? []).map((x) => x.at).filter(Boolean);
  const firstDay = [...events.map((e) => e.at.slice(0, 10)), ...work.map((t) => (t.startAt ?? '').slice(0, 10)).filter(Boolean)].sort()[0] ?? today;
  const r = rangeOf(rangeKey, now, firstDay);

  // 날짜 표 (첫 날~오늘)
  const dayMap = new Map();
  for (let d = firstDay; d <= today; d = addDays(d, 1)) dayMap.set(d, { d, says: 0, turns: 0, codex: 0, done: 0, created: 0, touched: 0, activeMin: 0, schedDone: 0, decided: 0, learned: 0, byDept: {} });
  const row = (d) => dayMap.get(d);
  const activeAts = new Map();
  const touched = new Map();
  for (const e of events) {
    const x = row(e.at.slice(0, 10)); if (!x) continue;
    const dep = e.task.dept ?? '(없음)';
    if (e.kind === 'say') { x.says++; (x.byDept[dep] ??= { done: 0, says: 0 }).says++; }
    if (e.kind === 'turn' || e.kind === 'codexTurn') x.turns++;
    if (e.kind === 'codex') x.codex++;
    if (e.kind === 'say' || e.kind === 'turn') (activeAts.get(x.d) ?? activeAts.set(x.d, []).get(x.d)).push(e.at);
    if (!e.task.bundle) (touched.get(x.d) ?? touched.set(x.d, new Set()).get(x.d)).add(e.task.id);
  }
  for (const [d, ats] of activeAts) row(d).activeMin = activeMinutes(ats);
  for (const [d, s] of touched) row(d).touched = s.size;
  for (const t of work) {
    if (t.doneAt) { const x = row(t.doneAt.slice(0, 10)); if (x) { x.done++; (x.byDept[t.dept ?? '(없음)'] ??= { done: 0, says: 0 }).done++; } }
    const c = row((t.startAt ?? '').slice(0, 10)); if (c) c.created++;
  }
  for (const at of schedAts) { const x = row(String(at).slice(0, 10)); if (x) x.schedDone++; }
  if (!dept) {
    for (const dec of core.decisions) if (dec.status === '결정됨') { const x = row(String(core.facts.decidedAt.get(dec.id) ?? dec.created ?? '').slice(0, 10)); if (x) x.decided++; }
    for (const [d, n] of core.facts.learned) { const x = row(d); if (x) x.learned += n; }
  }
  const days = [...dayMap.values()];

  // 합계 (기간·직전 기간)
  const sum = (from, to) => {
    if (!from) return null;
    const ev = events.filter((e) => inR(e.at, from, to));
    return {
      done: work.filter((t) => inR(t.doneAt, from, to)).length,
      says: ev.filter((e) => e.kind === 'say').length,
      turns: ev.filter((e) => e.kind === 'turn' || e.kind === 'codexTurn').length,
      activeMin: (() => { const by = new Map(); for (const e of ev) if (e.kind === 'say' || e.kind === 'turn') (by.get(e.at.slice(0, 10)) ?? by.set(e.at.slice(0, 10), []).get(e.at.slice(0, 10))).push(e.at); let n = 0; for (const a of by.values()) n += activeMinutes(a); return n; })(),
      schedDone: schedAts.filter((a) => inR(String(a), from, to)).length,
      codex: ev.filter((e) => e.kind === 'codex').length,
    };
  };
  const cur = sum(r.from, r.to), prev = sum(r.prevFrom, r.prevTo);
  const spark = (key) => {
    if (r.spark === 'hour') {
      const out = Array(24).fill(0);
      const pick = { done: () => work.filter((t) => inR(t.doneAt, r.from, r.to)).map((t) => t.doneAt), schedDone: () => schedAts.filter((a) => inR(String(a), r.from, r.to)) };
      const ats = pick[key] ? pick[key]() : events.filter((e) => inR(e.at, r.from, r.to) && (key === 'says' ? e.kind === 'say' : key === 'turns' ? (e.kind === 'turn' || e.kind === 'codexTurn') : key === 'codex' ? e.kind === 'codex' : (e.kind === 'say' || e.kind === 'turn'))).map((e) => e.at);
      for (const a of ats) out[Number(String(a).slice(11, 13))] += key === 'activeMin' ? 0 : 1;
      if (key === 'activeMin') { const byH = new Map(); for (const a of ats) (byH.get(a.slice(11, 13)) ?? byH.set(a.slice(11, 13), []).get(a.slice(11, 13))).push(a); for (const [h, a] of byH) out[Number(h)] = activeMinutes(a); }
      return out;
    }
    const pickDays = r.spark === 'week7' ? Array.from({ length: 7 }, (_, i) => addDays(r.from.slice(0, 10), i)) : r.spark === 'day30' ? Array.from({ length: 30 }, (_, i) => addDays(today, i - 29)) : null;
    if (pickDays) return pickDays.map((d) => (d > today ? null : row(d)?.[key] ?? 0));
    // 전체: 주(월요일 시작)마다 합
    const weeks = new Map();
    for (const x of days) { const w = weekBounds(new Date(`${x.d}T12:00`).getTime()).thisWeek.slice(0, 10); weeks.set(w, (weeks.get(w) ?? 0) + x[key]); }
    return [...weeks.values()];
  };
  const totals = { sparkUnit: r.spark === 'hour' ? 'hour' : r.spark === 'week' ? 'week' : 'day' };
  for (const k of ['done', 'says', 'turns', 'activeMin', 'schedDone', 'codex']) totals[k] = { value: cur[k], prev: prev ? prev[k] : null, spark: spark(k) };

  // W2 잔디 농도
  const worked = days.filter((x) => x.says > 0);
  const heat = { breaks: quartiles(worked.map((x) => x.says)) };

  // W4 일의 종류: 기간 안에 사건이 있는 작업
  const movedIds = new Set(events.filter((e) => !e.task.bundle && inR(e.at, r.from, r.to)).map((e) => e.task.id));
  const moved = work.filter((t) => movedIds.has(t.id));
  const saysIn = (t) => t.events.filter((e) => e.kind === 'say' && inR(e.at, r.from, r.to)).length;
  const deptRows = core.depts.map((dd) => {
    const ts = moved.filter((t) => t.dept === dd.name);
    return { name: dd.name, color: dd.color ?? null, tasks: ts.length, says: ts.reduce((n, t) => n + saysIn(t), 0), done: work.filter((t) => t.dept === dd.name && inR(t.doneAt, r.from, r.to)).length };
  }).filter((x) => x.tasks > 0 || x.done > 0);
  const unitMap = new Map();
  for (const t of moved) { const k = `${t.dept}|${t.unit ?? ''}`; const u = unitMap.get(k) ?? unitMap.set(k, { dept: t.dept, name: t.unit ?? '(하위 없음)', tasks: 0, says: 0 }).get(k); u.tasks++; u.says += saysIn(t); }
  const unitsAll = [...unitMap.values()];
  const units = [...unitsAll.filter((u) => u.name !== '(하위 없음)').sort((a, b) => b.tasks - a.tasks || b.says - a.says).slice(0, 6), ...unitsAll.filter((u) => u.name === '(하위 없음)').reduce((acc, u) => { if (!acc.length) acc.push({ dept: null, name: '(하위 없음)', tasks: 0, says: 0 }); acc[0].tasks += u.tasks; acc[0].says += u.says; return acc; }, [])];

  // W5 처리 방식
  const target = work.filter((t) => inR(t.doneAt, r.from, r.to));
  const bucket = (lo, hi) => target.filter((t) => t.says >= lo && t.says <= hi).length;
  const verdicts = { 완료: 0, 다시: 0, 취소: 0 };
  if (!dept) for (const v of core.facts.verdicts) if (inR(v.at, r.from, r.to)) verdicts[v.kind]++;
  const how = {
    target: target.length,
    saysBuckets: [{ label: '0~1번', n: bucket(0, 1) }, { label: '2~5번', n: bucket(2, 5) }, { label: '6~20번', n: bucket(6, 20) }, { label: '21번 이상', n: bucket(21, Infinity) }],
    runners: [{ key: 'claude', label: 'Claude 세션' }, { key: 'brain', label: '두뇌 세션' }, { key: 'codex', label: 'Codex 세션' }].map((x) => ({ ...x, n: target.filter((t) => t.runner === x.key).length })),
    codexCalls: cur.codex,
    verdicts: dept ? null : verdicts,
    median: target.length >= 3 ? { says: median(target.map((t) => t.says)), turns: median(target.map((t) => t.turns)), spanMin: median(target.map((t) => t.spanMin)) } : null,
  };

  // W7 해야 할 일
  // 일정비서와 같은 규칙: 완료 기록의 열쇠 + 그 기록의 링크·원제목으로 만든 열쇠 (코덱스 리뷰 #18)
  const clearedKeys = new Set((extras.cleared ?? []).flatMap((c) => [c.key, ...keysOf({ ...c, id: null, title: c.raw ?? c.title })]));
  const feed = extras.feed;
  const items = (feed?.items ?? []).filter((x) => x.done !== true && !keysOf(x).some((k) => clearedKeys.has(k))).map((x) => {
    const due = /^\d{4}-\d{2}-\d{2}/.test(String(x.due ?? '')) ? String(x.due).slice(0, 10) : null;
    const dday = due ? Math.round((new Date(`${due}T00:00`) - new Date(`${today}T00:00`)) / 86400000) : null;
    return { id: String(x.id ?? x.url ?? x.title), source: x.source ?? '기타', kind: x.kind ?? null, target: x.target ?? null, title: x.title ?? '', due, dday, url: x.url ?? null };
  }).sort((a, b) => (a.dday ?? 9999) - (b.dday ?? 9999));
  const buckets = [{ key: 'late', label: '지남', n: items.filter((x) => x.dday != null && x.dday < 0).length }];
  for (let i = 0; i < 14; i++) { const d = addDays(today, i); buckets.push({ key: d, label: i === 0 ? '오늘' : i === 1 ? '내일' : `${+d.slice(5, 7)}/${+d.slice(8, 10)}`, n: items.filter((x) => x.due === d).length, weekend: isWeekend(d) }); }
  buckets.push({ key: 'later', label: '14일 뒤', n: items.filter((x) => x.dday != null && x.dday >= 14).length });
  buckets.push({ key: 'none', label: '날짜 없음', n: items.filter((x) => x.dday == null).length });
  const scheduled = [];
  for (const t of work.filter((x) => x.status === '대기예약')) {
    try { const rule = parseSchedule(t.schedule); const n = rule ? nextFor({ schedule: t.schedule, last_run: null }, now) : null; if (n) { const d = dayOf(n); if (d <= addDays(today, 13)) scheduled.push({ task: t.id, title: t.title, next: d }); } } catch { /* 예약 형식 오류는 건너뜀 */ }
  }
  const ahead = {
    asOf: feed?.date ?? null,
    counts: { due: items.length, open: work.filter((t) => OPEN.includes(t.status)).length, decisions: core.decisions.filter((x) => x.status === '대기' && (!dept || x.dept === dept)).length },
    buckets, items: items.slice(0, 40), scheduled,
    pipeline: OPEN.map((s) => ({ status: s, n: work.filter((t) => t.status === s).length })),
  };

  // W9 스트릭·기록·이정표
  const workedSet = new Set(worked.map((x) => x.d));
  const st = streakOf(workedSet, today, firstDay);
  const last14 = Array.from({ length: 14 }, (_, i) => { const d = addDays(today, i - 13); return { d, worked: workedSet.has(d), weekend: isWeekend(d), today: d === today }; });
  const { thisWeek, lastWeek } = weekBounds(now.getTime());
  const wkDays = (from) => Array.from({ length: 5 }, (_, i) => addDays(from.slice(0, 10), i));
  const streak = { ...st, last14, week: { worked: wkDays(thisWeek).filter((d) => d <= today && workedSet.has(d)).length, of: 5, prevWorked: wkDays(lastWeek).filter((d) => workedSet.has(d)).length, days: wkDays(thisWeek).map((d) => ({ d, worked: workedSet.has(d), future: d > today })) } };
  const records = [];
  if (worked.length >= 7) {
    const best = (key, label) => { let b = null; for (const x of days) if (x[key] > 0 && (!b || x[key] > b.value)) b = { value: x[key], date: x.d }; const t = row(today)?.[key] ?? 0; return b ? { key, label, value: b.value, date: b.date, today: t, isToday: t > 0 && t >= b.value } : null; };
    const weekly = new Map();
    for (const x of days) { const w = weekBounds(new Date(`${x.d}T12:00`).getTime()).thisWeek.slice(0, 10); weekly.set(w, (weekly.get(w) ?? 0) + x.done); }
    let wb = null; for (const [w, v] of weekly) if (v > 0 && (!wb || v > wb.value)) wb = { value: v, date: w };
    const thisW = weekly.get(thisWeek.slice(0, 10)) ?? 0;
    records.push(...[best('says', '하루 최다 지시'), best('done', '하루 최다 끝낸 일'), best('activeMin', '하루 최장 가동'), wb && { key: 'weekDone', label: '한 주 최다 끝낸 일', value: wb.value, date: wb.date, today: thisW, isToday: thisW > 0 && thisW >= wb.value }].filter(Boolean));
    records.push({ key: 'streak', label: '최장 연속', value: st.best, date: null, today: st.current, isToday: st.current > 0 && st.current >= st.best });
  }
  // 이정표: 누적이 처음 그 값을 넘은 날
  const cum = { tasks: [], says: [], turns: [], done: [] };
  { let a = 0, b = 0, c = 0, d2 = 0; const createdBy = new Map(); for (const t of work) { const k = (t.startAt ?? '').slice(0, 10); createdBy.set(k, (createdBy.get(k) ?? 0) + 1); }
    for (const x of days) { a += createdBy.get(x.d) ?? 0; b += x.says; c += x.turns; d2 += x.done; cum.tasks.push([x.d, a]); cum.says.push([x.d, b]); cum.turns.push([x.d, c]); cum.done.push([x.d, d2]); } }
  const LABEL = { tasks: (g) => `작업 ${g.toLocaleString('ko-KR')}번째`, says: (g) => `지시 ${g.toLocaleString('ko-KR')}번째`, turns: (g) => `턴 ${g.toLocaleString('ko-KR')}번째`, done: (g) => `끝낸 일 ${g.toLocaleString('ko-KR')}건째` };
  const totalOf = { tasks: work.length, says: cum.says.at(-1)?.[1] ?? 0, turns: cum.turns.at(-1)?.[1] ?? 0, done: cum.done.at(-1)?.[1] ?? 0 };
  const next = Object.keys(totalOf).map((k) => { const goal = GOALS.find((g) => g > totalOf[k]) ?? GOALS.at(-1); return { key: k, label: LABEL[k](goal), value: totalOf[k], goal }; }).sort((a, b) => b.value / b.goal - a.value / a.goal).slice(0, 2);
  let passed = null;
  for (const k of Object.keys(cum)) for (const g of GOALS) { const hit = cum[k].find(([, v]) => v >= g); if (hit && (!passed || hit[0] > passed.date || (hit[0] === passed.date && g > passed.goal))) passed = { key: k, label: `${LABEL[k](g)} 넘음`, date: hit[0], goal: g, isToday: hit[0] === today }; }
  const milestones = { next, passed };

  // W11 장부: 기간 안에 끝낸 일 + 지금 열린 일
  const ledger = [...work.filter((t) => OPEN.includes(t.status)), ...target]
    .sort((a, b) => (OPEN.includes(b.status) - OPEN.includes(a.status)) || String(b.doneAt ?? b.startAt).localeCompare(String(a.doneAt ?? a.startAt)))
    .slice(0, 200)
    .map(({ events: _e, bundle: _b, schedule: _s, activeDays: _a, ...t }) => t);

  // ── 주간 마감 카드 (기획서 §9.2-4): 기간 고르개와 상관없이 이번 주(월 0시~지금) vs 지난 주 전체 ──
  const weekly = (() => {
    const wFrom = thisWeek, wTo = atOf(now), pFrom = lastWeek, pTo = thisWeek;
    const pEnd = (() => { const x = new Date(`${thisWeek}`); x.setMinutes(x.getMinutes() - 1); return atOf(x); })();
    const cw = sum(wFrom, wTo), pw = sum(pFrom, pEnd);
    const weekDays = Array.from({ length: 7 }, (_, i) => addDays(thisWeek.slice(0, 10), i));
    const daysRow = weekDays.map((d) => ({ d, done: row(d)?.done ?? 0, says: row(d)?.says ?? 0, worked: workedSet.has(d), weekend: isWeekend(d), future: d > today }));
    // 가장 많이 한 종류: 이번 주에 움직인 작업을 부서·하위로
    const movedW = work.filter((t) => t.events.some((e) => inR(e.at, wFrom, wTo)));
    const top = (keyOf) => { const m = new Map(); for (const t of movedW) { const k = keyOf(t); if (k) m.set(k, (m.get(k) ?? 0) + 1); } return [...m.entries()].sort((a, b) => b[1] - a[1])[0] ?? null; };
    const topDept = top((t) => t.dept);
    const topUnit = top((t) => (t.unit ? `${t.dept} / ${t.unit}` : null));
    // 가장 오래 주고받은 일: 이번 주 지시가 가장 많은 작업
    const saysW = (t) => t.events.filter((e) => e.kind === 'say' && inR(e.at, wFrom, wTo)).length;
    const longest = movedW.map((t) => ({ id: t.id, title: t.title, dept: t.dept, says: saysW(t), status: t.status })).sort((a, b) => b.says - a.says)[0] ?? null;
    // 이번 주에 깬 기록: 이번 주 전까지의 최고보다 이번 주 하루(또는 주) 값이 큰 것
    const broken = [];
    const before = days.filter((x) => x.d < thisWeek.slice(0, 10));
    const inWeek = days.filter((x) => x.d >= thisWeek.slice(0, 10));
    for (const [key, label, show] of [['says', '하루 최다 지시', 'n'], ['done', '하루 최다 끝낸 일', 'n'], ['activeMin', '하루 최장 가동', 'min']]) {
      const prevBest = Math.max(0, ...before.map((x) => x[key]));
      const best = inWeek.reduce((b, x) => (x[key] > (b?.[key] ?? 0) ? x : b), null);
      if (before.length >= 7 && best && best[key] > prevBest && prevBest > 0) broken.push({ key, label, value: best[key], prev: prevBest, date: best.d, unit: show });
    }
    const weekSums = new Map();
    for (const x of before) { const w = weekBounds(new Date(`${x.d}T12:00`).getTime()).thisWeek.slice(0, 10); weekSums.set(w, (weekSums.get(w) ?? 0) + x.done); }
    const prevWeekBest = Math.max(0, ...weekSums.values());
    if (weekSums.size >= 2 && cw.done > prevWeekBest && prevWeekBest > 0) broken.push({ key: 'weekDone', label: '한 주 최다 끝낸 일', value: cw.done, prev: prevWeekBest, date: thisWeek.slice(0, 10), unit: 'n' });
    if (st.current > 0 && st.current >= st.best && st.best > 1 && daysRow.some((x) => x.worked)) broken.push({ key: 'streak', label: '최장 연속', value: st.current, prev: null, date: today, unit: 'day' });
    const skillsW = core.decisions.filter((x) => x.kind === '스킬' && x.status === '결정됨' && [1, 2].includes(Number(x.choice)) && inR(String(core.facts.decidedAt.get(x.id) ?? x.created ?? ''), wFrom, wTo)).length;   // 결정한 때 기준 (코덱스 리뷰 #17)
    const dow = new Date(now).getDay();
    return {
      from: thisWeek.slice(0, 10), to: today,
      // 금요일 18시부터 일요일 끝까지는 W9 자리에 저절로 뜬다
      auto: (dow === 5 && now.getHours() >= 18) || dow === 6 || dow === 0,
      done: { value: cw.done, prev: pw.done }, says: { value: cw.says, prev: pw.says }, turns: { value: cw.turns, prev: pw.turns },
      activeMin: { value: cw.activeMin, prev: pw.activeMin }, schedDone: dept ? null : { value: cw.schedDone, prev: pw.schedDone }, skills: dept ? null : skillsW,
      worked: { weekdays: daysRow.filter((x) => !x.weekend && x.worked).length, weekend: daysRow.filter((x) => x.weekend && x.worked).length, prevWeekdays: streak.week.prevWorked },
      topDept: topDept ? { name: topDept[0], n: topDept[1] } : null, topUnit: topUnit ? { name: topUnit[0], n: topUnit[1] } : null,
      longest: longest && longest.says > 0 ? longest : null, broken, days: daysRow, moved: movedW.length,
    };
  })();

  // ── 2차 ──
  // W6 하루 리듬: 기간 안 내 지시를 요일(월~일) × 시(0~23)에. 가장 붐비는 연속 3시간
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const e of events) {
    if (e.kind !== 'say' || !inR(e.at, r.from, r.to)) continue;
    const dow = (new Date(`${e.at.slice(0, 10)}T00:00`).getDay() + 6) % 7;
    grid[dow][Number(e.at.slice(11, 13))]++;
  }
  let busiest = null;
  grid.forEach((row, dow) => { for (let h = 0; h <= 21; h++) { const n = row[h] + row[h + 1] + row[h + 2]; if (n > 0 && (!busiest || n > busiest.n)) busiest = { dow, from: h, to: h + 3, n }; } });
  const rhythm = { grid, max: Math.max(0, ...grid.flat()), total: grid.flat().reduce((s, v) => s + v, 0), busiest, byDow: grid.map((row) => row.reduce((s, v) => s + v, 0)), byHour: Array.from({ length: 24 }, (_, h) => grid.reduce((s, row) => s + row[h], 0)) };

  // W8 열린 일의 나이: 오늘 − 만든 날
  const ageOf = (t) => Math.max(0, Math.round((new Date(`${today}T00:00`) - new Date(`${String(t.startAt ?? today).slice(0, 10)}T00:00`)) / 86400000));
  const openNow = work.filter((t) => OPEN.includes(t.status)).map((t) => ({ id: t.id, title: t.title, dept: t.dept, unit: t.unit, status: t.status, age: ageOf(t), startAt: t.startAt }));
  const aging = {
    total: openNow.length,
    buckets: [{ key: 'd0', label: '오늘', lo: 0, hi: 0 }, { key: 'd3', label: '1~3일', lo: 1, hi: 3 }, { key: 'd7', label: '4~7일', lo: 4, hi: 7 }, { key: 'd8', label: '8일 이상', lo: 8, hi: Infinity }]
      .map(({ lo, hi, ...b }) => ({ ...b, n: openNow.filter((t) => t.age >= lo && t.age <= hi).length })),
    oldest: [...openNow].sort((a, b) => b.age - a.age || String(a.startAt).localeCompare(String(b.startAt))).slice(0, 3),
    medianAge: openNow.length ? median(openNow.map((t) => t.age)) : null,
  };

  // W12 배움 → 스킬 깔때기 (부서로 거르지 않는다)
  const funnel = dept ? null : (() => {
    const learned = [...core.facts.learned.values()].reduce((s, n) => s + n, 0);
    const states = Object.values(extras.learnState?.items ?? {});
    const grouped = states.filter((x) => x.status === '스킬').length;
    const skillDecisions = core.decisions.filter((x) => x.kind === '스킬');
    const decided = skillDecisions.filter((x) => x.status === '결정됨' && [1, 2].includes(Number(x.choice))).length;
    return {
      stages: [
        { key: 'learned', label: '배움', n: learned, hint: '일하며 남긴 배움 한 줄 (기억/배움-*.md)' },
        { key: 'grouped', label: '스킬로 묶음', n: grouped, hint: '스킬 제안에 묶인 배움 (배움-상태.json)' },
        { key: 'decided', label: '만들기로 결정', n: decided, hint: `스킬 결정 ${skillDecisions.length}건 중 만든다·고쳐서 만든다` },
        { key: 'skills', label: '쓰는 스킬', n: extras.skills ?? 0, hint: '~/.claude/skills 폴더 수' },
      ],
      dropped: states.filter((x) => x.status === '버림').length,
      cards: core.cards ?? 0,
    };
  })();

  // W13 일정 소화: 일정비서 모음에 처음 나타난 날(들어옴) vs 끝난 날(처리) · 날마다 남은 양
  //   끝난 날 = 일정비서 카드에서 넘긴 날(완료·스킵) · 모음에 "끝"으로 뜬 날 · 다음 모음에서 사라진 날 중 가장 이른 날
  //   (카드에서 넘긴 것만 세면 원래 자리(Asana 등)에서 끝낸 일이 남은 양에 계속 쌓인다 — 남은 양이 W7 "남은 마감"과 같아지게)
  const intake = dept ? null : (() => {
    const feeds = extras.feedHistory ?? [];
    if (!feeds.length) return { days: [], totalIn: 0, totalOut: 0, cleared: 0, backlog: 0, since: null };
    const clearedAt = new Map();
    for (const c of extras.cleared ?? []) for (const k of [c.key, ...keysOf({ ...c, id: null, title: c.raw ?? c.title })]) clearedAt.set(k, String(c.at ?? '').slice(0, 10));
    const items = new Map();   // 대표 열쇠 → { first, lastSeen, end, how }
    const ownKey = (x) => keysOf(x)[0];
    feeds.forEach((f, fi) => {
      const here = new Set();
      for (const x of f.items ?? []) {
        const k = ownKey(x); if (!k) continue;
        here.add(k);
        const it = items.get(k) ?? items.set(k, { first: f.date, lastSeen: f.date, end: null, how: null }).get(k);
        it.lastSeen = f.date;
        const c = keysOf(x).map((kk) => clearedAt.get(kk)).filter(Boolean).sort()[0];
        if (c && (!it.end || c < it.end)) { it.end = c; it.how = '카드'; }
        // 사라졌다가 끝나지 않은 채 다시 나타나면 다시 연다 (코덱스 리뷰 #19)
        if (it.how === '사라짐' && x.done !== true) { it.end = null; it.how = null; }
        if (x.done === true && !it.end) { it.end = f.date; it.how = '끝 표시'; }
      }
      // 앞 모음엔 있었는데 이번 모음에 없으면 이날 끝난 것
      if (fi > 0) for (const [k, it] of items) if (!it.end && !here.has(k) && it.lastSeen === feeds[fi - 1].date) { it.end = f.date; it.how = '사라짐'; }
    });
    const inBy = new Map(), outBy = new Map();
    for (const it of items.values()) {
      inBy.set(it.first, (inBy.get(it.first) ?? 0) + 1);
      if (it.end) { const e = it.end < it.first ? it.first : it.end; outBy.set(e, (outBy.get(e) ?? 0) + 1); }
    }
    const since = feeds[0].date;
    const rows = [];
    let backlog = 0;
    for (let d = since; d <= today; d = addDays(d, 1)) {
      const i = inBy.get(d) ?? 0, o = outBy.get(d) ?? 0;
      backlog = Math.max(0, backlog + i - o);
      rows.push({ d, in: i, out: o, backlog, weekend: isWeekend(d) });
    }
    const ended = [...items.values()].filter((x) => x.end);
    return { days: rows.slice(-30), totalIn: items.size, totalOut: ended.length, cleared: ended.filter((x) => x.how === '카드').length, backlog, since };
  })();

  return {
    at: atOf(now), range: r, dept,
    meta: (() => {
      // 날짜가 사건 장부로 정확한 사건의 몫 (기간 안 지시·턴)
      const inRange = events.filter((e) => (e.kind === 'say' || e.kind === 'turn' || e.kind === 'codexTurn') && inR(e.at, r.from, r.to));
      const exact = inRange.filter((e) => e.exact).length;
      const share = inRange.length ? exact / inRange.length : 1;
      return { firstDay, days: days.length, workedDays: worked.length, dateInference: share >= 1 ? '정확' : share <= 0 ? '추정' : '일부 추정', exactShare: Math.round(share * 100), ledgerSince: extras.ledgerSince ?? null, stale: false };
    })(),
    totals, days, heat, depts: deptRows, units, how, ahead, streak, records, milestones, ledger,
    rhythm, aging, funnel, intake, weekly,
    tokensDaily: extras.tokensDaily ?? { since: null, days: [] },
  };
}

// ── 곁자료(JSON) — 수정 시각이 바뀔 때만 비동기로 다시 읽는다 ──
function jsonCache() {
  const memo = new Map();
  return async (file) => {
    let st; try { st = await fs.promises.stat(file); } catch { memo.delete(file); return null; }
    const m = memo.get(file);
    if (m && m.mtime === st.mtimeMs) return m.data;
    let data = null;
    try { data = JSON.parse(await fs.promises.readFile(file, 'utf8')); } catch { data = null; }
    memo.set(file, { mtime: st.mtimeMs, data });
    return data;
  };
}

export function createDash({ store, root, tokenlog = null, eventlog = null, now = () => new Date(), skillsDir = path.join(os.homedir(), '.claude', 'skills') }) {
  const memo = new Map();
  const readJson = jsonCache();
  let core = null, coreFiles = null, coreAt = 0;
  const views = new Map();
  let extras = { cleared: [], feed: null, feedHistory: [], tokensDaily: null, learnState: null, skills: 0, ledger: new Map(), ledgerRows: 0, ledgerSince: null };
  let coreLedgerRows = -1;
  let extrasAt = 0;
  // 스킬 폴더 수 (~/.claude/skills) — 비동기 readdir, 10분 캐시
  let skills = { n: 0, at: 0 };
  async function skillCount() {
    if (Date.now() - skills.at < 10 * 60_000) return skills.n;
    try {
      const ents = await fs.promises.readdir(skillsDir, { withFileTypes: true });
      skills = { n: ents.filter((e) => e.isDirectory() && !e.name.startsWith('.')).length, at: Date.now() };
    } catch { skills = { n: 0, at: Date.now() }; }
    return skills.n;
  }

  const getCore = () => {
    const files = store.files();
    if (core && files === coreFiles && coreLedgerRows === extras.ledgerRows) return { core, stale: false };
    // 몰아치기 막기: 3초에 한 번까지 (그 사이는 옛 코어)
    if (core && Date.now() - coreAt < 3000) return { core, stale: true };
    core = timed('대시보드 집계', () => buildCore(files, memo, extras.ledger));
    coreFiles = files; coreLedgerRows = extras.ledgerRows; coreAt = Date.now(); views.clear();
    return { core, stale: false };
  };

  async function loadExtras() {
    if (Date.now() - extrasAt < 5000) return extras;
    extrasAt = Date.now();
    const dir = path.join(root, '기억');
    let feedNames = [];
    try { feedNames = (await fs.promises.readdir(dir)).filter((n) => /^일정비서-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort(); } catch { /* 없음 */ }
    const feedName = feedNames.at(-1) ?? null;
    const [cleared, tokensDaily, learnState, skills, ledger, ...feedsRaw] = await Promise.all([
      readJson(path.join(dir, '일정비서-완료.json')),
      tokenlog ? tokenlog.read() : null,
      readJson(path.join(dir, '배움-상태.json')),
      skillCount(),
      eventlog ? eventlog.read() : null,
      ...feedNames.slice(-60).map((n) => readJson(path.join(dir, n))),
    ]);
    const feedHistory = feedNames.slice(-60).map((n, i) => (feedsRaw[i] ? { ...feedsRaw[i], date: feedsRaw[i].date ?? n.slice(5, 15) } : null)).filter(Boolean);
    const feed = feedHistory.find((f) => f.date === feedName?.slice(5, 15)) ?? null;
    const clearedList = Object.entries(cleared?.items ?? {}).map(([key, x]) => ({ key, ...x }));
    const next = { cleared: clearedList, feed, feedHistory, tokensDaily, learnState, skills, ledger: ledger?.byTask ?? new Map(), ledgerRows: ledger?.rows ?? 0, ledgerSince: ledger?.since ?? null };
    // 바뀐 게 있으면 보기 캐시를 버린다 — 토큰은 날마다의 합계 전부를 본다(과거 채우기로 어제 값만 바뀌어도 — 코덱스 리뷰 #15)
    const sig = (x) => JSON.stringify([x.cleared.length, x.cleared.at(-1)?.at, x.feed?.at, x.feedHistory?.length, (x.tokensDaily?.days ?? []).map((y) => `${y.d}:${y.total}`).join(','), Object.values(x.learnState?.items ?? {}).map((y) => y.status).join(','), x.skills]);
    if (sig(next) !== sig(extras)) views.clear();
    extras = next;
    return extras;
  }

  async function view({ range = 'week', dept = null } = {}) {
    const key0 = ['today', 'week', '30d', 'all'].includes(range) ? range : 'week';
    await loadExtras();
    const { core: c, stale } = getCore();
    const t = now();
    const vkey = `${key0}|${dept ?? ''}|${dayOf(t)}|${Math.floor(t.getTime() / 300000)}`;
    let v = views.get(vkey);
    if (!v) {
      v = timed('대시보드 집계', () => buildView(c, extras, { range: key0, dept, now: t }));
      views.set(vkey, v);
      if (views.size > 16) views.delete(views.keys().next().value);
    }
    return stale ? { ...v, meta: { ...v.meta, stale: true } } : v;
  }

  // 작업 id → 끝낸 때 (상단 바 자동 지표가 같은 기준을 쓰게)
  const doneAt = () => new Map(getCore().core.tasks.filter((t) => t.doneAt).map((t) => [t.id, t.doneAt]));

  // 기록(타임라인) 화면용: 날짜를 바로잡은 사건 전부 (최신이 위) — 보관함·장부가 바뀔 때만 다시 만든다
  let tl = null, tlFiles = null, tlRows = -1;
  async function timeline() {
    await loadExtras();
    const files = store.files();
    if (tl && files === tlFiles && tlRows === extras.ledgerRows) return tl;
    tl = timed('기록 만들기', () => correctedTimeline(files, extras.ledger));
    tlFiles = files; tlRows = extras.ledgerRows;
    return tl;
  }

  // 결정 id → 사람이 고른 때 (상단 바 스킬 반영이 결정한 때 기준이 되게)
  const decidedAt = () => getCore().core.facts.decidedAt;

  return { view, doneAt, decidedAt, timeline, invalidate: () => { core = null; views.clear(); tl = null; } };
}
