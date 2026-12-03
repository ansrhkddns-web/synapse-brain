// 왼쪽 맨 끝 아이콘 줄 + 사이드바 "작업" 보기 (원본의 프로젝트 목록):
//   부서마다 열린 작업을 바로 늘어놓고 상태 배지(선택 필요·작업 중·New), 아래에 최근 작업 10개.
//   작업을 누르면 오른쪽 패널에 연다(Ctrl은 문서 탭).
import { useEffect, useState } from 'react';
import { Icon } from './icons.jsx';
import { Kind } from './TaskBits.jsx';
import { OPEN_STATUSES, shortTime } from './util.js';
import { actionItems } from './useSessions.js';
import { openSetup } from './api.js';

const pad = (n) => String(n).padStart(2, '0');
const NEW_MS = 60 * 60 * 1000;   // 만든 지 1시간 안이면 New
const toMs = (s) => (s ? new Date(String(s).replace('T', ' ').replace(/-/g, '/')).getTime() : 0);

// 맨 왼쪽 아이콘 줄: 보기 바로가기 + 결재함(배지 = 행동 필요 수, 누르면 데스크)
// collapsed·onExpand: 사이드바를 접었을 때도 이 줄은 남고, 맨 아래 펼치기 버튼으로 되돌린다 (예전엔 접으면 되돌릴 버튼이 없었다)
export function Rail({ ctx, collapsed = false, onExpand }) {
  const { route, go, state } = ctx;
  const view = route.view === 'doc' ? null : route.view;
  const mine = ctx.attention ? actionItems(ctx.attention).length : state.needsMe ?? 0;
  const item = (v, icon, label, key) => (
    <button className={`rail-btn ${view === v ? 'on' : ''}`} onClick={() => go({ view: v, dept: route.dept })} title={`${label} (Alt+${key})`} aria-label={label}>
      <Icon name={icon} size={17} />
    </button>
  );
  return (
    <nav className="rail" aria-label="보기">
      {item('desk', 'home', '데스크', 1)}
      <button className="rail-btn" onClick={() => go({ view: 'desk', dept: null, f: 'mine' })} title={`내 차례 ${mine} — 데스크에서 보기`} aria-label={`내 차례 ${mine}`}>
        <Icon name="check" size={17} />{mine > 0 && <b className="rail-badge">{mine}</b>}
      </button>
      <span className="rail-sep" />
      {item('map', 'map', '지도', 2)}
      {item('board', 'board', '보드', 3)}
      {item('timeline', 'clock', '기록', 4)}
      {item('graph', 'graph', '기억', 5)}
      <span className="rail-grow" />
      {/* 톱니: 처음 세팅 · 부서 · AI 연결을 다시 연다 (늘 보임) */}
      <button className="rail-btn" title="처음 세팅 · 부서 · AI 연결" aria-label="세팅" onClick={() => openSetup()}>
        <Icon name="gear" size={17} />
      </button>
      {collapsed && (
        <button className="rail-btn" onClick={onExpand} title="사이드바 펼치기 (Ctrl+\)" aria-label="사이드바 펼치기">
          <Icon name="panel" size={17} />
        </button>
      )}
    </nav>
  );
}

function Badge({ t, pending }) {
  if (pending) return <span className="wbadge warn">선택 필요</span>;
  if (t.runtime?.phase === '실행') return <span className="wbadge acc"><i />작업 중</span>;
  if (t.runtime?.phase === '대기열') return <span className="wbadge num">대기열</span>;
  if (Date.now() - toMs(t.created) < NEW_MS) return <span className="wbadge new">새 작업</span>;
  if (t.status === '검수') return <span className="wbadge ok">검수</span>;
  if (t.status === '대기예약') return <span className="wbadge num">예약</span>;
  return <span className="wtime">{shortTime(t.updated)}</span>;
}

function Row({ t, ctx, sub }) {
  const pending = ctx.pendingByTask[t.id];
  const live = t.runtime?.phase === '실행';
  return (
    <button className={`wrow ${ctx.route.panel === t.id ? 'on' : ''}`} onClick={(e) => ctx.pick(t.id, e)} onAuxClick={(e) => ctx.pick(t.id, e)} title={`${t.id} · ${t.title}`}>
      <Kind type="작업" color={ctx.deptColor[t.dept]} live={live} decide={!!pending} done={!OPEN_STATUSES.includes(t.status)} />
      <span className="wname">{t.title}</span>
      {sub ? <span className="wdept">{t.dept}</span> : <Badge t={t} pending={pending} />}
    </button>
  );
}

