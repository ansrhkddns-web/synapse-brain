// 대시보드 차트 부품 (기획서 §8.3) — SVG만, 새 패키지 없음. 숫자 배열만 받고 색은 CSS 변수(부서 색만 예외).
//   Spark(막대형 스파크라인) · StackBars(누적 막대 + 꺾은선) · Heat(잔디) · Donut · SplitBar(100% 분할) · DotScale(14일 눈금 점) · Meter(진행 막대)
//   툴팁은 화면에 하나(TipLayer) — 마우스·키보드 포커스 모두에서 80ms 뒤에 뜬다.
import { useEffect, useState } from 'react';

// ── 툴팁 (모듈 하나에 상태 하나) ──
let tipState = null;
const tipListeners = new Set();
let tipTimer = 0;
const setTip = (t) => { tipState = t; for (const fn of tipListeners) fn(t); };
export function showTip(e, text) {
  const el = e.currentTarget;
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => {
    const r = el.getBoundingClientRect();
    setTip({ text, x: r.left + r.width / 2, y: r.top });
  }, 80);
}
export function hideTip() { clearTimeout(tipTimer); setTip(null); }
export const tipProps = (text) => ({
  onMouseEnter: (e) => showTip(e, text), onMouseLeave: hideTip, onFocus: (e) => showTip(e, text), onBlur: hideTip,
});
export function TipLayer() {
  const [t, setT] = useState(tipState);
  useEffect(() => { tipListeners.add(setT); return () => { tipListeners.delete(setT); hideTip(); }; }, []);
  if (!t) return null;
  const left = Math.max(8, Math.min(window.innerWidth - 8, t.x));
  return <div className="dash-tip" role="tooltip" style={{ left, top: t.y - 8 }}>{t.text}</div>;
}

// 보기 좋은 최댓값 (1·2·5 × 10ⁿ)
export function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('ko-KR') : n);

// 누를 수 있는 칸은 Enter·Space로도 (코덱스 리뷰 #25)
export const keyAct = (fn) => (fn ? { onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); fn(); } } } : {});

// 방향키로 칸 옮기기 (같은 그림 안의 tabindex 칸들)
export function arrowNav(e) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  const cells = [...e.currentTarget.querySelectorAll('[tabindex="0"]')];
  const i = cells.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
  cells[Math.max(0, Math.min(cells.length - 1, i + step))]?.focus();
}

// ── Spark: 막대형 스파크라인 ──
export function Spark({ values = [], labels = [], unit = '', height = 22, label }) {
  const vs = values.map((v) => (v == null ? null : v));
  const max = Math.max(1, ...vs.filter((v) => v != null));
  const n = Math.max(1, vs.length);
  const w = 100, gap = n > 20 ? 0.6 : 1.4, bw = (w - gap * (n - 1)) / n;
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" role="img" aria-label={label} onKeyDown={arrowNav}>
      <line x1="0" x2={w} y1={height - 0.5} y2={height - 0.5} className="ax" />
      {vs.map((v, i) => {
        const h = v == null ? 0 : Math.max(v > 0 ? 1.5 : 0, (v / max) * (height - 2));
        return (
          <rect key={i} x={i * (bw + gap)} y={height - 1 - h} width={bw} height={h} rx="0.6"
            className={v == null ? 'fut' : i === vs.length - 1 || (labels[i] && labels[i].endsWith('*')) ? 'bar now' : 'bar'}
            tabIndex={v == null ? -1 : 0} {...(v == null ? {} : tipProps(`${labels[i]?.replace(/\*$/, '') ?? ''} · ${fmt(v)}${unit}`))} />
        );
      })}
    </svg>
  );
}

