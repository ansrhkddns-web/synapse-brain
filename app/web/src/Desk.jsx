// 데스크 (첫 화면 #/, 부서로 거르면 #/dept/<부서>): 3초 안에 "내 차례"와 "돌아가는 중"
//   머리: 날짜·시각 + 숫자 4개(내 차례 · 새 답 · 돌아가는 중 · 오늘 끝남)
//   왼쪽 위 내 차례(행동 필요) · 왼쪽 아래 새 답(읽은 것은 접음) · 오른쪽 돌아가는 중 · 아래 오늘 흐름
//   가운데 영역 폭이 720px보다 좁으면 한 열로 쌓는다 (창 폭이 아니라 이 영역의 실제 폭)
//   머리 아래 탭 두 개: 「지금」(#/) · 「대시보드」(#/dash) — 앱을 열면 늘 지금. 지금 탭에는 오늘 계기 띠 한 줄만 (Dashboard.jsx)
import { useEffect, useRef, useState } from 'react';
import { api, openSetup } from './api.js';
import { Icon } from './icons.jsx';
import { DecisionCard } from './DocPage.jsx';
import { CopyButton, SessionCard, hm, sinceText } from './SessionCard.jsx';
import { KIND } from './TimelineView.jsx';
import { OPEN_STATUSES, isToday, plain, useWidth } from './util.js';
import { BackToApp } from './SessionCard.jsx';
import { useToday, TODAY } from './TodayCards.jsx';
import { actionItems, liveSessions, unseenAnswers, useSeen, ANSWER_KINDS } from './useSessions.js';
import { Dashboard, GaugeStrip, RANGES } from './Dashboard.jsx';

const ls = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* 저장 못 해도 됨 */ } },
};

const WEEK = '일월화수목금토';
const pad = (n) => String(n).padStart(2, '0');
const KIND_TONE = { 결정: 'wait', 권한: 'wait', 입력대기: 'wait', 승인: 'wait', 실패: 'err', 멈춤의심: 'err', 검수: 'done', 새답: 'done' };
const KIND_LABEL = { 결정: '결정', 권한: '권한 요청', 입력대기: '입력 대기', 승인: '승인 기다림', 실패: '실패', 멈춤의심: '멈춤 의심', 검수: '답 왔음', 새답: '답 왔음' };

// 처음 세팅 이어하기 줄 (설계서 7.8): 「나중에 계속」으로 미뤘고 그만 보기를 안 눌렀을 때만. 상태는 App이 받은 것(ctx.setup)
const SETUP_STEP = { start: '시작', ai: 'AI 연결', chief: '관제실', depts: '부서', finish: '마무리' };
function SetupNudge({ ctx }) {
  const s = ctx.setup;
  const [hide, setHide] = useState(false);
  if (hide || s?.mode !== 'later' || s.state?.nudge === false) return null;
  const step = SETUP_STEP[s.state?.step] ?? '시작';
  const stop = async () => {
    setHide(true);
    try { await api.setupSave({ nudge: false }); ctx.reloadSetup?.(); } catch { /* 다음에 다시 뜨면 그때 */ }
  };
  return (
    <div className="emptybox" style={{ padding: '10px 14px', marginBottom: 12 }}>
      <span>처음 세팅이 <b>{step}</b> 단계에서 멈춰 있어요.</span>
      <button className="btn sm" onClick={() => openSetup()}>이어서 하기</button>
      <button className="linkbtn" onClick={stop}>그만 보기</button>
    </div>
  );
}

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 15_000); return () => clearInterval(t); }, []);
  return now;
}