// 부서 하나의 요약 배지 (원본의 "작업 중 · 선택 필요 · New 1")
function deptBadge(list, ctx) {
  if (list.some((t) => ctx.pendingByTask[t.id])) return <span className="wbadge warn">선택 필요</span>;
  if (list.some((t) => t.runtime?.phase === '실행')) return <span className="wbadge acc"><i />작업 중</span>;
  const fresh = list.filter((t) => Date.now() - toMs(t.created) < NEW_MS).length;
  if (fresh) return <span className="wbadge new">새 작업 {fresh}</span>;
  return null;
}

// 「부서」 머리의 + : 부서 추가·고치기(#/setup/depts)
//   styles.css의 .tadd는 줄(.trow) 안에서만 모양이 있어 머리말에서는 같은 모양을 바로 준다
const ADD_STYLE = { width: 18, height: 18, display: 'inline-grid', placeItems: 'center', borderRadius: 5, color: 'var(--faint)', cursor: 'pointer' };
export const HEAD_R = { display: 'inline-flex', alignItems: 'center', gap: 6 };
export function DeptAdd() {
  return (
    <span role="button" tabIndex={0} className="tadd" style={ADD_STYLE} title="부서 추가·고치기" aria-label="부서 추가·고치기"
      onClick={(e) => { e.stopPropagation(); openSetup('depts'); }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSetup('depts'); } }}>
      <Icon name="plus" size={11} />
    </span>
  );
}

export function WorkList({ ctx, needle }) {
  const { state, route, go } = ctx;
  const match = (t) => !needle || t.title.toLowerCase().includes(needle) || t.id.toLowerCase().includes(needle);
  const rank = (t) => (ctx.pendingByTask[t.id] ? 0 : t.runtime?.phase === '실행' ? 1 : t.status === '검수' ? 2 : 3);
  const recent = [...state.tasks].filter(match).sort((a, b) => String(b.updated).localeCompare(String(a.updated))).slice(0, 10);
  const view = route.view === 'doc' ? 'desk' : route.view;
  // 찾는 중이면 부서 묶음 대신 한 목록 — 끝난 것까지 전부, 30개씩 (편의성 고도화 3.10)
  const [more, setMore] = useState(30);
  useEffect(() => { setMore(30); }, [needle]);
  if (needle) {
    const hits = state.tasks.filter(match).sort((a, b) => rank(a) - rank(b) || String(b.updated).localeCompare(String(a.updated)));
    return (
      <div className="work">
        <div className="tree-head"><span>찾은 작업</span><span>{hits.length}</span></div>
        {hits.length === 0 && <div className="empty-line">제목·번호로는 없어요.</div>}
        {hits.slice(0, more).map((t) => <Row key={t.id} t={t} ctx={ctx} sub />)}
        {hits.length > more && <button className="wmore" onClick={() => setMore((n) => n + 30)}>{hits.length - more}개 더 보기</button>}
        <button className="wmore" onClick={() => ctx.openPalette?.(needle)}>본문에서 찾기 — Ctrl+K</button>
      </div>
    );
  }
  return (
    <div className="work">
      <div className="tree-head dept-head"><span>부서</span><span className="tree-head-r" style={HEAD_R}><DeptAdd /><span>{state.depts.length}</span></span></div>
      {state.depts.map((d) => {
        const list = state.tasks.filter((t) => t.dept === d.name && OPEN_STATUSES.includes(t.status) && match(t))
          .sort((a, b) => rank(a) - rank(b) || String(b.updated).localeCompare(String(a.updated)));
        if (needle && !list.length) return null;
        const on = route.view !== 'doc' && route.dept === d.name;
        return (
          <section key={d.name} className="wdept-sec">
            <button className={`wdept-head ${on ? 'on' : ''}`} onClick={() => go({ view, dept: on ? null : d.name })} title={on ? '부서 거르기 풀기' : `${d.name}만 보기`}>
              <span className="dot" style={{ '--c': d.color }} />
              <span className="tno">{pad(d.order ?? 0)}</span>
              <b>{d.name}</b>
              {deptBadge(list, ctx)}
              <span className="tcnt">{list.length || ''}</span>
            </button>
            {list.slice(0, 8).map((t) => <Row key={t.id} t={t} ctx={ctx} />)}
            {list.length > 8 && <button className="wmore" onClick={() => go({ view: 'board', dept: d.name })}>{list.length - 8}개 더 보기</button>}
          </section>
        );
      })}
      <div className="tree-head"><span>최근</span><span>{recent.length}</span></div>
      {recent.map((t) => <Row key={t.id} t={t} ctx={ctx} sub />)}
    </div>
  );
}