// ── StackBars: 날짜별 누적 막대 + 꺾은선(오른쪽 눈금) ──
export function StackBars({ days, series, line, height = 170, label, onPick, tip }) {
  const W = 1000, H = height, padL = 28, padR = 34, padT = 8, padB = 20;
  const iw = W - padL - padR, ih = H - padT - padB;
  const n = Math.max(1, days.length);
  const col = iw / n, bw = col * 0.62;
  const totals = days.map((d) => series.reduce((s, x) => s + (d.stack[x.key] ?? 0), 0));
  const maxL = niceMax(Math.max(0, ...totals));
  const maxR = niceMax(Math.max(0, ...days.map((d) => d.line ?? 0)));
  const y = (v, m) => padT + ih - (v / m) * ih;
  const pts = days.map((d, i) => `${padL + col * i + col / 2},${y(d.line ?? 0, maxR)}`).join(' ');
  return (
    <svg className="stackbars" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} onKeyDown={arrowNav}>
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <line x1={padL} x2={W - padR} y1={y(maxL * f, maxL)} y2={y(maxL * f, maxL)} className={f === 0 ? 'ax' : 'grid'} />
          <text x={padL - 6} y={y(maxL * f, maxL) + 3.5} className="tick" textAnchor="end">{fmt(maxL * f)}</text>
          {line && <text x={W - padR + 6} y={y(maxR * f, maxR) + 3.5} className="tick r">{fmt(maxR * f)}</text>}
        </g>
      ))}
      {days.map((d, i) => d.weekend && <rect key={`w${i}`} x={padL + col * i} y={padT} width={col} height={ih} className="wkend" />)}
      {days.map((d, i) => {
        let acc = 0;
        const x = padL + col * i + (col - bw) / 2;
        const segs = series.filter((s) => (d.stack[s.key] ?? 0) > 0);
        return (
          <g key={d.key} className="col" tabIndex={0} {...tipProps(tip(d))} {...keyAct(onPick && (() => onPick(d)))} onClick={() => onPick?.(d)} style={{ cursor: onPick ? 'pointer' : 'default' }}>
            <rect x={padL + col * i} y={padT} width={col} height={ih} className="hit" />
            {segs.map((s, j) => {
              const v = d.stack[s.key];
              const y1 = y(acc + v, maxL), h = y(acc, maxL) - y1;
              acc += v;
              return <rect key={s.key} x={x} y={y1} width={bw} height={Math.max(0.5, h)} rx={j === segs.length - 1 ? 2 : 0} fill={s.color} className="seg" />;
            })}
          </g>
        );
      })}
      {line && <polyline points={pts} className="line" fill="none" />}
      {line && days.map((d, i) => (d.line ? <circle key={`p${i}`} cx={padL + col * i + col / 2} cy={y(d.line, maxR)} r="2.4" className="pt" /> : null))}
      {days.map((d, i) => (d.tick ? <text key={`t${i}`} x={padL + col * i + col / 2} y={H - 5} className="tick" textAnchor="middle">{d.tick}</text> : null))}
    </svg>
  );
}

// ── Heat: 잔디 (열 = 주, 행 = 월~일) ──
export function Heat({ weeks, breaks, label, pulseToday, onPick, tip, cell = 13 }) {
  const C = cell, G = 3, top = 14, left = 20;
  const W = left + weeks.length * (C + G), H = top + 7 * (C + G);
  const level = (v) => (v == null ? -1 : v <= 0 ? 0 : v <= breaks[0] ? 1 : v <= breaks[1] ? 2 : v <= breaks[2] ? 3 : 4);
  return (
    <svg className="heat" viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={label} onKeyDown={arrowNav}>
      {['월', '', '수', '', '금', '', ''].map((t, i) => t && <text key={t} x={0} y={top + i * (C + G) + C - 3} className="tick">{t}</text>)}
      {weeks.map((w, wi) => (
        <g key={w.key}>
          {w.month && <text x={left + wi * (C + G)} y={9} className="tick">{w.month}</text>}
          {w.days.map((d, di) => {
            const lv = level(d?.v);
            if (!d) return <rect key={di} x={left + wi * (C + G)} y={top + di * (C + G)} width={C} height={C} rx="3" className="cell none" />;
            return (
              <rect key={di} x={left + wi * (C + G)} y={top + di * (C + G)} width={C} height={C} rx="3"
                className={`cell l${Math.max(0, lv)}${d.future || d.v == null ? ' none' : ''}${d.today ? ' today' : ''}${d.today && pulseToday ? ' pulse' : ''}`}
                tabIndex={d.future ? -1 : 0} {...(d.future ? {} : tipProps(tip(d)))} {...keyAct(!d.future && onPick && (() => onPick(d)))} onClick={() => !d.future && onPick?.(d)} />
            );
          })}
        </g>
      ))}
    </svg>
  );
}

