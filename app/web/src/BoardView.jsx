// 프로세스 보드 #/board — 상태 열 4개(+ 완료). 주소 ?s=검수 면 그 열로 (편의성 고도화 3.9)
//   좁은 영역(720px 아래)은 상태 탭 + 세로 목록, 넓으면 그 열로 옮겨 한 번 반짝
import { useEffect, useRef, useState } from 'react';
import { DeptTag, EngineBadge, StatusTag, engineOfTask } from './TaskBits.jsx';
import { shortTime, taskLine, useWidth } from './util.js';
import { workingIds } from './useSessions.js';

const COLS = [
  { status: '결정대기', label: '내 결정', c: 'var(--warn)' },
  { status: '실행중', label: '실행 중', c: 'var(--accent)' },
  { status: '대기예약', label: '예약', c: 'var(--num)' },
  { status: '검수', label: '검수', c: 'var(--ok)' },
];
const DONE_COL = { status: '완료', label: '완료', c: 'var(--faint)' };

export function BoardView({ ctx, dept }) {
  const want = ctx.route.s ?? null;
  const [done, setDone] = useState(want === '완료');
  const [tab, setTab] = useState(want ?? COLS[0].status);
  const root = useRef(null);
  const narrow = useWidth(root) < 720;
  const working = workingIds(ctx.sessions);
  const tasks = ctx.state.tasks.filter((t) => !dept || t.dept === dept).sort((a, b) => b.updated.localeCompare(a.updated));
  const cols = done ? [...COLS, DONE_COL] : COLS;
  const cardsOf = (status) => tasks.filter((t) => (status === '완료' ? ['완료', '취소'].includes(t.status) : t.status === status));

  // 주소로 온 상태: 그 열로 옮기고 반짝, 좁으면 그 탭
  useEffect(() => {
    if (!want) return undefined;
    if (want === '완료') setDone(true);
    setTab(want);
    const t = setTimeout(() => {
      const el = root.current?.querySelector(`[data-status="${want}"]`);
      if (el) { el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
    }, 60);
    return () => clearTimeout(t);
  }, [want]);

  const card = (t) => (
    <button key={t.id} className={`card ${t.runtime.phase === '실행' || working.has(t.id) ? 'live' : ''} ${ctx.pendingByTask[t.id] ? 'decide' : ''}`} onClick={(e) => ctx.pick(t.id, e)} onAuxClick={(e) => ctx.pick(t.id, e)} aria-current={ctx.route.panel === t.id || undefined}>
      <div className="card-top"><span>{t.id}</span><span className="grow" /><span>{shortTime(t.updated)}</span></div>
      <div className="card-title">{t.title}<EngineBadge engine={engineOfTask(t)} /></div>
      {taskLine(t, ctx.live) && <div className="card-body">{taskLine(t, ctx.live)}</div>}
      <div className="card-foot"><DeptTag name={t.dept} color={ctx.deptColor[t.dept]} /><StatusTag task={working.has(t.id) ? { ...t, live: true } : t} pending={ctx.pendingByTask[t.id]} /></div>
    </button>
  );

  return (
    <div className="page" style={{ maxWidth: 'none' }} ref={root}>
      <div className="eyebrow">
        <span className="ebox" />보드 · <b>{dept ?? '전체'}</b>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 12 }}>
          {want && <button className="linkbtn" onClick={() => history.back()}>← 돌아가기</button>}
          {!narrow && <button className="linkbtn" onClick={() => setDone((v) => !v)}>{done ? '완료 열 숨기기' : '완료 열 보기'}</button>}
        </span>
      </div>
      <h1 className="doc-title">프로세스 보드</h1>
      {narrow ? (
        <>
          <div className="seg2 board-tabs" role="tablist" aria-label="상태">
            {[...COLS, DONE_COL].map((c) => (
              <button key={c.status} role="tab" aria-selected={tab === c.status} className={tab === c.status ? 'on' : ''} onClick={() => { setTab(c.status); ctx.patchRoute?.({ s: c.status }); }}>
                {c.label} <span className="mono">{cardsOf(c.status).length}</span>
              </button>
            ))}
          </div>
          <div className="cards board-list" data-status={tab}>
            {cardsOf(tab).length === 0 ? <div className="empty-line" style={{ textAlign: 'center' }}>—</div> : cardsOf(tab).map(card)}
          </div>
        </>
      ) : (
        <div className="board" style={{ '--cols': cols.length }}>
          {cols.map((col) => {
            const cards = cardsOf(col.status);
            return (
              <section key={col.status} className="col" data-status={col.status}>
                <div className="col-head"><span className="bar" style={{ '--c': col.c }} />{col.label}<span className="num">{cards.length}</span></div>
                <div className="cards">
                  {cards.length === 0 && <div className="empty-line" style={{ textAlign: 'center' }}>—</div>}
                  {cards.map(card)}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
