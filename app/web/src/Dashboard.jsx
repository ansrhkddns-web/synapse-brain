// 데스크 대시보드 (기획서 app/docs/데스크대시보드/기획서_v1.md) — 데스크의 두 번째 탭 #/dash, 부서는 #/dept/<부서>/dash
//   1차 위젯: W1 요약 계기 · W2 활동 잔디 · W3 일별 처리량 · W4 일의 종류 · W5 처리 방식 · W7 해야 할 일 · W9 기록·이정표 · W10 토큰 연료계 · W11 작업 장부
//   숫자는 전부 GET /api/dash가 보관함에서 센 것. 화면은 그리기만 한다. 읽기 전용 — 행동은 「지금」 탭에서.
import { cloneElement, useEffect, useMemo, useRef, useState } from 'react';
import { api, subscribe } from './api.js';
import { Diverge, Donut, DotScale, Heat, Meter, RhythmGrid, Spark, SplitBar, StackBars, TipLayer, niceMax, tipProps } from './charts.jsx';

export const RANGES = [{ key: 'today', label: '오늘' }, { key: 'week', label: '이번 주' }, { key: '30d', label: '30일' }, { key: 'all', label: '전체' }];
const WEEK = '일월화수목금토';
const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('ko-KR') : n ?? '—');
export const dur = (min) => {
  if (min == null) return '—';
  if (min < 60) return `${min}분`;
  if (min < 60 * 24 * 2) { const h = Math.floor(min / 60), m = min % 60; return m ? `${h}h ${String(m).padStart(2, '0')}m` : `${h}h`; }
  return `${Math.round(min / 1440)}일`;
};
const tok = (n) => {
  if (!(n > 0)) return '0';
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1e3).toPrecision(3)}K`;
  if (n < 1e9) return `${(n / 1e6).toPrecision(3)}M`;
  return `${(n / 1e9).toPrecision(3)}B`;
};
const md = (d) => (d ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}` : '');
const mdw = (d) => (d ? `${md(d)} (${WEEK[new Date(`${d}T00:00`).getDay()]})` : '');
const at = (s) => (s ? `${md(s)} ${s.slice(11, 16)}` : '');
const SRC_COLOR = { Asana: 'var(--accent)', 슬랙: 'var(--s-work)', 지시방: 'var(--s-wait)', 캘린더: 'var(--s-done)' };
const RUNNER = { claude: 'Claude', brain: '두뇌', codex: 'Codex' };

// ── 데이터: 보일 때만, 바뀌면 5초 묶음으로 다시 ──
export function useDash({ range, dept, active = true, debounce = 5000 }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const key = `${range}|${dept ?? ''}`;
  const keyRef = useRef(key);
  keyRef.current = key;
  useEffect(() => {
    if (!active) return undefined;
    let alive = true, timer = 0;
    const load = () => {
      if (document.hidden) return;
      const want = keyRef.current;
      api.dash(range, dept).then((d) => { if (alive && keyRef.current === want) { setData(d); setError(null); } }).catch((e) => alive && setError(e.message));
    };
    load();
    const soon = () => { clearTimeout(timer); timer = setTimeout(load, debounce); };
    const off = subscribe((name) => { if (name === 'vault' || name === 'task') soon(); });
    const onVis = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVis);
    // 자정을 넘기면 다시
    const n = new Date(); const mid = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 5) - n;
    const midTimer = setTimeout(load, mid);
    return () => { alive = false; clearTimeout(timer); clearTimeout(midTimer); off(); document.removeEventListener('visibilitychange', onVis); };
  }, [key, active, range, dept, debounce]);
  return { data, error };
}

function useTokens(active) {
  const [t, setT] = useState(null);
  useEffect(() => {
    if (!active) return undefined;
    let alive = true;
    const load = () => !document.hidden && api.tokens().then((x) => alive && setT(x)).catch(() => {});
    load();
    const id = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(id); };
  }, [active]);
  return t;
}

// 증감 표시: 증가 ▲(초록) · 감소 ▽(옅게) · 같음/비교 없음은 없음
function Delta({ v, prev }) {
  if (prev == null || v === prev) return null;
  const up = v > prev;
  return <span className={`dl ${up ? 'up' : 'down'}`} title={`직전 기간 ${fmt(prev)}`}>{up ? '▲' : '▽'}{fmt(Math.abs(v - prev))}</span>;
}

