import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, subscribe } from './api.js';
import { linkTarget } from './util.js';
import { TopBar } from './TopBar.jsx';
import { Sidebar } from './Sidebar.jsx';
import { StatusBar } from './StatusBar.jsx';
import { Overview } from './Overview.jsx';
import { Desk } from './Desk.jsx';
import { useSessions, liveSessions, useSeen, unseenAnswers, actionItems } from './useSessions.js';
import { useMedia } from './util.js';
import { SynapseField } from './SynapseField.jsx';
import { DocPage } from './DocPage.jsx';
import { setLinkInfo } from './Markdown.jsx';
import { BoardView } from './BoardView.jsx';
import { TimelineView } from './TimelineView.jsx';
import { TaxCalendar } from './TaxCalendar.jsx';
import { CommandBar } from './CommandBar.jsx';
import { Palette } from './Palette.jsx';
import { PreviewPopover } from './Preview.jsx';
import { TabBar } from './TabBar.jsx';
import { Inspector } from './Inspector.jsx';

// 그래프(WebGL)는 열 때만 불러온다
const GraphView = lazy(() => import('./GraphView.jsx').then((m) => ({ default: m.GraphView })));
const MapView = lazy(() => import('./MapView.jsx').then((m) => ({ default: m.MapView })));
// 처음 세팅 마법사도 열 때만 (평소 번들을 키우지 않는다)
const SetupWizard = lazy(() => import('./setup/SetupWizard.jsx').then((m) => ({ default: m.SetupWizard })));
const SETUP_ONLY = ['ai', 'depts'];

// 주소: #/ 데스크  #/dash 데스크의 대시보드 탭  #/dept/비서(데스크를 부서로 거름)  #/dept/비서/dash  #/doc/W-261030-001  #/map  #/board  #/timeline  #/memory(기억 = 그래프 보기, #/graph도 됨)
//   #/overview  예전 개요 (남겨 둠)  #/setup 처음 세팅  #/setup/ai · #/setup/depts 그 단계만
//   + ?p=W-261030-004  오른쪽 패널에 연 작업 (가운데 보기와 같이 뜬다)  ?p=cc:<세션 id>  작업 기록 전 바깥 세션(읽기 전용)
//   ?p=inbox  결재함 · ?p=activity  PC 작업 (P0에선 그대로 둔다)
//   + ?t=result  패널 탭(chat|result|log|doc)  ?f=fresh  데스크에서 갈 묶음(mine|fresh|todo|live, 쓰고 나면 뗌)  ?s=검수  보드 상태 (편의성 고도화 3.5·3.6·3.9)
const TABS = ['chat', 'result', 'log', 'doc'];
const FOCUS = ['mine', 'fresh', 'todo', 'live'];
export const BOARD_STATUS = ['결정대기', '실행중', '대기예약', '검수', '완료'];
// 되돌리기 줄: 6초 동안 「되돌리기」. 누르면 run() — 성공하면 "되돌렸어요" 1.5초, 실패하면 서버 말 4초 (편의성 고도화 3.7)
function UndoBar({ undo, onDone }) {
  const [phase, setPhase] = useState({ k: 'offer' });
  useEffect(() => { setPhase({ k: 'offer' }); }, [undo.at]);
  useEffect(() => {
    const ms = phase.k === 'offer' ? (undo.ms ?? 6000) : phase.k === 'done' ? 1500 : phase.k === 'err' ? 4000 : null;
    if (ms == null) return undefined;
    const t = setTimeout(onDone, ms);
    return () => clearTimeout(t);
  }, [phase, undo.at, onDone]);
  const run = async () => {
    setPhase({ k: 'busy' });
    try { await undo.run(); setPhase({ k: 'done' }); } catch (e) { setPhase({ k: 'err', msg: e.message }); }
  };
  return (
    <div className="undo-bar" role="status">
      {phase.k === 'done' ? <span>되돌렸어요</span>
        : phase.k === 'err' ? <span className="err">{phase.msg}</span>
          : <><span>{undo.text}</span><button className="linkbtn" onClick={run} disabled={phase.k === 'busy'}>되돌리기</button></>}
    </div>
  );
}