export function Desk({ ctx, dept = null, tab = null }) {
  const dash = tab === 'dash';
  const [range, setRange0] = useState(() => { const v = ls.get('dash.range', 'week'); return RANGES.some((r) => r.key === v) ? v : 'week'; });
  const setRange = (v) => { setRange0(v); ls.set('dash.range', v); };
  const root = useRef(null);
  const narrow = useWidth(root) < 720;
  const now = useClock();
  const [seen, , unmark] = useSeen();
  const [showSeen, setShowSeen] = useState(false);
  const { state } = ctx;
  const taskOf = (id) => (id ? state.tasks.find((t) => t.id === id) : null);
  const inDept = (taskId, s) => !dept || (s?.task?.dept ?? taskOf(taskId)?.dept) === dept;

  const loading = ctx.sessions == null || ctx.attention == null;
  const attention = (ctx.attention ?? []).filter((x) => inDept(x.task));
  const mine = actionItems(attention);
  const answersAll = attention.filter((x) => ANSWER_KINDS.has(x.kind));
  const fresh = unseenAnswers(answersAll, seen);
  const read = answersAll.filter((x) => !fresh.includes(x));
  const sessions = (ctx.sessions ?? []).filter((s) => inDept(s.id, s) && (!dept || s.task));
  const live = liveSessions(sessions);
  const sessionOf = (taskId) => (ctx.sessions ?? []).find((s) => s.id === taskId);

  const focus = ctx.route.f;
  useEffect(() => {
    if (!focus || dash) return undefined;
    const t = setTimeout(() => {
      const el = document.getElementById(`desk-${focus}`);
      if (el) {
        el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
      }
      ctx.patchRoute?.({ f: null });
    }, 60);
    return () => clearTimeout(t);
  }, [focus, dash]); // eslint-disable-line react-hooks/exhaustive-deps
  const toF = (f) => ctx.go({ view: 'desk', dept, f });
  const todoOn = !dept || dept === TODAY.dept;

  const deptInfo = dept ? state.depts.find((d) => d.name === dept) : null;
  const units = dept ? (state.units ?? []).filter((u) => u.dept === dept) : [];

  return (
    <div className={`desk ${narrow ? 'one' : ''}`} ref={root}>
      {!dept && <SetupNudge ctx={ctx} />}
      <header className="desk-head">
        <div className="desk-when">
          <div className="desk-crumb">
            {dept ? <><button className="sc-link" onClick={() => ctx.go({ view: 'desk', dept: null })}>데스크</button><span> › </span><b>{dept}</b></> : '데스크'}
          </div>
          <h1 className="desk-date">{now.getMonth() + 1}월 {now.getDate()}일 ({WEEK[now.getDay()]}) <span className="mono">{pad(now.getHours())}:{pad(now.getMinutes())}</span></h1>
          {deptInfo?.summary && <p className="desk-sum">{deptInfo.summary}</p>}
        </div>
        <div className="desk-nums" aria-label="지금 상태">
          <Num label="내 차례" n={mine.length} tone={mine.length ? 'wait' : ''} onClick={() => toF('mine')} />
          <Num label="새 답" n={fresh.length} tone={fresh.length ? 'done' : ''} onClick={() => toF('fresh')} />
          <Num label="돌아가는 중" n={live.length} tone={live.length ? 'work' : ''} onClick={() => toF('live')} />
          <Num label="오늘 끝남" n={state.doneToday ?? 0} onClick={() => ctx.go({ view: 'timeline', dept, date: ymd(new Date()) })} />
        </div>
      </header>

      {dept && (
        <div className="desk-units">
          {units.map((u) => {
            const n = state.tasks.filter((t) => t.dept === dept && t.unit === u.name && OPEN_STATUSES.includes(t.status)).length;
            return <button key={u.name} className="sc-chip" onClick={() => ctx.open(`하위:${dept}/${u.name}`)} title={u.summary ?? ''}>{u.name}{n ? <span className="mono"> {n}</span> : null}</button>;
          })}
          <button className="sc-chip" onClick={async () => {
            const name = window.prompt(`${dept}에 추가할 하위 항목 이름`);
            if (!name?.trim()) return;
            try { const { id } = await api.createUnit({ dept, name: name.trim() }); ctx.refresh(); ctx.open(id); } catch (e) { window.alert(e.message); }
          }}><Icon name="plus" size={12} />하위 항목 추가</button>
        </div>
      )}

      <nav className="desk-tabs" aria-label="데스크 보기">
        <button className={dash ? '' : 'on'} aria-current={dash ? undefined : 'page'} onClick={() => ctx.go({ view: 'desk', dept, tab: null })}>지금</button>
        <button className={dash ? 'on' : ''} aria-current={dash ? 'page' : undefined} onClick={() => ctx.go({ view: 'desk', dept, tab: 'dash' })}>대시보드</button>
        {dash && (
          <div className="seg2" role="group" aria-label="기간">
            {RANGES.map((r) => <button key={r.key} className={range === r.key ? 'on' : ''} onClick={() => setRange(r.key)}>{r.label}</button>)}
          </div>
        )}
        <span className="grow" />
        {dash && mine.length > 0 && <button className="tab-mine" onClick={() => ctx.go({ view: 'desk', dept, tab: null })}>내 차례 {mine.length}건 →</button>}
      </nav>

      {dash ? <Dashboard ctx={ctx} dept={dept} narrow={narrow} live={live.length} range={range} toNow={() => ctx.go({ view: 'desk', dept, tab: null })} /> : (<>
      <div className="desk-grid">
        <div className="desk-col left">
          <section className="desk-sec" id="desk-mine">
            <h2 className="desk-h">내 차례 <span className="mono">{mine.length}</span></h2>
            {loading ? <div className="desk-empty">불러오는 중…</div>
              : mine.length === 0 ? <div className="desk-empty">지금 내가 할 일이 없어요. 세션이 결정을 올리거나 답을 끝내면 여기에 뜹니다.</div>
                : <div className="desk-list">{mine.map((x) => <ActionCard key={x.key} x={x} ctx={ctx} task={taskOf(x.task)} />)}</div>}
          </section>
          {todoOn && <TodoStrip ctx={ctx} />}
          <section className="desk-sec" id="desk-fresh">
            <h2 className="desk-h">새 답 <span className="mono">{fresh.length}</span>{fresh.length > 0 && <><span className="grow" /><button className="sc-link" onClick={() => ctx.nextAnswer?.()} title="Alt+A">첫 답 열기 →</button></>}</h2>
            {!loading && fresh.length === 0 && <div className="desk-empty">새로 온 답이 없어요. 세션이 턴을 끝내면 여기에 올라옵니다.</div>}
            <div className="desk-list">
              {fresh.map((x) => <AnswerCard key={x.key} x={x} ctx={ctx} s={sessionOf(x.task)} unseen />)}
              {read.length > 0 && (
                <button className="desk-fold" onClick={() => setShowSeen((v) => !v)}>{showSeen ? '본 것 접기' : `본 것 ${read.length}개`}</button>
              )}
              {showSeen && read.map((x) => <AnswerCard key={x.key} x={x} ctx={ctx} s={sessionOf(x.task)} onUnsee={() => unmark(x.task)} />)}
            </div>
          </section>
        </div>
        <div className="desk-col right">
          <section className="desk-sec" id="desk-live">
            <h2 className="desk-h">돌아가는 중 <span className="mono">{live.length}</span></h2>
            {loading ? <div className="desk-empty">불러오는 중…</div>
              : live.length === 0 ? (
                <div className="desk-empty">도는 세션이 없어요.<br />아래에서 부서에 새 일을 시키거나, Claude 앱·터미널에서 세션을 열면 여기에 보입니다.</div>
              ) : <div className="desk-list">{live.map((s) => <SessionCard key={s.id} s={s} ctx={ctx} onOpen={(e) => ctx.pick(s.id, e)} />)}</div>}
          </section>
        </div>
      </div>

      <GaugeStrip ctx={ctx} dept={dept} narrow={narrow} onOpen={() => ctx.go({ view: 'desk', dept, tab: 'dash' })} />
      <TodayFlow ctx={ctx} dept={dept} />
      </>)}
    </div>
  );
}