// 타일: 머리의 ▾/▸로 접기(접으면 머리 한 줄만, 본문은 그리지 않음) · 정리 모드면 끌기 손잡이와 ↑↓
//   k·folded·onFold·edit·move·drag는 Dashboard가 cloneElement로 붙인다
function Tile({ title, aside, span = 12, className = '', children, id, k, folded = false, onFold, edit = false, move, drag }) {
  return (
    <section className={`dtile s${span} ${className}${folded ? ' folded' : ''}${edit ? ' editing' : ''}${drag?.over === k ? ' drop' : ''}${drag?.from === k ? ' dragging' : ''}`} id={id}
      draggable={edit || undefined}
      onDragStart={edit ? (e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', k); drag.start(k); } : undefined}
      onDragOver={edit ? (e) => { e.preventDefault(); drag.over !== k && drag.enter(k); } : undefined}
      onDrop={edit ? (e) => { e.preventDefault(); drag.drop(k); } : undefined}
      onDragEnd={edit ? () => drag.end() : undefined}>
      <header className="dt-h">
        {onFold && (
          <button className="dt-fold" onClick={onFold} aria-expanded={!folded} aria-label={`${title} ${folded ? '펼치기' : '접기'}`} title={folded ? '펼치기' : '접기'}>{folded ? '▸' : '▾'}</button>
        )}
        <h3>{title}</h3>
        {edit && (
          <span className="dt-move">
            <span className="dt-grip" aria-hidden title="끌어서 옮기기">⋮⋮</span>
            <button onClick={() => move(-1)} aria-label={`${title} 위로`} title="앞으로">↑</button>
            <button onClick={() => move(1)} aria-label={`${title} 아래로`} title="뒤로">↓</button>
          </span>
        )}
        {aside != null && <span className="dt-aside">{aside}</span>}
      </header>
      {!folded && children}
    </section>
  );
}

// 접은 타일·순서는 이 브라우저에 기억 (localStorage) — 못 쓰는 곳이면 그 화면에서만
function useStored(key, init) {
  const [v, setV] = useState(() => { try { const x = JSON.parse(localStorage.getItem(key) ?? 'null'); return x ?? init; } catch { return init; } });
  const set = (next) => setV((cur) => { const val = typeof next === 'function' ? next(cur) : next; try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* 저장 못 해도 됨 */ } return val; });
  return [v, set];
}

const sparkLabels = (unit, n, from) => {
  if (unit === 'hour') return Array.from({ length: 24 }, (_, i) => `${i}시`);
  if (unit === 'week') return Array.from({ length: n }, (_, i) => `${i + 1}번째 주`);
  return Array.from({ length: n }, (_, i) => { const d = new Date(`${from}T00:00`); d.setDate(d.getDate() + i); return `${d.getMonth() + 1}/${d.getDate()} (${WEEK[d.getDay()]})`; });
};

// ── W1 요약 계기 ──
function Totals({ d, ctx, dept, onLedger }) {
  const t = d.totals;
  const from = t.sparkUnit === 'day' ? (d.range.key === '30d' ? d.days.at(-30)?.d ?? d.range.from.slice(0, 10) : d.range.from.slice(0, 10)) : d.range.from.slice(0, 10);
  const tiles = [
    { k: 'done', label: '끝낸 일', unit: '건', go: onLedger },
    { k: 'says', label: '내 지시', unit: '번', go: () => ctx.go({ view: 'timeline', dept }) },
    { k: 'turns', label: '턴', unit: '번', go: () => ctx.go({ view: 'timeline', dept }) },
    { k: 'activeMin', label: '가동 시간', show: dur, go: () => ctx.go({ view: 'timeline', dept }) },
    !dept && { k: 'schedDone', label: '일정 처리', unit: '건', go: () => ctx.open('하위:비서실/일정비서') },
    { k: 'codex', label: 'Codex 호출', unit: '번', go: () => ctx.go({ view: 'timeline', dept }) },
  ].filter(Boolean);
  return (
    <div className="dsum">
      {tiles.map((x) => {
        const v = t[x.k];
        const labels = sparkLabels(t.sparkUnit, v.spark.length, from);
        return (
          <button key={x.k} className="dsum-tile" onClick={x.go} title={`${x.label} — 직전 기간 ${v.prev == null ? '비교 없음' : (x.show ?? fmt)(v.prev)}`}>
            <span className="dsum-l">{x.label}</span>
            <span className="dsum-n"><b key={v.value} className="roll">{(x.show ?? fmt)(v.value)}</b><Delta v={v.value} prev={v.prev} /></span>
            <Spark values={v.spark} labels={labels} unit={x.unit ?? '분'} label={`${x.label} 추이`} />
          </button>
        );
      })}
    </div>
  );
}

// ── W2 활동 잔디 ──
function Grass({ d, ctx, live, narrow }) {
  // 넓은 창은 26주(반년) 폭으로 칸을 키워 타일을 채운다 · 좁은 창은 12주 (기록 전 칸은 테두리만)
  const span = narrow ? 12 : 26;
  const weeks = useMemo(() => {
    const byDay = new Map(d.days.map((x) => [x.d, x]));
    const today = d.days.at(-1)?.d;
    const first = new Date(`${d.days[0]?.d ?? today}T00:00`);
    first.setDate(first.getDate() - ((first.getDay() + 6) % 7));   // 그 주 월요일
    const end = new Date(`${today}T00:00`);
    const start = new Date(end); start.setDate(start.getDate() - ((end.getDay() + 6) % 7) - 7 * (span - 1));
    const s = first < start ? first : start;
    const out = [];
    let lastMonth = -1;
    for (let w = new Date(s); w <= end; w.setDate(w.getDate() + 7)) {
      const days = [];
      for (let i = 0; i < 7; i++) {
        const x = new Date(w); x.setDate(x.getDate() + i);
        const key = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
        const row = byDay.get(key);
        days.push(x > end ? { key, future: true } : { key, v: row ? row.says : null, row, today: key === today });
      }
      const m = w.getMonth();
      out.push({ key: days[0].key, days: days.map((x) => (x.v === null && !x.future ? { ...x, v: null, before: true } : x)), month: m !== lastMonth ? `${m + 1}월` : null });
      lastMonth = m;
    }
    return out;
  }, [d.days, span]);
  const tip = (x) => {
    if (x.before) return `${mdw(x.key)} · 기록 전`;
    const r = x.row;
    return `${mdw(x.key)} · 지시 ${fmt(r?.says ?? 0)} · 턴 ${fmt(r?.turns ?? 0)} · 끝낸 일 ${fmt(r?.done ?? 0)} · 가동 ${dur(r?.activeMin ?? 0)}`;
  };
  const best = d.days.reduce((b, x) => (x.says > (b?.says ?? 0) ? x : b), null);
  return (
    <>
      <div className="grass-wrap">
        <Heat weeks={weeks} breaks={d.heat.breaks} cell={narrow ? 13 : 16} pulseToday={live > 0} tip={tip}
          label={`날마다 내 지시 수 잔디, 일한 날 ${d.meta.workedDays}일${best ? `, 가장 많은 날 ${mdw(best.d)} ${best.says}번` : ''}`}
          onPick={(x) => ctx.go({ view: 'timeline', date: x.key })} />
      </div>
      <div className="grass-foot">
        {d.meta.workedDays === 0 ? <span>첫 지시를 내리면 첫 칸이 켜집니다</span>
          : <span>일한 날 <b className="mono">{d.meta.workedDays}</b>일 · {md(d.meta.firstDay)}부터</span>}
        <span className="grow" />
        <span className="legend-heat">적음 {[0, 1, 2, 3, 4].map((l) => <i key={l} className={`cell l${l}`} />)} 많음</span>
      </div>
    </>
  );
}

// ── W3 일별 처리량 (최근 30일 / 좁으면 14일) ──
function Daily({ d, ctx, narrow, onPickDay, deptColor }) {
  const n = narrow ? 14 : 30;
  const rows = d.days.slice(-n);
  const pad = n - rows.length;
  const list = [...Array.from({ length: pad }, (_, i) => ({ d: null, i })), ...rows];
  const series = useMemo(() => {
    const names = new Set(rows.flatMap((x) => Object.entries(x.byDept).filter(([, v]) => v.done > 0).map(([k]) => k)));
    const order = (ctx.state.depts ?? []).map((x) => x.name);
    return [...names].sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((k) => ({ key: k, color: deptColor[k] ?? 'var(--gray-8)' }));
  }, [rows, ctx.state.depts, deptColor]);
  const days = list.map((x, i) => {
    if (!x.d) return { key: `p${i}`, stack: {}, line: 0, weekend: false };
    const dt = new Date(`${x.d}T00:00`);
    return {
      key: x.d, d: x.d, weekend: [0, 6].includes(dt.getDay()), line: x.says,
      stack: Object.fromEntries(Object.entries(x.byDept).map(([k, v]) => [k, v.done])),
      tick: dt.getDay() === 1 ? md(x.d) : null, row: x,
    };
  });
  const tip = (x) => {
    if (!x.row) return '기록 전';
    const parts = Object.entries(x.row.byDept).filter(([, v]) => v.done > 0).sort((a, b) => b[1].done - a[1].done).map(([k, v]) => `${k} ${v.done}`);
    return `${mdw(x.d)} · 끝낸 일 ${x.row.done}${parts.length ? ` — ${parts.join(' · ')}` : ''} · 지시 ${x.row.says}`;
  };
  const empty = rows.every((x) => x.done === 0 && x.says === 0);
  return (
    <>
      <div className="legend">
        {series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.key}</span>)}
        <span className="lg-line"><i />내 지시</span>
      </div>
      <StackBars days={days} series={series} line tip={tip} height={narrow ? 150 : 170}
        label={`최근 ${n}일 끝낸 일(부서별 누적 막대)과 내 지시 수(꺾은선)`} onPick={(x) => x.d && onPickDay(x.d)} />
      {empty && <div className="dt-empty">끝낸 일이 생기면 막대가 올라갑니다</div>}
    </>
  );
}