function parseRoute() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const h = decodeURIComponent(path);
  const qs = new URLSearchParams(query);
  const panel = qs.get('p') || null;
  // 기록 화면의 날짜 거르기 #/timeline?date=2026-11-24
  // 실제 달력 날짜만 (2026-02-31 같은 것은 거른다 — 코덱스 리뷰 #22)
  const date = (() => {
    const v = qs.get('date') ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const d = new Date(`${v}T00:00`);
    return !Number.isNaN(d.getTime()) && `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` === v ? v : null;
  })();
  const [view0, ...rest] = h.split('/');
  if (view0 === 'setup') return { view: 'setup', only: SETUP_ONLY.includes(rest[0]) ? rest[0] : null, panel: null };
  const view = view0 === 'memory' ? 'graph' : view0;   // 기억 = 그래프 보기
  const arg = rest.join('/') || null;
  const r = view === 'doc' && arg ? { view: 'doc', name: arg }
    : view === 'dash' ? { view: 'desk', tab: 'dash' }
    : view === 'dept' && arg ? (arg.endsWith('/dash') ? { view: 'desk', dept: arg.slice(0, -5), tab: 'dash' } : { view: 'desk', dept: arg })
      : ['graph', 'board', 'timeline', 'map', 'calendar', 'overview'].includes(view) ? { view, dept: arg }
        : { view: 'desk' };
  const t = TABS.includes(qs.get('t')) && panel ? qs.get('t') : null;
  const f = FOCUS.includes(qs.get('f')) && r.view === 'desk' ? qs.get('f') : null;
  const st = BOARD_STATUS.includes(qs.get('s')) && r.view === 'board' ? qs.get('s') : null;
  return { ...r, panel, ...(r.view === 'timeline' && date ? { date } : {}), ...(t ? { t } : {}), ...(f ? { f } : {}), ...(st ? { s: st } : {}) };
}
const toHash = (r) => (r.view === 'setup' ? `#/setup${SETUP_ONLY.includes(r.only) ? `/${r.only}` : ''}` : r.view === 'doc' ? `#/doc/${encodeURIComponent(r.name)}`
  : ['graph', 'board', 'timeline', 'map', 'calendar', 'overview'].includes(r.view) ? `#/${r.view === 'graph' ? 'memory' : r.view}${r.dept ? `/${encodeURIComponent(r.dept)}` : ''}`
    : r.dept ? `#/dept/${encodeURIComponent(r.dept)}${r.tab === 'dash' ? '/dash' : ''}` : r.tab === 'dash' ? '#/dash' : '#/') + (() => { const q = [r.view === 'timeline' && r.date && `date=${r.date}`, r.view === 'board' && BOARD_STATUS.includes(r.s) && `s=${encodeURIComponent(r.s)}`, r.view === 'desk' && FOCUS.includes(r.f) && `f=${r.f}`, r.panel && `p=${encodeURIComponent(r.panel)}`, r.panel && TABS.includes(r.t) && `t=${r.t}`].filter(Boolean).join('&'); return q ? `?${q}` : ''; })();

const store = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* 저장 못 해도 됨 */ } },
};