// 숫자가 바뀌면 굴러가듯 올라가고 한 번 빛난다
function useRoll(n) {
  const [v, setV] = useState(n);
  const cur = useRef(n);
  useEffect(() => {
    const from = cur.current; cur.current = n;
    if (from === n || matchMedia('(prefers-reduced-motion: reduce)').matches) { setV(n); return undefined; }
    const t0 = performance.now(); let raf = 0;
    const step = (t) => { const p = Math.min(1, (t - t0) / 600); setV(Math.round(from + (n - from) * (1 - (1 - p) ** 3))); if (p < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [n]);
  return v;
}
function Num({ label, n, tone, onClick }) {
  const v = useRoll(n);
  return (
    <button className={`desk-num ${tone ? `s-${tone}` : ''}`} onClick={onClick} title={`${label} 보기`}>
      <b key={n} className="roll">{v.toLocaleString('ko-KR')}</b>
      <span>{label}</span>
    </button>
  );
}
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// 내 차례 한 장: 결정·권한은 카드 안에서 답하고, 입력 대기는 앱으로 안내, 승인·실패는 공정 버튼, 멈춤 의심은 멈추기
function ActionCard({ x, ctx, task }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [note, setNote] = useState('');
  const act = async (fn, ok) => {
    setBusy(true); setMsg(null);
    try { await fn(); setMsg({ text: ok }); ctx.refresh(); ctx.reloadSessions?.(); } catch (e) { setMsg({ text: e.message, err: true }); } finally { setBusy(false); }
  };
  const decision = x.decision ? ctx.state.pending.find((d) => d.id === x.decision) : null;
  const tone = KIND_TONE[x.kind] ?? 'wait';
  const where = task ? (task.unit ? `${task.dept} / ${task.unit}` : task.dept) : null;
  const folder = x.cwd ? x.cwd.split(/[\\/]/).filter(Boolean).slice(-2).join('\\') : null;
  const openTask = (e) => x.task && ctx.pick(x.task, e);
  return (
    <div className={`sc compact t-${tone} desk-act`}>
      <div className="sc-top">
        <i className="sc-dot" aria-hidden />
        <span className={`sc-kind s-${tone}`}>{KIND_LABEL[x.kind] ?? x.kind}</span>
        <div className="sc-title">
          {x.task ? <button className="sc-tlink" onClick={openTask} title={`${x.task} 열기`}>{task?.title ?? x.title}</button> : <span>{x.title}</span>}
        </div>
        <span className="sc-id mono">{x.task ?? ''}</span>
      </div>
      <div className="sc-sub">
        {where && <span>{where}</span>}
        {x.source && <span className="sc-src">{x.source}</span>}
        {x.also?.length > 0 && x.also.map((k, i) => <span key={i} className="sc-src">+ {KIND_LABEL[k] ?? k}</span>)}
        <span className="grow" />
        {x.at && <span className="sc-quiet">{sinceText(x.at)}</span>}
      </div>

      {(x.kind === '결정' || x.kind === '권한') && (decision ? <DecisionCard decision={decision} ctx={ctx} /> : <div className="sc-body">{x.body}</div>)}

      {x.kind === '입력대기' && (
        <>
          {x.body && <div className="sc-now warn"><span className="sc-k">기다림</span><span>{x.body}</span></div>}
          <div className="desk-wait">
            {folder && <span title={`${x.cwd} — 누르면 전체 경로 복사`}>폴더 <CopyButton text={x.cwd} label={folder} /></span>}
            {x.session && <span className="sc-quiet">세션 <span className="mono">{x.session.slice(0, 8)}</span></span>}
          </div>
          <div className="sc-chips"><BackToApp title={task?.title ?? x.title} primary /></div>
          <div className="sc-note">앱에서 이 제목으로 찾아 답하세요.</div>
        </>
      )}

      {(x.kind === '승인' || x.kind === '실패') && (
        <>
          <div className="sc-body">{x.body}</div>
          <div className="sc-again">
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="덧붙일 말 (선택)" aria-label="덧붙일 말" disabled={busy} />
          </div>
          <div className="sc-chips">
            {x.kind === '승인' && <button className="sc-chip primary" disabled={busy} onClick={() => act(() => api.processApprove(x.process, note.trim()), '→ 승인 — 다음 단계로 넘겼어요')}>승인</button>}
            <button className="sc-chip" disabled={busy} onClick={() => act(() => api.processRetry(x.process, note.trim()), '→ 같은 단계를 다시 돌려요')}>다시 돌리기</button>
            {x.task && <button className="sc-chip" onClick={(e) => ctx.pick(x.task, e, { tab: 'result' })}>결과 보기</button>}
            <button className="sc-chip" onClick={(e) => ctx.pick(x.process, e)}>공정 열기</button>
          </div>
        </>
      )}

      {x.kind === '멈춤의심' && (
        <>
          <div className="sc-body">{x.body}</div>
          <div className="sc-chips">
            <button className="sc-chip stop" disabled={busy} onClick={() => act(() => api.stop(x.task), '→ 멈추기 신호를 보냈어요')}>멈추기</button>
            <button className="sc-chip" onClick={openTask}>열기</button>
          </div>
        </>
      )}
      {msg && <div className={`sc-reply ${msg.err ? 'err' : ''}`}>{msg.text}</div>}
    </div>
  );
}

// 새 답 한 장: 세션 카드(확인 완료 · 다시… 칩)를 그대로 쓰고, 세션 목록에 없으면 간단한 카드
function AnswerCard({ x, ctx, s, unseen = false, onUnsee = null }) {
  const openRes = (e) => ctx.pick(x.task, e, { tab: 'result' });
  const unsee = onUnsee && <button className="sc-chip" onClick={(e) => { e.stopPropagation(); onUnsee(); }} title="새 답 목록으로 되돌립니다">안 본 것으로</button>;
  if (s) return <SessionCard s={s} ctx={ctx} answer={x.answer} unseen={unseen} onOpen={openRes} extra={unsee} />;
  return (
    <div className="sc compact t-done clickable" role="button" tabIndex={0} onClick={openRes}>
      <div className="sc-top"><i className="sc-dot" aria-hidden /><div className="sc-title"><span>{x.title}</span></div>{unseen && <span className="sc-new">새 답</span>}<span className="sc-id mono">{x.task}</span></div>
      <div className="sc-sub"><span className="sc-state s-done">답 왔음</span><span>{x.body}</span><span className="grow" />{x.at && <span className="sc-quiet">{sinceText(x.at)}</span>}</div>
    </div>
  );
}

// 오늘 할 일 띠 (편의성 고도화 3.3): 일정비서의 마감 지남·오늘 마감·오늘 할 일·확인 못 한 것 중 지울 수 있는 것 6줄.
//   네모를 누르면 완료로 지우고 8초 동안 되돌리기. 제목을 누르면 그 할 일 패널
const TODO_KEYS = ['overdue', 'dueToday', 'todo', 'missed'];
function TodoStrip({ ctx }) {
  const [v, reload] = useToday(ctx);
  const [busy, setBusy] = useState(null);
  const [gone, setGone] = useState(() => new Set());
  const rows = [];
  for (const s of v?.sections ?? []) {
    if (!TODO_KEYS.includes(s.key)) continue;
    for (const e of s.entries) for (const c of e.items ?? [e]) if (c.clearable && !gone.has(c.id)) rows.push({ ...c, sec: s.short });
  }
  const done = async (c) => {
    setBusy(c.id);
    try {
      await api.todayDone(c.id);
      setGone((g) => new Set(g).add(c.id));
      ctx.offerUndo?.({ text: `「${plain(c.title, 30)}」 완료`, run: async () => { await api.todayDone(c.id, true); setGone((g) => { const n = new Set(g); n.delete(c.id); return n; }); reload(); }, ms: 8000 });
      ctx.refresh();
    } catch (e) { window.alert(e.message); } finally { setBusy(null); }
  };
  if (v == null) return null;
  return (
    <section className="desk-sec desk-todo" id="desk-todo">
      <h2 className="desk-h">오늘 할 일 <span className="mono">{rows.length}</span><span className="grow" /><button className="sc-link" onClick={() => ctx.open(`하위:${TODAY.dept}/${TODAY.unit}`)}>일정비서 →</button></h2>
      {rows.length === 0 ? <div className="desk-empty">지울 할 일이 없어요.</div> : (
        <ul className="todo-rows">
          {rows.slice(0, 6).map((c) => (
            <li key={c.id} className={c.late ? 'late' : ''}>
              <button className="tbox" disabled={busy === c.id} onClick={() => done(c)} aria-label="완료로 지우기" title="완료로 지우기" />
              <button className="todo-t" onClick={(e) => ctx.pick(`todo:${c.id}`, e)} title={c.title}>{c.title}</button>
              <span className={`todo-m ${c.late ? 'tc-late' : ''}`}>{c.due ? `마감 ${c.dueLabel}` : c.sec}</span>
            </li>
          ))}
          {rows.length > 6 && <li className="todo-more"><button className="sc-link" onClick={() => ctx.open(`하위:${TODAY.dept}/${TODAY.unit}`)}>나머지 {rows.length - 6}개 →</button></li>}
        </ul>
      )}
    </section>
  );
}

// 오늘 흐름: 기록(타임라인)에서 오늘 것 30개
function TodayFlow({ ctx, dept }) {
  const [events, setEvents] = useState(null);
  useEffect(() => {
    let alive = true;
    api.timeline(dept, null, 30).then((e) => alive && setEvents(e.filter((x) => isToday(x.at)))).catch(() => alive && setEvents([]));
    return () => { alive = false; };
  }, [dept, ctx.tick]);
  const seenKeys = useRef(null);
  const keyOf = (e) => `${e.at}:${e.seq}:${e.task ?? ''}`;
  // 처음 그린 뒤에 새로 들어온 줄만 반짝인다
  const fresh = new Set();
  if (events) {
    if (seenKeys.current) for (const e of events) if (!seenKeys.current.has(keyOf(e))) fresh.add(keyOf(e));
  }
  useEffect(() => { if (events) seenKeys.current = new Set(events.map(keyOf)); }, [events]);
  return (
    <section className="desk-sec desk-flow">
      <h2 className="desk-h">오늘 흐름 <span className="mono">{events?.length ?? ''}</span><span className="grow" /><button className="sc-link" onClick={() => ctx.go({ view: 'timeline', dept })}>기록 전체 →</button></h2>
      {events == null ? <div className="desk-empty">불러오는 중…</div>
        : events.length === 0 ? <div className="desk-empty">오늘 아직 기록이 없어요.</div>
          : (
            <ol className="desk-flowlist">
              {events.map((e) => {
                const k = KIND[e.kind] ?? KIND.log;
                return (
                  <li key={keyOf(e)} className={fresh.has(keyOf(e)) ? 'flash' : ''}>
                    <span className="mono">{String(e.at).slice(11, 16) || hm(e.at)}</span>
                    <span className="desk-fk" style={{ '--c': k.c }}>{k.label}</span>
                    {e.task ? <button className="sc-link mono" onClick={(ev) => ctx.pick(e.task, ev)}>{e.task}</button> : <span />}
                    <span className="desk-ft">{plain(e.text, 180)}</span>
                  </li>
                );
              })}
            </ol>
          )}
    </section>
  );
}
