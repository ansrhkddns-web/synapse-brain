// 처음 세팅 마법사 틀: 위 줄 · 단계 줄 · 본문 · 아래 줄 (설계서 7.1)
//   App이 lazy()로 따로 불러온다 — 평소 화면 번들에는 들지 않는다
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Icon } from '../icons.jsx';
import { useMedia } from '../util.js';
import { useSetup } from './useSetup.js';
import { FootCtx, STEPS, STEP_NAMES, setInstallDir } from './bits.jsx';
import { StepStart } from './StepStart.jsx';
import { StepAi } from './StepAi.jsx';
import { StepChief } from './StepChief.jsx';
import { StepDepts } from './StepDepts.jsx';
import { StepFinish } from './StepFinish.jsx';
import './setup.css';

const ONLY_TITLE = { depts: '부서 추가·고치기', ai: 'AI 연결' };
const BODY = { start: StepStart, ai: StepAi, chief: StepChief, depts: StepDepts, finish: StepFinish };

export function SetupWizard({ only = null, theme = 'dark', onTheme, onExit }) {
  const s = useSetup();
  const { status, state, error, saveNow, go, flush } = s;
  const narrow = useMedia('(max-width: 1100px)');
  const [stepsOpen, setStepsOpen] = useState(false);
  const [footEl, setFootEl] = useState(null);
  const bodyRef = useRef(null);

  const step = only ?? (STEPS.includes(state?.step) ? state.step : 'start');
  const done = state?.done ?? {};
  const skipped = state?.skipped ?? [];
  // B·C 길(톱니·팔레트·+로 들어옴)이거나 이미 끝낸 PC면 「닫기」, 처음 실행 흐름이면 「나중에 계속」
  const firstFlow = !!status?.firstRun && !only;

  useEffect(() => { bodyRef.current?.scrollTo?.(0, 0); setStepsOpen(false); }, [step]);

  const exit = useCallback(async (to) => { await flush(); onExit(to); }, [flush, onExit]);
  const later = useCallback(async () => {
    await flush();
    try { await api.setupLater(); } catch { /* 옛 서버면 그냥 나간다 */ }
    onExit('#/');
  }, [flush, onExit]);

  // 다음: 이 단계를 끝냄으로 적고 다음 단계로. skip이면 건너뜀으로만 적는다. also: 끝냈지만 건너뜀 표시도 남긴다(로그인 없이 다음)
  const next = useCallback(async (cur, { skip = false, also = false, to = null } = {}) => {
    const d = { ...done, ...(skip ? {} : { [cur]: true }) };
    const sk = skip || also ? [...new Set([...skipped, cur])] : skipped.filter((x) => x !== cur);
    if (only) { await saveNow({ done: d, skipped: sk }); exit(to ?? undefined); return; }
    const nx = STEPS[STEPS.indexOf(cur) + 1] ?? cur;
    await saveNow({ done: d, skipped: sk, step: nx });
  }, [done, skipped, only, saveNow, exit]);
  const back = useCallback(() => { const i = STEPS.indexOf(step); if (i > 0) go(STEPS[i - 1]); }, [step, go]);

  // 단축키: Alt+← 뒤로, Alt+→ 다음 단계로 옮겨 보기 (저장 버튼은 누르지 않는다). Esc는 열린 창이 스스로 닫는다
  useEffect(() => {
    if (only) return undefined;
    const onKey = (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const i = STEPS.indexOf(step);
      if (e.key === 'ArrowLeft' && i > 0) { e.preventDefault(); go(STEPS[i - 1]); }
      else if (e.key === 'ArrowRight' && i < STEPS.length - 1) { e.preventDefault(); go(STEPS[i + 1]); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [only, step, go]);

  const top = (
    <header className="su-top">
      <span className="brand-name">SYNAPSE BRAIN</span>
      <span className="su-top-sub">{only ? ONLY_TITLE[only] : '처음 세팅'}</span>
      <span className="grow" />
      {s.saveErr && <span className="su-top-err" title={s.saveErr}>진행 저장 실패 — {s.saveErr}</span>}
      {firstFlow
        ? <button className="btn ghost" onClick={later}>나중에 계속</button>
        : <button className="btn ghost" onClick={() => exit()}>닫기</button>}
      <button className="iconbtn" onClick={onTheme} title={theme === 'dark' ? '라이트 테마로' : '다크 테마로'} aria-label="테마 바꾸기">
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
      </button>
    </header>
  );

  // 옛 서버(경로 없음)거나 서버가 꺼졌으면: 한 줄 안내와 닫기
  if (error) {
    return (
      <div className="setup only">
        {top}
        <main className="su-body"><div className="su-in">
          <h1 className="su-h1">처음 세팅을 열 수 없어요</h1>
          <p className="su-sub">{error.status === 404 ? '이 서버는 아직 처음 세팅을 모릅니다. 서버를 새 판으로 켜 주세요.' : error.message}</p>
          <button className="btn" onClick={() => s.reload()}>다시 시도</button>
        </div></main>
        <footer className="su-foot"><span className="grow" /><button className="btn primary" onClick={() => onExit()}>닫기</button></footer>
      </div>
    );
  }
  if (!status || !state) return <div className="setup only">{top}<div className="boot">불러오는 중…</div><footer className="su-foot" /></div>;

  const Body = BODY[step];
  const mark = (k) => (k === step ? 'on' : done[k] ? 'done' : skipped.includes(k) ? 'skip' : '');
  const markText = (k) => (k === step ? '●' : done[k] ? '✓' : skipped.includes(k) ? '건너뜀' : '○');
  const stepList = (
    <nav className={`su-steps ${narrow ? 'drop' : ''}`} aria-label="단계">
      {STEPS.map((k, i) => (
        <button key={k} className={`su-step ${mark(k)}`} onClick={() => go(k)} aria-current={k === step ? 'step' : undefined}>
          <span className="su-step-n mono">{i + 1}</span>
          <span className="su-step-name">{STEP_NAMES[k]}</span>
          <span className="su-step-st">{markText(k)}</span>
        </button>
      ))}
      <span className="grow" />
      <div className="su-steps-foot">건너뜀 <span className="mono">{skipped.length}</span></div>
    </nav>
  );

  const w = { ...s, step, only, next, back, exit, later, narrow, firstFlow, paths: status.paths ?? {} };
  setInstallDir(w.paths.brain);
  return (
    <FootCtx.Provider value={footEl}>
      <div className={`setup ${only ? 'only' : ''} ${narrow ? 'narrow' : ''}`}>
        {top}
        {!only && !narrow && stepList}
        {!only && narrow && (
          <div className="su-steps-row">
            <button className="su-steps row" onClick={() => setStepsOpen((v) => !v)} aria-expanded={stepsOpen}>
              {STEPS.map((k, i) => <span key={k} className={`su-dotn mono ${mark(k)}`}>{done[k] && k !== step ? '✓' : i + 1}</span>)}
              <b className="su-steps-now">{STEP_NAMES[step]}</b>
              <span className="grow" />
              <Icon name="chev" size={13} className={`chev ${stepsOpen ? 'open' : ''}`} />
            </button>
            {stepsOpen && stepList}
          </div>
        )}
        <main className="su-body" ref={bodyRef}>
          <div className="su-in"><Body key={step} w={w} /></div>
        </main>
        <footer className="su-foot" ref={setFootEl} />
      </div>
    </FootCtx.Provider>
  );
}

export default SetupWizard;