export function App() {
  const [state, setState] = useState(null);
  const [graph, setGraph] = useState(null);
  const [error, setError] = useState(null);
  const [connected, setConnected] = useState(false);
  // 해시 없이 들어오면 데스크(#/). #/map·#/doc/… 같은 직접 주소는 그대로 (새로고침해도 유지)
  const [route, setRoute] = useState(() => {
    if (!location.hash || location.hash === '#') history.replaceState(null, '', '#/');
    return parseRoute();
  });
  const desk = useSessions();
  const [live, setLive] = useState({});
  const [tick, setTick] = useState(0);
  const [palette, setPalette] = useState(false);
  const [theme, setTheme] = useState(() => store.get('brain.theme', 'dark'));
  // 사이드바 접기 — 이 브라우저에 기억 (접어도 왼쪽 아이콘 줄과 펼치기 버튼은 남는다)
  const [sideOff, setSideOff0] = useState(() => { try { return localStorage.getItem('brain.sideOff') === '1'; } catch { return false; } });
  const setSideOff = useCallback((f) => setSideOff0((v) => {
    const n = typeof f === 'function' ? f(v) : f;
    try { localStorage.setItem('brain.sideOff', n ? '1' : '0'); } catch { /* 없어도 됨 */ }
    return n;
  }), []);
  // 좁은 창(1100px 이하): 사이드바는 기본 접힘, 펼치면 겹쳐 뜬다(그때뿐). 패널은 가운데를 덮는다 (편의성 고도화 3.1)
  const narrow = useMedia('(max-width: 1100px)');
  const [floatSide, setFloatSide] = useState(false);
  const sideCollapsed = narrow ? !floatSide : sideOff;
  const toggleSide = useCallback(() => { if (narrow) setFloatSide((v) => !v); else setSideOff((v) => !v); }, [narrow, setSideOff]);
  useEffect(() => { if (!narrow) setFloatSide(false); }, [narrow]);
  // 되돌리기 줄 (확인 완료 뒤 6초) — { text, run, at }
  const [undo, setUndo] = useState(null);
  const [preview, setPreview] = useState(null);   // { name, x, y } — Ctrl+마우스 미리보기
  const [panelW, setPanelW] = useState(() => Number(store.get('brain.panel.w', 440)) || 440);
  useEffect(() => { store.set('brain.panel.w', String(panelW)); }, [panelW]);
  const cmdRef = useRef(null);
  // 처음 세팅 상태 (설계서 2.4): 처음 한 번 받고, 처음 실행이며 #/로 들어왔으면 #/setup으로. 옛 서버면 조용히 평소 화면
  const [setup, setSetup] = useState(null);
  const setupAuto = useRef(false);
  const loadSetup = useCallback(() => api.setupStatus().then((s) => { setSetup(s); return s; }).catch(() => null), []);
  useEffect(() => {
    loadSetup().then((s) => {
      if (s?.firstRun && (!location.hash || location.hash === '#' || location.hash === '#/')) { setupAuto.current = true; location.hash = '#/setup'; }
    });
  }, [loadSetup]);

  useEffect(() => { document.documentElement.dataset.theme = theme; store.set('brain.theme', theme); }, [theme]);
  useEffect(() => {
    const on = () => setRoute(parseRoute());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  // 보기를 바꿔도 오른쪽 패널은 그대로 둔다 (panel을 따로 주면 그것으로)
  const routeRef = useRef(route);
  routeRef.current = route;
  const go = useCallback((r) => { location.hash = toHash({ panel: routeRef.current.panel, t: routeRef.current.t, ...r }); }, []);
  // 패널 열기: opts.tab이면 그 탭으로 (새 답에서 열면 결과 탭 — 편의성 고도화 3.5)
  const inspect = useCallback((id, opts = {}) => { location.hash = toHash({ ...routeRef.current, f: null, panel: id, t: opts.tab ?? null }); }, []);
  const closePanel = useCallback(() => { location.hash = toHash({ ...routeRef.current, f: null, panel: null, t: null }); }, []);
  // 주소를 기록 없이 고친다 (탭 바꿈·f 떼기)
  const patchRoute = useCallback((r) => { history.replaceState(null, '', toHash({ ...routeRef.current, ...r })); setRoute(parseRoute()); }, []);

  // 문서 탭: 그냥 열면 지금 탭을 바꾸고, Ctrl(⌘)·가운데 클릭이면 새 탭 (옵시디언과 같음)
  const [tabs, setTabs] = useState(() => { try { return JSON.parse(store.get('brain.tabs', '[]')); } catch { return []; } });
  const lastTab = useRef(null);
  const newTab = useRef(false);
  useEffect(() => { store.set('brain.tabs', JSON.stringify(tabs)); }, [tabs]);
  const docName = route.view === 'doc' ? route.name : null;
  useEffect(() => {
    if (!docName) return;
    const name = docName;
    setTabs((t) => {
      if (t.includes(name)) return t;
      const i = t.indexOf(lastTab.current);
      if (newTab.current || i < 0) return i < 0 ? [...t, name] : [...t.slice(0, i + 1), name, ...t.slice(i + 1)];
      return t.map((x, j) => (j === i ? name : x));
    });
    newTab.current = false;
    lastTab.current = name;
    // 팔레트의 최근 문서 (8개)
    try { store.set('brain.recent', JSON.stringify([name, ...JSON.parse(store.get('brain.recent', '[]')).filter((x) => x !== name)].slice(0, 8))); } catch { /* 저장 못 해도 됨 */ }
  }, [docName]);
  const open = useCallback((name, opts = {}) => { newTab.current = !!opts.newTab; go({ view: 'doc', name }); }, [go]);
  // 작업을 누르면: 그냥은 오른쪽 패널에, Ctrl(⌘)이면 문서 탭으로
  const pick = useCallback((id, e, opts) => { if (e?.ctrlKey || e?.metaKey || e?.button === 1) open(id, { newTab: true }); else inspect(id, opts); }, [open, inspect]);
  // 좁은 창: 보기를 옮기면 겹쳐 뜬 사이드바를 닫는다
  useEffect(() => { setFloatSide(false); }, [route.view, route.name, route.panel, route.dept]);
  const closeTab = useCallback((name) => {
    setTabs((t) => {
      const i = t.indexOf(name);
      const rest = t.filter((x) => x !== name);
      if (route.view === 'doc' && route.name === name) {
        const next = rest[Math.max(0, i - 1)];
        lastTab.current = next ?? null;
        setTimeout(() => go(next ? { view: 'doc', name: next } : { view: 'desk' }), 0);
      }
      return rest;
    });
  }, [route, go]);

  // 한 번에 하나만 돈다: 도는 동안 온 요청은 끝난 뒤 한 번만 더 (서버가 느릴 때 요청이 쌓이지 않게)
  //   지도(385KB)는 문서가 바뀌는 사건에만 다시 받고, 도구·세션 사건에는 상태만 받는다
  const running = useRef(false);
  const again = useRef(false);
  const wantGraph = useRef(true);
  const refresh = useCallback(async (withGraph = true) => {
    if (withGraph) wantGraph.current = true;
    if (running.current) { again.current = true; return; }
    running.current = true;
    try {
      do {
        again.current = false;
        const g0 = wantGraph.current;
        wantGraph.current = false;
        // 둘 다 끝날 때까지 기다린다 (하나가 먼저 실패해도 다른 요청이 남은 채 잠금이 풀리지 않게)
        const [s, g] = await Promise.allSettled([api.state(), g0 ? api.graph() : Promise.resolve(null)]);
        if (g.status === 'fulfilled' && g.value) { setLinkInfo(g.value.nodes); setGraph(g.value); }   // [[ID]] 링크에 문서 이름을 붙이려고 (그리기 전에)
        else if (g0) wantGraph.current = true;
        if (s.status === 'fulfilled') { setState(s.value); setError(g.status === 'rejected' ? g.reason.message : null); }
        else setError(s.reason.message);
      } while (again.current);
    } finally { running.current = false; }
  }, []);

  const GRAPH_EVENTS = useRef(new Set(['open', 'vault', 'task', 'decision', 'process']));
  const timer = useRef(null);
  const soonGraph = useRef(false);
  const soon = useCallback((event) => {
    if (!event || GRAPH_EVENTS.current.has(event)) soonGraph.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { const g = soonGraph.current; soonGraph.current = false; refresh(g); setTick((t) => t + 1); }, 220);
  }, [refresh]);

  useEffect(() => {
    refresh();
    return subscribe((event, data) => {
      if (event === 'open') { setConnected(true); soon('open'); return; }
      if (event === 'error') { setConnected(false); return; }
      if (event === 'text' || event === 'tool') {
        // tool 사건은 서버가 한국어 label(도구 이름)·now(지금 하는 일 한 줄)를 같이 준다
        setLive((l) => ({ ...l, [data.id]: [...(l[data.id] ?? []).slice(-30), { kind: event, text: data.text, name: data.name, label: data.label, now: data.now, at: Date.now() }] }));
        if (event === 'tool') soon('tool');
        return;
      }
      if (event === 'result') setLive((l) => { const { [data.id]: _, ...rest } = l; return rest; });
      soon(event);
    });
  }, [refresh, soon]);

  // 단축키: Ctrl+K 팔레트, Ctrl+\ 사이드바, Alt+1~5 보기 (데스크·지도·보드·기록·기억), Ctrl+. 패널
  useEffect(() => {
    const onKey = (e) => {
      if (routeRef.current.view === 'setup') return;   // 처음 세팅 중에는 평소 단축키를 쉰다 (마법사가 Alt+←/→를 쓴다)
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 'k') { e.preventDefault(); setPalette((v) => !v); }
      else if ((e.ctrlKey || e.metaKey) && k === '\\') { e.preventDefault(); toggleSide(); }
      else if (e.altKey && k === 'a') { e.preventDefault(); nextAnswer.current?.(); }
      else if (e.altKey && ['1', '2', '3', '4', '5'].includes(k)) { e.preventDefault(); go({ view: ['desk', 'map', 'board', 'timeline', 'graph'][+k - 1], dept: route.dept }); }
      else if ((e.ctrlKey || e.metaKey) && k === '.') { e.preventDefault(); if (routeRef.current.panel) closePanel(); else inspect('inbox'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, route.dept, closePanel, inspect, toggleSide]);

  // 새 답(안 본 것)·내 차례 — 상단 알약·창 제목·Alt+A가 같이 쓴다
  const [seen] = useSeen();
  const fresh = useMemo(() => unseenAnswers(desk.attention, seen), [desk.attention, seen]);
  const mineN = useMemo(() => actionItems(desk.attention).length, [desk.attention]);
  const nextAnswer = useRef(null);
  nextAnswer.current = () => { const x = fresh[0]; if (x?.task) inspect(x.task, { tab: 'result' }); };
  useEffect(() => {
    const bits = [mineN && `내 차례 ${mineN}`, fresh.length && `새 답 ${fresh.length}`].filter(Boolean);
    document.title = bits.length ? bits.join(' · ') : 'SYNAPSE BRAIN';
  }, [mineN, fresh.length]);
  const offerUndo = useCallback((u) => setUndo({ ...u, at: Date.now() }), []);
  // 마법사에서 나가기: 처음 실행 흐름이면 데스크, 톱니·팔레트·+로 왔으면 들어오기 전 주소. 나갈 때 상태·지도를 다시 받는다
  const exitSetup = useCallback((to) => {
    let from = null;
    try { from = sessionStorage.getItem('brain.setup.from'); sessionStorage.removeItem('brain.setup.from'); } catch { /* 없어도 됨 */ }
    const back = setupAuto.current || !from || from.startsWith('#/setup') ? '#/' : from;
    setupAuto.current = false;
    location.hash = typeof to === 'string' && to ? to : back;
    refresh(true);
    loadSetup();
  }, [refresh, loadSetup]);

  const ctx = useMemo(() => {
    if (!state) return null;
    const pendingByTask = {};
    for (const d of state.pending) (pendingByTask[linkTarget(d.task)] ??= []).push(d);
    return {
      state, graph, live, tick, go, open, refresh, route, inspect, closePanel, pick, patchRoute, narrow, offerUndo, freshCount: fresh.length, mineCount: mineN,
      setup, reloadSetup: loadSetup,
      nextAnswer: () => nextAnswer.current?.(),
      // 데스크: 세션 통합 조회 · 내 차례 · 칩 글 (5초 + 서버 사건)
      sessions: desk.sessions, attention: desk.attention, chips: desk.chips, reloadSessions: desk.soon,
      deptColor: Object.fromEntries(state.depts.map((d) => [d.name, d.color])),
      pendingByTask,
      focusCommand: () => cmdRef.current?.focus(),
      openPalette: (q) => setPalette(typeof q === 'string' ? { q } : true),
      closeSide: () => setFloatSide(false),
      preview: (name, x, y) => setPreview((p) => (p?.name === name ? p : { name, x, y })),
      hidePreview: () => setPreview(null),
    };
  }, [state, graph, live, tick, go, open, refresh, route, inspect, closePanel, pick, patchRoute, narrow, offerUndo, fresh.length, mineN, desk.sessions, desk.attention, desk.chips, desk.soon, setup, loadSetup]);

  const escRef = useRef({});
  escRef.current = { palette: !!palette, preview: !!preview, floatSide, narrow };
  // 페이지가 바뀌거나 Esc면 미리보기를 닫는다
  useEffect(() => { setPreview(null); }, [route.view, route.name, route.dept]);
  useEffect(() => {
    // Esc 차례: 팔레트(자기가 닫음) → 미리보기 → 겹친 사이드바 → (좁은 창) 패널. 입력 칸·한글 조합 중이면 패널은 안 닫음
    const esc = (e) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      if (escRef.current.palette) return;
      if (escRef.current.preview) { setPreview(null); return; }
      if (escRef.current.floatSide) { setFloatSide(false); return; }
      const el = document.activeElement;
      if (el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return;
      if (escRef.current.narrow && routeRef.current.panel) closePanel();
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [closePanel]);

  // 처음 세팅은 평소 틀(사이드바·패널·명령 막대) 없이 창 전체를 쓴다
  if (route.view === 'setup') {
    return (
      <Suspense fallback={<div className="boot">처음 세팅 불러오는 중…</div>}>
        <SetupWizard only={route.only ?? null} theme={theme} onTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))} onExit={exitSetup} />
      </Suspense>
    );
  }

  if (!ctx) {
    return <div className="boot">{error ? <>서버에 연결할 수 없음 — {error}<br />app 폴더에서 npm start</> : '불러오는 중…'}</div>;
  }

  const dept = route.dept ?? null;
  return (
    <div className={`shell ${sideCollapsed ? 'side-off' : ''} ${route.panel ? 'has-panel' : ''} ${narrow ? 'narrow' : ''} ${narrow && floatSide ? 'side-float' : ''}`} style={{ '--panel-w': `${panelW}px` }}>
      <TopBar ctx={ctx} onSearch={() => setPalette(true)} />
      <Sidebar ctx={ctx} collapsed={sideCollapsed} onToggle={toggleSide} />
      {narrow && floatSide && <div className="side-scrim" onClick={() => setFloatSide(false)} aria-hidden />}
      <main className="main">
        {/* 시냅스 망은 앱에 하나 — 탭을 옮겨도 같은 망, 같은 신호가 이어서 흐른다. 지도·기억은 자기 그림이 있어 숨김 */}
        <SynapseField depts={state?.depts ?? []} sessions={liveSessions(ctx.sessions ?? [])} off={route.view === 'map' || route.view === 'graph' || route.view === 'doc'} />
        <TabBar ctx={ctx} tabs={tabs} active={route.view === 'doc' ? route.name : null} onClose={closeTab} />
        {route.view === 'map' ? (
          <div style={{ position: 'relative', flex: 1, minHeight: 0 }}><Suspense fallback={<div className="boot">지도 불러오는 중…</div>}><MapView ctx={ctx} dept={dept} /></Suspense></div>
        ) : route.view === 'graph' ? (
          <div style={{ position: 'relative', flex: 1, minHeight: 0 }}><Suspense fallback={<div className="boot">기억 불러오는 중…</div>}><GraphView ctx={ctx} dept={dept} /></Suspense></div>
        ) : (
          <div className="scroll" key={`${route.view}:${route.name ?? dept ?? ''}`}>
            {route.view === 'doc' ? <DocPage name={route.name} ctx={ctx} />
              : route.view === 'board' ? <BoardView ctx={ctx} dept={dept} />
                : route.view === 'timeline' ? <TimelineView ctx={ctx} dept={dept} date={route.date ?? null} />
                : route.view === 'calendar' ? <TaxCalendar ctx={ctx} />
                : route.view === 'overview' ? <Overview ctx={ctx} dept={dept} />
                : <Desk ctx={ctx} dept={dept} tab={route.tab ?? null} />}
          </div>
        )}
        <CommandBar ref={cmdRef} ctx={ctx} dept={dept} />
      </main>
      {route.panel && <Inspector key={route.panel} id={route.panel} ctx={ctx} onResize={setPanelW} width={panelW} />}
      <StatusBar ctx={ctx} connected={connected} theme={theme} onTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))} />
      {palette && <Palette ctx={ctx} initial={palette?.q ?? ''} onClose={() => setPalette(false)} />}
      {undo && <UndoBar undo={undo} onDone={() => setUndo(null)} />}
      {preview && <PreviewPopover at={preview} ctx={ctx} onClose={() => setPreview(null)} />}
    </div>
  );
}