// ── Donut ──
export function Donut({ parts, total, size = 132, thick = 16, label, onPick }) {
  const r = (size - thick) / 2, c = 2 * Math.PI * r;
  const sum = parts.reduce((s, p) => s + p.n, 0);
  let off = 0;
  const gap = parts.length > 1 ? 2 : 0;
  return (
    <svg className="donut" viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label={label}>
      <circle cx={size / 2} cy={size / 2} r={r} className="ring" strokeWidth={thick} fill="none" />
      {sum > 0 && parts.map((p) => {
        const len = (p.n / sum) * c;
        const el = (
          <circle key={p.key} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={p.color} strokeWidth={thick}
            strokeDasharray={`${Math.max(0.1, len - gap)} ${c}`} strokeDashoffset={-off} className="seg grow"
            transform={`rotate(-90 ${size / 2} ${size / 2})`} tabIndex={0} {...tipProps(`${p.label} · ${fmt(p.n)} (${Math.round((p.n / sum) * 100)}%)`)} {...keyAct(onPick && (() => onPick(p)))}
            onClick={() => onPick?.(p)} style={{ cursor: onPick ? 'pointer' : 'default' }} />
        );
        off += len;
        return el;
      })}
      <text x="50%" y="50%" dy="0.35em" textAnchor="middle" className="donut-n">{fmt(total ?? sum)}</text>
    </svg>
  );
}

// ── SplitBar: 100% 가로 분할 ──
export function SplitBar({ parts, label, onPick }) {
  const sum = parts.reduce((s, p) => s + p.n, 0);
  return (
    <div className="splitbar" role="img" aria-label={label} onKeyDown={arrowNav}>
      {sum === 0 ? <span className="sb-empty" />
        : parts.filter((p) => p.n > 0).map((p) => (
          <span key={p.key} className="sb-seg grow-x" style={{ flexGrow: p.n, background: p.color }} tabIndex={0}
            {...tipProps(`${p.label} · ${fmt(p.n)} (${Math.round((p.n / sum) * 100)}%)`)} {...keyAct(onPick && (() => onPick(p)))} onClick={() => onPick?.(p)} />
        ))}
    </div>
  );
}

// ── DotScale: 날짜 칸마다 점을 위로 쌓는 눈금 ──
export function DotScale({ buckets, dots, label, onPick, maxDots = 5 }) {
  return (
    <div className="dotscale" role="img" aria-label={label} onKeyDown={arrowNav}>
      {buckets.map((b) => {
        const mine = dots.filter((d) => d.bucket === b.key);
        return (
          <div key={b.key} className={`ds-col${b.weekend ? ' wkend' : ''}${b.key === 'late' ? ' late' : ''}${b.today ? ' today' : ''}${b.edge ? ' edge' : ''}`}>
            <div className="ds-dots">
              {mine.slice(0, maxDots).map((d) => (
                <span key={d.id} className={`ds-dot${d.square ? ' sq' : ''}`} style={{ '--c': d.color }} tabIndex={0} role="button" aria-label={d.tip} {...tipProps(d.tip)} {...keyAct(onPick && (() => onPick(d)))} onClick={() => onPick?.(d)} />
              ))}
              {mine.length > maxDots && <span className="ds-more">+{mine.length - maxDots}</span>}
            </div>
            <div className="ds-lb mono">{b.label}</div>
          </div>
        );
      })}
    </div>
  );
}