// ── W4 일의 종류 ──
function Kinds({ d, ctx, deptColor }) {
  const [by, setBy] = useState('tasks');
  const parts = d.depts.filter((x) => x[by] > 0).map((x) => ({ key: x.name, label: x.name, n: x[by], color: deptColor[x.name] ?? x.color ?? 'var(--gray-8)' }));
  const total = parts.reduce((s, p) => s + p.n, 0);
  const umax = Math.max(1, ...d.units.map((u) => u[by]));
  return (
    <>
      <div className="seg2 sm" role="group" aria-label="세는 것">
        <button className={by === 'tasks' ? 'on' : ''} onClick={() => setBy('tasks')}>작업 수</button>
        <button className={by === 'says' ? 'on' : ''} onClick={() => setBy('says')}>지시 수</button>
      </div>
      <div className="kinds">
        <Donut parts={parts} total={total} label={`부서별 ${by === 'tasks' ? '작업' : '지시'} ${total}, ${parts.map((p) => `${p.label} ${p.n}`).join(', ')}`}
          onPick={(p) => ctx.go({ view: 'desk', dept: p.key, tab: 'dash' })} />
        <ul className="kinds-list">
          {parts.length === 0 && <li className="dt-empty">이 기간에 움직인 작업이 없습니다</li>}
          {parts.sort((a, b) => b.n - a.n).map((p) => (
            <li key={p.key}><button onClick={() => ctx.go({ view: 'desk', dept: p.key, tab: 'dash' })}>
              <i style={{ background: p.color }} /><span className="nm">{p.label}</span><b className="mono">{fmt(p.n)}</b><span className="mono pct">{Math.round((p.n / total) * 100)}%</span>
            </button></li>
          ))}
        </ul>
      </div>
      {d.units.length > 0 && (
        <div className="units">
          <div className="units-h">하위 항목</div>
          {d.units.map((u) => (
            <button key={`${u.dept}/${u.name}`} className="unit-row" disabled={!u.dept} onClick={() => u.dept && ctx.open(`하위:${u.dept}/${u.name}`)} {...tipProps(`${u.dept ? `${u.dept} / ` : ''}${u.name} · 작업 ${u.tasks} · 지시 ${u.says}`)}>
              <span className="nm">{u.name}</span>
              <span className="bar"><i className="grow-x" style={{ width: `${(u[by] / umax) * 100}%`, background: deptColor[u.dept] ?? 'var(--gray-8)' }} /></span>
              <b className="mono">{fmt(u[by])}</b>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

// ── W5 처리 방식 ──
function How({ d, onFilter }) {
  const h = d.how;
  const work = ['var(--s-work-bg)', 'color-mix(in srgb, var(--s-work) 45%, transparent)', 'color-mix(in srgb, var(--s-work) 70%, transparent)', 'var(--s-work)'];
  const rows = [
    { k: 'says', name: '주고받은 횟수', parts: h.saysBuckets.map((b, i) => ({ key: b.label, label: `지시 ${b.label}`, n: b.n, color: work[i], filter: { says: i } })) },
    { k: 'runner', name: '누가 돌렸나', parts: h.runners.map((r, i) => ({ key: r.key, label: r.label, n: r.n, color: ['var(--s-work)', 'var(--accent)', 'var(--s-wait)'][i], filter: { runner: r.key } })), extra: `Codex 호출 ${fmt(h.codexCalls)}번` },
    h.verdicts && { k: 'verdict', name: '검수 판정', parts: [{ key: '완료', label: '완료', n: h.verdicts.완료, color: 'var(--s-done)' }, { key: '다시', label: '다시', n: h.verdicts.다시, color: 'var(--s-wait)' }, { key: '취소', label: '취소', n: h.verdicts.취소, color: 'var(--s-off)' }] },
  ].filter(Boolean);
  return (
    <div className="how">
      {rows.map((r) => (
        <div key={r.k} className="how-row">
          <div className="how-name">{r.name}</div>
          <SplitBar parts={r.parts} label={`${r.name}: ${r.parts.map((p) => `${p.label} ${p.n}`).join(', ')}`} onPick={(p) => p.filter && onFilter({ ...p.filter, label: `${r.name} · ${p.label}` })} />
          <div className="how-legend">
            {r.parts.map((p) => <span key={p.key}><i style={{ background: p.color }} />{p.label} <b className="mono">{fmt(p.n)}</b></span>)}
            {r.extra && <span className="faint">· {r.extra}</span>}
          </div>
        </div>
      ))}
      {h.target === 0 && <div className="dt-empty">끝낸 일이 생기면 채워집니다</div>}
      {h.median && <div className="how-med">작업당 중앙값 · 지시 <b className="mono">{h.median.says}</b> · 턴 <b className="mono">{h.median.turns}</b> · 걸린 시간 <b className="mono">{dur(h.median.spanMin)}</b></div>}
    </div>
  );
}

// ── W7 해야 할 일 ──
function Ahead({ d, ctx, dept, narrow, toNow }) {
  const a = d.ahead;
  const today = d.days.at(-1)?.d;
  const dots = a.items.map((x) => {
    const bucket = x.dday == null ? 'none' : x.dday < 0 ? 'late' : x.dday >= 14 ? 'later' : x.due;
    return { id: x.id, bucket, color: SRC_COLOR[x.source] ?? 'var(--muted)', tip: `${x.source} · ${x.title}${x.due ? ` · 마감 ${mdw(x.due)}` : ''}${x.dday < 0 ? ` · ${-x.dday}일 지남` : ''}`, item: x };
  });
  for (const s of a.scheduled) dots.push({ id: `s:${s.task}`, bucket: s.next, color: 'var(--text-2)', square: true, tip: `예약 · ${s.title} · ${mdw(s.next)}`, task: s.task });
  let buckets = a.buckets.map((b) => ({ ...b, today: b.key === today }));
  if (narrow) {
    // 좁은 창: 지남·오늘·내일·이번 주·이후·없음
    const days = a.buckets.filter((b) => /^\d{4}/.test(b.key));
    const sunday = (() => { const x = new Date(`${today}T00:00`); x.setDate(x.getDate() + ((7 - x.getDay()) % 7)); return x.toISOString().slice(0, 10); })();
    const group = (key, label, pred) => ({ key, label, keys: days.filter(pred).map((b) => b.key) });
    const g = [group('g-today', '오늘', (b) => b.key === today), group('g-tom', '내일', (b) => b.label === '내일'), group('g-week', '이번 주', (b) => b.key > today && b.label !== '내일' && b.key <= sunday), group('g-later', '이후', (b) => b.key > sunday)];
    for (const dot of dots) { const hit = g.find((x) => x.keys.includes(dot.bucket)); if (hit) dot.bucket = hit.key; if (dot.bucket === 'later') dot.bucket = 'g-later'; }
    buckets = [a.buckets[0], ...g, a.buckets.find((b) => b.key === 'none')];
  }
  const pick = (x) => (x.task ? ctx.pick(x.task) : x.item?.url ? window.open(x.item.url, '_blank', 'noopener') : ctx.open('하위:비서실/일정비서'));
  return (
    <>
      {!dept && (
        <>
          <DotScale buckets={buckets} dots={dots} onPick={pick} label={`앞으로 14일 마감 ${a.counts.due}개, 지난 것 ${a.buckets[0].n}개`} />
          {!a.asOf && <div className="dt-empty">일정비서가 처음 돌면 마감이 놓입니다</div>}
          {a.asOf && a.items.length === 0 && <div className="dt-empty">남은 마감이 없습니다</div>}
        </>
      )}
      <div className="pipe">
        {a.pipeline.map((p, i) => (
          <span key={p.status} className="pipe-step">
            {i > 0 && <span className="pipe-arrow">▸</span>}
            <button className={`pipe-chip${p.n ? '' : ' zero'}`} onClick={() => ctx.go({ view: 'board', dept, s: p.status })}>{p.status} <b className="mono">{p.n}</b></button>
          </span>
        ))}
        <span className="grow" />
        {a.counts.decisions > 0 && <button className="pipe-chip wait" onClick={toNow}>기다리는 결정 <b className="mono">{a.counts.decisions}</b></button>}
      </div>
      {!dept && a.items.length > 0 && (
        <table className="dtable due">
          <tbody>
            {a.items.slice(0, 5).map((x) => (
              <tr key={x.id} tabIndex={0} onClick={() => pick({ item: x })} onKeyDown={(e) => e.key === 'Enter' && pick({ item: x })}>
                <td className="mono">{x.due ? md(x.due) : '—'}</td>
                <td className={`mono dd${x.dday != null && x.dday < 0 ? ' late' : ''}`}>{x.dday == null ? '' : x.dday < 0 ? `${-x.dday}일 지남` : x.dday === 0 ? '오늘' : `D-${x.dday}`}</td>
                <td><i className="src" style={{ background: SRC_COLOR[x.source] ?? 'var(--muted)' }} />{x.source}</td>
                {!narrow && <td className="faint">{x.target ?? ''}</td>}
                <td className="ttl">{x.title}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

// ── W9 기록·이정표 ──
function Records({ d, ctx }) {
  const s = d.streak;
  return (
    <div className="recs">
      <div className="streak">
        <div className="streak-n"><b className="mono">{s.current}</b><span>일 연속</span></div>
        <div className="streak-dots" aria-label={`최근 14일 일한 날 ${s.last14.filter((x) => x.worked).length}일`}>
          {s.last14.map((x) => <i key={x.d} className={`${x.worked ? 'on' : ''}${x.weekend ? ' wk' : ''}${x.today ? ' today' : ''}`} {...tipProps(`${mdw(x.d)}${x.worked ? ' · 일함' : ''}`)} tabIndex={0} />)}
        </div>
        <div className="streak-sub">
          {!s.todayCounted && s.current > 0 ? <span className="faint">오늘 첫 지시로 {s.current + 1}일째</span>
            : s.current === 1 ? <span className="faint">새 연속 1일째</span> : null}
          <span className="faint">최고 <b className="mono">{s.best}</b>일</span>
        </div>
        <div className="weekdots">
          <span className="faint">이번 주 일한 날</span>
          {s.week.days.map((x) => <i key={x.d} className={`${x.worked ? 'on' : ''}${x.future ? ' fut' : ''}`} />)}
          <span className="mono">{s.week.worked}/{s.week.of}</span>
          <span className="faint">· 지난 주 {s.week.prevWorked}/{s.week.of}</span>
        </div>
      </div>
      <div className="bests">
        {d.records.length === 0 ? <div className="dt-empty">기록 쌓는 중 — 일한 날이 7일 넘으면 개인 최고가 보입니다</div>
          : d.records.map((r) => {
            const show = r.key === 'activeMin' ? dur : fmt;
            const near = !r.isToday && r.today > 0 && r.today >= r.value * 0.8 ? r.value - r.today : null;
            return (
              <div key={r.key} className={`best${r.isToday ? ' new flash' : ''}${r.date && r.key !== 'weekDone' ? ' link' : ''}`}
                {...(r.date && r.key !== 'weekDone' ? { role: 'button', tabIndex: 0, title: `${md(r.date)} 기록 보기`, onClick: () => ctx.go({ view: 'timeline', date: r.date }), onKeyDown: (e) => e.key === 'Enter' && ctx.go({ view: 'timeline', date: r.date }) } : {})}>
                <span className="bl">{r.label}</span>
                <b className="mono">{show(r.value)}{r.key === 'streak' ? '일' : ''}</b>
                <span className="mono faint">{r.date ? md(r.date) : ''}</span>
                {r.isToday ? <span className="nb">● {r.key === 'weekDone' ? '이번 주' : '오늘'} 경신</span> : near != null ? <span className="near">최고까지 {show(near)}</span> : <span />}
              </div>
            );
          })}
      </div>
      <div className="miles">
        {d.milestones.next.map((m) => (
          <div key={m.key} className="mile">
            <div className="mile-h"><span>{m.label}</span><span className="mono">{fmt(m.value)}/{fmt(m.goal)}</span></div>
            <Meter value={m.value} goal={m.goal} label={`${m.label}까지 ${fmt(m.goal - m.value)} 남음`} />
          </div>
        ))}
        {d.milestones.passed && <div className={`mile-past${d.milestones.passed.isToday ? ' flash' : ''}`}>{d.milestones.passed.isToday ? '● ' : ''}{md(d.milestones.passed.date)} {d.milestones.passed.label}</div>}
      </div>
    </div>
  );
}

// ── 주간 마감 카드: 금요일 18시~일요일엔 W9 자리에 저절로, 그 밖엔 머리의 토글로 ──
function WeekWrap({ d, ctx, dept }) {
  const w = d.weekly;
  const max = Math.max(1, ...w.days.map((x) => x.done));
  const cmp = (v, p, show = fmt) => (p == null ? null : <span className="faint">지난 주 {show(p)}</span>);
  const DAY = '월화수목금토일';
  return (
    <div className="wrap">
      <div className="wrap-top">
        <div className="wrap-big"><span className="faint">끝낸 일</span><b className="mono">{fmt(w.done.value)}</b><span>건</span>{cmp(w.done.value, w.done.prev)}</div>
        <div className="wrap-days" aria-label={`요일별 끝낸 일: ${w.days.map((x, i) => `${DAY[i]} ${x.done}`).join(', ')}`}>
          {w.days.map((x, i) => (
            <div key={x.d} className={`wd${x.future ? ' fut' : ''}${x.weekend ? ' wk' : ''}`} {...tipProps(`${mdw(x.d)} · 끝낸 일 ${x.done} · 지시 ${x.says}`)} tabIndex={x.future ? -1 : 0}>
              <span className="wd-bar"><i className="grow-y" style={{ height: `${(x.done / max) * 100}%` }} /></span>
              <span className={`wd-dot${x.worked ? ' on' : ''}`} />
              <span className="wd-l">{DAY[i]}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="wrap-stats">
        <span>지시 <b className="mono">{fmt(w.says.value)}</b></span>
        <span>턴 <b className="mono">{fmt(w.turns.value)}</b></span>
        <span>가동 <b className="mono">{dur(w.activeMin.value)}</b></span>
        {w.schedDone && <span>일정 처리 <b className="mono">{fmt(w.schedDone.value)}</b></span>}
        {w.skills != null && <span>스킬 반영 <b className="mono">{fmt(w.skills)}</b></span>}
      </div>
      <dl className="wrap-list">
        <dt>일한 날</dt>
        <dd>평일 <b className="mono">{w.worked.weekdays}/5</b>{w.worked.weekend ? <> · 주말 <b className="mono">{w.worked.weekend}</b>일</> : null} <span className="faint">· 지난 주 평일 {w.worked.prevWeekdays}/5</span></dd>
        <dt>가장 많이 한 종류</dt>
        <dd>
          {w.topDept ? <button className="sc-link" onClick={() => ctx.go({ view: 'desk', dept: w.topDept.name, tab: 'dash' })}>{w.topDept.name}</button> : '—'}
          {w.topDept && <span className="mono faint"> {w.topDept.n}건</span>}
          {w.topUnit && !dept && <span className="faint"> · {w.topUnit.name} {w.topUnit.n}건</span>}
          <span className="faint"> · 움직인 작업 {w.moved}</span>
        </dd>
        <dt>가장 오래 주고받은 일</dt>
        <dd>{w.longest ? <><button className="sc-link" onClick={(e) => ctx.pick(w.longest.id, e)}>{w.longest.title}</button> <span className="mono faint">지시 {w.longest.says}</span></> : '—'}</dd>
        <dt>이번 주 경신</dt>
        <dd>
          {w.broken.length === 0 ? <span className="faint">이번 주엔 새로 깬 기록이 없습니다</span>
            : w.broken.map((b) => (
              <span key={b.key} className="wrap-broken">● {b.label} <b className="mono">{b.unit === 'min' ? dur(b.value) : fmt(b.value)}{b.unit === 'day' ? '일' : ''}</b>
                {b.prev != null && <span className="faint"> (전 {b.unit === 'min' ? dur(b.prev) : fmt(b.prev)})</span>}</span>
            ))}
        </dd>
      </dl>
    </div>
  );
}

// ── W10 토큰 연료계 ──
function Fuel({ d, tokens, ctx }) {
  const today = tokens?.today?.total ?? 0;
  const win = tokens?.window?.total ?? 0;
  const models = (tokens?.models ?? []).filter((m) => m.total > 0 && !/^</.test(String(m.model)));   // <synthetic> 같은 내부 표시는 뺀다
  const top = models.slice(0, 3);
  const rest = models.slice(3).reduce((s, m) => s + m.total, 0);
  const mmax = Math.max(1, ...top.map((m) => m.total), rest);
  const daily = d.tokensDaily?.days ?? [];
  const last30 = daily.slice(-30);
  const dmax = niceMax(Math.max(1, ...last30.map((x) => x.total)));
  // 연료계는 Claude Code 기록만 센다. 기록이 비었고 기본 엔진이 Claude가 아니면 그 엔진 토큰이 어디 보이는지 알린다 (멀티엔진 설계서 6.5)
  const [engine, setEngine] = useState(null);
  const empty = models.length === 0;
  useEffect(() => {
    if (!empty || engine) return;
    api.setupStatus().then((st) => setEngine(st?.state?.engine ?? 'claude')).catch(() => setEngine('claude'));
  }, [empty, engine]);
  const ENGINE_NAMES = { codex: 'Codex', agy: 'Antigravity' };
  return (
    <button className="fuel" onClick={() => ctx.open('하위:자원관리부/PC사용량')}>
      <div className="fuel-big">
        <div><span className="faint">오늘</span><b className="mono">{tok(today)}</b>{tokens?.partial && <span className="faint sm">세는 중</span>}</div>
        <div><span className="faint">최근 5시간</span><b className="mono">{tok(win)}</b></div>
      </div>
      <div className="fuel-models">
        {top.map((m) => (
          <div key={m.model} className="fm" {...tipProps(`${m.model} · ${tok(m.total)} · 호출 ${fmt(m.calls)}`)} tabIndex={0}>
            <span className="nm mono">{String(m.model).replace(/^claude-/, '')}</span>
            <span className="bar"><i className="grow-x" style={{ width: `${(m.total / mmax) * 100}%` }} /></span>
            <b className="mono">{tok(m.total)}</b>
          </div>
        ))}
        {rest > 0 && <div className="fm"><span className="nm">그 밖</span><span className="bar"><i style={{ width: `${(rest / mmax) * 100}%` }} /></span><b className="mono">{tok(rest)}</b></div>}
        {empty && <div className="dt-empty">{ENGINE_NAMES[engine] ? `${ENGINE_NAMES[engine]} 토큰은 작업 카드에서 보여요` : '오늘 쓴 기록이 아직 없습니다'}</div>}
      </div>
      {last30.length < 3 ? (
        <div className="fuel-note faint">{d.tokensDaily?.since ? `${md(d.tokensDaily.since)}부터 날마다 기록 중 · 3일 쌓이면 그래프가 됩니다` : '날마다 기록을 시작합니다 · 3일 쌓이면 그래프가 됩니다'}</div>
      ) : (
        <div className="fuel-days" role="img" aria-label={`최근 ${last30.length}일 토큰`}>
          {last30.map((x) => <i key={x.d} style={{ height: `${(x.total / dmax) * 100}%` }} {...tipProps(`${mdw(x.d)} · ${tok(x.total)}`)} tabIndex={0} />)}
        </div>
      )}
    </button>
  );
}

// ── W11 작업 장부 ──
function Ledger({ d, ctx, narrow, filter, clearFilter, deptColor }) {
  const [sort, setSort] = useState({ k: 'when', dir: -1 });
  const [n, setN] = useState(10);
  const OPEN = ['대기예약', '실행중', '결정대기', '검수'];
  let rows = d.ledger;
  if (filter?.day) rows = rows.filter((x) => (x.doneAt ?? '').startsWith(filter.day));
  if (filter?.runner) rows = rows.filter((x) => x.runner === filter.runner && x.doneAt);
  if (filter?.says != null) { const [lo, hi] = [[0, 1], [2, 5], [6, 20], [21, 1e9]][filter.says]; rows = rows.filter((x) => x.doneAt && x.says >= lo && x.says <= hi); }
  const key = { when: (x) => (OPEN.includes(x.status) ? '9' : '') + (x.doneAt ?? x.startAt ?? ''), says: (x) => x.says, turns: (x) => x.turns, span: (x) => x.spanMin }[sort.k];
  rows = [...rows].sort((a, b) => { const A = key(a), B = key(b); return (A > B ? 1 : A < B ? -1 : 0) * sort.dir; });
  const smax = Math.max(1, ...rows.map((x) => x.says));
  const th = (k, label, cls = '') => (
    <th className={`${cls} sortable${sort.k === k ? ' on' : ''}`} onClick={() => setSort((s) => ({ k, dir: s.k === k ? -s.dir : -1 }))} aria-sort={sort.k === k ? (sort.dir < 0 ? 'descending' : 'ascending') : 'none'}>
      {label}{sort.k === k ? (sort.dir < 0 ? ' ↓' : ' ↑') : ''}
    </th>
  );
  return (
    <>
      {filter && <div className="filter-chip"><span>{filter.label}만 보는 중</span>{filter.day && <button className="go" onClick={() => ctx.go({ view: 'timeline', date: filter.day })}>그날 기록 →</button>}<button onClick={clearFilter} aria-label="거르기 풀기">✕</button></div>}
      {rows.length === 0 ? <div className="dt-empty">이 기간에 끝낸 일이 없습니다</div> : (
        <table className="dtable ledger">
          <thead>
            <tr>
              {th('when', '끝난 시각')}
              {!narrow && <th>id</th>}
              <th>제목</th>
              {!narrow && <th>부서 / 하위</th>}
              {th('says', '지시', 'num')}
              {!narrow && th('turns', '턴', 'num')}
              {!narrow && th('span', '걸린 시간', 'num')}
              {!narrow && <th>종류</th>}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, n).map((x) => (
              <tr key={x.id} tabIndex={0} onClick={(e) => ctx.pick(x.id, e)} onKeyDown={(e) => e.key === 'Enter' && ctx.pick(x.id, e)}>
                <td className="mono">{x.doneAt ? at(x.doneAt) : <span className={`st st-${x.status}`}>{x.status}</span>}</td>
                {!narrow && <td className="mono faint">{x.id}</td>}
                <td className="ttl">{x.title}</td>
                {!narrow && <td className="dp"><i style={{ background: deptColor[x.dept] ?? 'var(--gray-8)' }} />{x.dept}{x.unit ? <span className="faint"> / {x.unit}</span> : null}</td>}
                <td className="num mono"><span className="cellbar" style={{ width: `${(x.says / smax) * 100}%` }} />{fmt(x.says)}</td>
                {!narrow && <td className="num mono">{fmt(x.turns)}</td>}
                {!narrow && <td className="num mono">{dur(x.spanMin)}</td>}
                {!narrow && <td className="faint">{RUNNER[x.runner] ?? x.runner}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows.length > n && <button className="desk-fold" onClick={() => setN((v) => v + 10)}>더 보기 · {rows.length - n}개 남음</button>}
    </>
  );
}

// ── W6 하루 리듬 (2차) ──
const DOW = '월화수목금토일';
function Rhythm({ d }) {
  const r = d.rhythm;
  const peakDow = r.byDow.indexOf(Math.max(...r.byDow));
  return (
    <>
      {r.total === 0 ? <div className="dt-empty">이 기간에 지시가 없어 리듬이 아직 없습니다</div> : (
        <>
          <div className="rhythm-wrap">
            <RhythmGrid grid={r.grid} highlight={r.busiest}
              tip={(dw, h, v) => `${DOW[dw]}요일 ${h}시 · 지시 ${v}번`}
              label={`요일·시간별 내 지시 ${r.total}번${r.busiest ? `, 가장 붐비는 때 ${DOW[r.busiest.dow]} ${r.busiest.from}~${r.busiest.to}시` : ''}`} />
          </div>
          <div className="rhythm-foot">
            {r.busiest && <span>가장 붐비는 때 <b>{DOW[r.busiest.dow]} {r.busiest.from}~{r.busiest.to}시</b> <span className="mono faint">{r.busiest.n}번</span></span>}
            <span className="faint">· 가장 많은 요일 {DOW[peakDow]}</span>
            <span className="grow" />
            <span className="legend-heat">적음 {[0, 1, 2, 3, 4].map((l) => <i key={l} className={`cell l${l}`} />)} 많음</span>
          </div>
        </>
      )}
    </>
  );
}

// ── W8 열린 일의 나이 (2차) ──
function Aging({ d, ctx, deptColor }) {
  const a = d.aging;
  const colors = ['var(--s-work)', 'color-mix(in srgb, var(--s-work) 55%, transparent)', 'color-mix(in srgb, var(--s-wait) 60%, transparent)', 'var(--s-wait)'];
  const parts = a.buckets.map((b, i) => ({ key: b.key, label: b.label, n: b.n, color: colors[i] }));
  if (a.total === 0) return <div className="dt-empty">열린 작업이 없습니다</div>;
  return (
    <>
      <SplitBar parts={parts} label={`열린 작업 ${a.total}건 나이: ${parts.map((p) => `${p.label} ${p.n}`).join(', ')}`} />
      <div className="how-legend" style={{ marginTop: 5 }}>
        {parts.map((p) => <span key={p.key}><i style={{ background: p.color }} />{p.label} <b className="mono">{p.n}</b></span>)}
      </div>
      <table className="dtable aging">
        <tbody>
          {a.oldest.map((t) => (
            <tr key={t.id} tabIndex={0} onClick={(e) => ctx.pick(t.id, e)} onKeyDown={(e) => e.key === 'Enter' && ctx.pick(t.id, e)}>
              <td className="num mono age">{t.age === 0 ? '오늘' : `${t.age}일`}</td>
              <td className="ttl">{t.title}</td>
              <td className="dp"><i style={{ background: deptColor[t.dept] ?? 'var(--gray-8)' }} />{t.dept}</td>
              <td><span className={`st st-${t.status}`}>{t.status}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

// ── W12 배움 → 스킬 깔때기 (2차) ──
function Funnel({ d, ctx }) {
  const f = d.funnel;
  const max = Math.max(1, ...f.stages.map((s) => s.n));
  const go = (s) => (s.key === 'skills' || s.key === 'decided' ? ctx.open('하위:스킬관리부/스킬보드') : ctx.go({ view: 'graph' }));
  return (
    <div className="funnel">
      {f.stages.map((s, i) => {
        const prev = f.stages[i - 1];
        const rate = i > 0 && i < 3 && prev.n > 0 ? Math.round((s.n / prev.n) * 100) : null;
        return (
          <button key={s.key} className="fn-row" onClick={() => go(s)} {...tipProps(s.hint)}>
            <span className="fn-l">{s.label}</span>
            <span className="fn-bar"><i className="grow-x" style={{ width: `${Math.max(2, (s.n / max) * 100)}%`, opacity: 1 - i * 0.16 }} /></span>
            <b className="mono">{fmt(s.n)}</b>
            <span className="mono faint fn-rate">{rate != null ? `${rate}%` : ''}</span>
          </button>
        );
      })}
      <div className="fn-foot faint">버린 배움 <b className="mono">{f.dropped}</b> · 기억 카드 <b className="mono">{f.cards}</b>장</div>
    </div>
  );
}

// ── W13 일정 소화 (2차) ──
function Intake({ d, ctx }) {
  const x = d.intake;
  if (!x.since) return <div className="dt-empty">일정비서가 돌기 시작하면 들어온 일과 처리한 일이 쌓입니다</div>;
  return (
    <button className="intake" onClick={() => ctx.open('하위:비서실/일정비서')}>
      <div className="legend">
        <span><i className="lg-in" />들어옴</span><span><i className="lg-out" />끝남</span><span className="lg-line"><i />남은 양</span>
        <span className="grow" />
        <span className="mono faint">{md(x.since)}부터 들어옴 {x.totalIn} · 끝남 {x.totalOut} (카드에서 {x.cleared}) · 남은 {x.backlog}</span>
      </div>
      <Diverge days={x.days} label={`최근 ${x.days.length}일 일정: 들어옴 ${x.totalIn}, 끝남 ${x.totalOut}, 지금 남은 ${x.backlog}`}
        tip={(r) => `${mdw(r.d)} · 들어옴 ${r.in} · 끝남 ${r.out} · 남은 ${r.backlog}`} />
    </button>
  );
}

// ── 대시보드 탭 본문 ──
export function Dashboard({ ctx, dept, narrow, live, range, setRange, toNow }) {
  const { data: d, error } = useDash({ range, dept });
  const tokens = useTokens(!dept);
  const [filter, setFilter] = useState(null);
  const [side, setSide] = useState(null);
  // 타일 접기·순서 (이 브라우저에 기억) · 정리 모드
  const [folded, setFolded] = useStored('dash.folded', []);
  const [custom, setCustom] = useStored('dash.order', null);
  const [editing, setEditing] = useState(false);
  const [dragFrom, setDragFrom] = useState(null);
  const [dragOver, setDragOver] = useState(null);   // 기록 칸: null = 때에 맞게(금 18시~일요일은 주간 정리) · 'recs' · 'wrap'
  const deptColor = ctx.deptColor ?? {};
  useEffect(() => { setFilter(null); }, [range, dept]);
  const toLedger = () => document.getElementById('w-ledger')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const pickFilter = (f) => { setFilter(f); setTimeout(toLedger, 0); };

  if (error && !d) return <div className="desk-empty">대시보드를 불러오지 못했어요 · {error}</div>;
  if (!d) return <div className="desk-empty">집계하는 중…</div>;
  const rlabel = RANGES.find((r) => r.key === d.range.key)?.label;

  const w = {
    totals: <Tile key="t" title={`요약 · ${rlabel}`} aside={d.range.prevFrom ? '직전 기간과 비교' : null}><Totals d={d} ctx={ctx} dept={dept} onLedger={toLedger} /></Tile>,
    grass: <Tile key="g" title="활동 잔디" aside="칸 = 그날 내 지시 수" span={7}><Grass d={d} ctx={ctx} live={live} narrow={narrow} /></Tile>,
    recs: (() => {
      const wrap = (side ?? (d.weekly.auto ? 'wrap' : 'recs')) === 'wrap';
      return (
        <Tile key="r" title={wrap ? `이번 주 정리 · ${md(d.weekly.from)}~` : '기록 · 이정표'} span={5}>
          <div className="seg2 sm" role="group" aria-label="기록 칸 보기">
            <button className={wrap ? '' : 'on'} onClick={() => setSide('recs')}>기록</button>
            <button className={wrap ? 'on' : ''} onClick={() => setSide('wrap')}>주간 정리</button>
          </div>
          {wrap ? <WeekWrap d={d} ctx={ctx} dept={dept} /> : <Records d={d} ctx={ctx} />}
        </Tile>
      );
    })(),
    daily: <Tile key="dl" title="일별 처리량 · 최근 30일" aside="막대 = 끝낸 일 · 선 = 내 지시"><Daily d={d} ctx={ctx} narrow={narrow} deptColor={deptColor} onPickDay={(day) => (day < d.range.from.slice(0, 10) ? ctx.go({ view: 'timeline', dept, date: day }) : pickFilter({ day, label: `${md(day)}에 끝낸 일` }))} /></Tile>,
    kinds: <Tile key="k" title={`일의 종류 · ${rlabel}`} span={5}><Kinds d={d} ctx={ctx} deptColor={deptColor} /></Tile>,
    how: <Tile key="h" title={`처리 방식 · ${rlabel}`} aside={`끝낸 일 ${d.how.target}건 기준`} span={7}><How d={d} onFilter={pickFilter} /></Tile>,
    ahead: <Tile key="a" title={dept ? '열린 작업' : '해야 할 일 · 앞으로 14일'} aside={dept ? `열린 작업 ${d.ahead.counts.open}` : `남은 마감 ${d.ahead.counts.due} · 열린 작업 ${d.ahead.counts.open} · 기다리는 결정 ${d.ahead.counts.decisions}`} span={dept ? 12 : 8}><Ahead d={d} ctx={ctx} dept={dept} narrow={narrow} toNow={toNow} /></Tile>,
    fuel: !dept && <Tile key="f" title="토큰 연료계" aside="Claude Code 기준" span={4}><Fuel d={d} tokens={tokens} ctx={ctx} /></Tile>,
    rhythm: <Tile key="rh" title={`하루 리듬 · ${rlabel}`} aside="칸 = 그 요일·시간의 내 지시" span={7}><Rhythm d={d} /></Tile>,
    aging: <Tile key="ag" title="열린 일의 나이" aside={`열린 작업 ${d.aging.total}${d.aging.medianAge != null ? ` · 중앙값 ${d.aging.medianAge}일` : ''}`} span={5}><Aging d={d} ctx={ctx} deptColor={deptColor} /></Tile>,
    intake: d.intake && <Tile key="in" title="일정 소화 · 최근 30일" aside="위 = 들어옴 · 아래 = 끝남" span={7}><Intake d={d} ctx={ctx} /></Tile>,
    funnel: d.funnel && <Tile key="fn" title="배움 → 스킬" aside="전체 기간" span={5}><Funnel d={d} ctx={ctx} /></Tile>,
    ledger: <Tile key="l" id="w-ledger" title={`작업 장부 · ${rlabel}`} aside={`끝낸 일 ${d.how.target} · 열린 일 ${d.ahead.counts.open}`}><Ledger d={d} ctx={ctx} narrow={narrow} filter={filter} clearFilter={() => setFilter(null)} deptColor={deptColor} /></Tile>,
  };
  // 넓은 창: 요약 / 잔디·기록 / 일별 / 종류·방식 / 리듬·나이 / 할 일·토큰 / 일정 소화·깔때기 / 장부
  const base = narrow
    ? ['totals', 'recs', 'ahead', 'aging', 'grass', 'daily', 'kinds', 'how', 'rhythm', 'intake', 'funnel', 'fuel', 'ledger']
    : ['totals', 'grass', 'recs', 'daily', 'kinds', 'how', 'rhythm', 'aging', 'ahead', 'fuel', 'intake', 'funnel', 'ledger'];
  // 사람이 정한 순서가 있으면 그것을 따르고, 거기 없는 타일(새로 생긴 것)은 기본 자리 순서대로 뒤에
  const order = custom ? [...custom.filter((k) => base.includes(k)), ...base.filter((k) => !custom.includes(k))] : base;
  const shown = order.filter((k) => w[k]);
  const moveTo = (k, target) => {
    const cur = shown.filter((x) => x !== k);
    const i = Math.max(0, Math.min(cur.length, target));
    cur.splice(i, 0, k);
    setCustom([...cur, ...order.filter((x) => !cur.includes(x))]);
  };
  const drag = {
    from: dragFrom, over: dragOver,
    start: (k) => setDragFrom(k), enter: (k) => setDragOver(k), end: () => { setDragFrom(null); setDragOver(null); },
    drop: (k) => { if (dragFrom && dragFrom !== k) moveTo(dragFrom, shown.filter((x) => x !== dragFrom).indexOf(k)); setDragFrom(null); setDragOver(null); },
  };
  const tile = (k) => cloneElement(w[k], {
    k, folded: editing || folded.includes(k),   // 정리하는 동안은 모두 머리만 — 짧아서 옮기기 쉽다
    onFold: editing ? null : () => setFolded((f) => (f.includes(k) ? f.filter((x) => x !== k) : [...f, k])),
    edit: editing, drag,
    move: (dir) => moveTo(k, shown.indexOf(k) + dir),
  });
  return (
    <div className={`dash${narrow ? ' one' : ''}${editing ? ' arranging' : ''}`}>
      <div className="dash-tools">
        {editing && <span className="faint">타일을 끌거나 ↑↓로 옮깁니다 · 다 옮기면 「정리 끝」 · 접기는 각 타일 머리의 ▾</span>}
        <span className="grow" />
        {!editing && folded.length > 0 && <button className="linkbtn" onClick={() => setFolded([])}>접은 타일 {folded.length}개 모두 펼치기</button>}
        {editing && custom && <button className="btn ghost sm" onClick={() => setCustom(null)}>기본 배치로</button>}
        <button className={`btn sm${editing ? ' primary' : ' ghost'}`} onClick={() => setEditing((v) => !v)} aria-pressed={editing}>{editing ? '정리 끝' : '타일 정리'}</button>
      </div>
      {shown.map(tile)}
      <div className="dash-foot faint">
        {d.meta.dateInference !== '정확' && (
          <span {...tipProps('진행 로그에는 시각만 있다. 사건 장부(app/data/dash/events-*.jsonl)가 생긴 뒤의 줄은 정확한 날짜를, 그 전 줄은 작업을 만든 날에서 이어 센 추정 날짜를 쓴다')}>
            날짜: 사건 장부로 정확 {d.meta.exactShare}% · 나머지는 추정{d.meta.ledgerSince ? ` (장부 ${md(d.meta.ledgerSince)}부터)` : ' (장부 오늘부터 쌓임)'}
          </span>
        )}
        {d.meta.dateInference === '정확' && <span>날짜: 사건 장부로 정확</span>}
        <span className="mono">· 집계 {d.at.slice(11, 16)}{d.meta.stale ? ' · 갱신 중' : ''}</span>
      </div>
      <TipLayer />
    </div>
  );
}

// ── 「지금」 탭의 계기 띠 (한 줄) ──
export function GaugeStrip({ ctx, dept, narrow, onOpen }) {
  const { data: d } = useDash({ range: 'today', dept, debounce: 30_000 });
  if (!d) return null;
  const t = d.totals;
  const last14 = d.days.slice(-14).map((x) => x.says);
  const quiet = t.says.value === 0 && t.done.value === 0;
  return (
    <button className="gauge" onClick={onOpen} title="대시보드 열기">
      <span className="g-lbl">오늘</span>
      {quiet ? <span className="faint">오늘 첫 지시를 기다리는 중</span> : (
        <span className="g-nums">
          지시 <b className="mono">{fmt(t.says.value)}</b>
          {!narrow && <> · 턴 <b className="mono">{fmt(t.turns.value)}</b></>}
          {' · '}끝낸 일 <b className="mono">{fmt(t.done.value)}</b>
          {!narrow && <> · 가동 <b className="mono">{dur(t.activeMin.value)}</b></>}
        </span>
      )}
      <span className="g-sep" />
      <span className="g-streak">연속 <b className="mono">{d.streak.current}</b>일</span>
      {!narrow && <><span className="g-sep" /><span className="g-spark"><Spark values={last14} labels={d.days.slice(-14).map((x) => mdw(x.d))} unit="번" height={18} label="최근 14일 내 지시" /></span><span className="faint mono">14일</span></>}
      <span className="grow" />
      <span className="g-go">대시보드 →</span>
    </button>
  );
}