// ── Meter: 진행 막대 ──
export function Meter({ value, goal, label }) {
  const p = goal > 0 ? Math.min(1, value / goal) : 0;
  return (
    <div className="meter" role="img" aria-label={label}>
      <span className="meter-fill grow-x" style={{ width: `${p * 100}%` }} />
    </div>
  );
}

// ── RhythmGrid: 요일(행) × 시(열) 168칸 ──
export function RhythmGrid({ grid, label, tip, highlight }) {
  const C = 15, G = 2, top = 14, left = 18;
  const W = left + 24 * (C + G), H = top + 7 * (C + G);
  const max = Math.max(1, ...grid.flat());
  const lv = (v) => (v <= 0 ? 0 : Math.min(4, Math.ceil((v / max) * 4)));
  const DAYS = '월화수목금토일';
  return (
    <svg className="rhythm" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} onKeyDown={arrowNav}>
      {[0, 6, 12, 18].map((h) => <text key={h} x={left + h * (C + G)} y={9} className="tick">{h}시</text>)}
      {grid.map((row, d) => (
        <g key={d}>
          <text x={0} y={top + d * (C + G) + C - 3} className="tick">{DAYS[d]}</text>
          {row.map((v, h) => {
            const hot = highlight && highlight.dow === d && h >= highlight.from && h < highlight.to;
            return (
              <rect key={h} x={left + h * (C + G)} y={top + d * (C + G)} width={C} height={C} rx="2.5"
                className={`cell l${lv(v)}${hot ? ' hot' : ''}`} tabIndex={v > 0 ? 0 : -1} {...(v > 0 ? tipProps(tip(d, h, v)) : {})} />
            );
          })}
        </g>
      ))}
    </svg>
  );
}

// ── Diverge: 날마다 위(들어옴)·아래(처리) 막대 + 남은 양 선 ──
export function Diverge({ days, label, tip, height = 150 }) {
  const W = 1000, H = height, padL = 28, padR = 34, padT = 8, padB = 18;
  const iw = W - padL - padR, ih = H - padT - padB;
  const n = Math.max(1, days.length), col = iw / n, bw = col * 0.56;
  const m = niceMax(Math.max(1, ...days.map((d) => Math.max(d.in, d.out))));
  const mid = padT + ih / 2;
  const yb = niceMax(Math.max(1, ...days.map((d) => d.backlog)));
  const ly = (v) => padT + ih - (v / yb) * ih;
  return (
    <svg className="diverge" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} onKeyDown={arrowNav}>
      {days.map((d, i) => d.weekend && <rect key={`w${i}`} x={padL + col * i} y={padT} width={col} height={ih} className="wkend" />)}
      <line x1={padL} x2={W - padR} y1={mid} y2={mid} className="ax" />
      <text x={padL - 6} y={padT + 8} className="tick" textAnchor="end">+{m}</text>
      <text x={padL - 6} y={padT + ih} className="tick" textAnchor="end">−{m}</text>
      <text x={W - padR + 6} y={padT + 8} className="tick">{yb}</text>
      {days.map((d, i) => {
        const x = padL + col * i + (col - bw) / 2;
        const hi = (d.in / m) * (ih / 2), ho = (d.out / m) * (ih / 2);
        return (
          <g key={d.d} className="col" tabIndex={0} {...tipProps(tip(d))}>
            <rect x={padL + col * i} y={padT} width={col} height={ih} className="hit" />
            {d.in > 0 && <rect x={x} y={mid - hi} width={bw} height={hi} rx="1.5" className="in" />}
            {d.out > 0 && <rect x={x} y={mid} width={bw} height={ho} rx="1.5" className="out" />}
          </g>
        );
      })}
      <polyline points={days.map((d, i) => `${padL + col * i + col / 2},${ly(d.backlog)}`).join(' ')} className="line" fill="none" />
      {days.map((d, i) => (new Date(`${d.d}T00:00`).getDay() === 1 ? <text key={`t${i}`} x={padL + col * i + col / 2} y={H - 4} className="tick" textAnchor="middle">{+d.d.slice(5, 7)}/{+d.d.slice(8, 10)}</text> : null))}
    </svg>
  );
}
