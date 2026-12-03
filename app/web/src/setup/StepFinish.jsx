// 5단계 마무리: 요약 · 첫 작업 맡겨 보기 · 더 켤 수 있는 것 (설계서 7.7)
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { CopyLine, Foot, STEP_NAMES, StatusRow } from './bits.jsx';
import { engineText, normalizeAi } from './EngineCard.jsx';

const FALLBACK_TASK = { dept: '비서실', text: '이 PC의 작업 루트에 어떤 프로젝트 폴더가 있는지 정리해 줘' };

export function StepFinish({ w }) {
  const [st, setSt] = useState(w.status);
  const [ai, setAi] = useState(null);
  const [depts, setDepts] = useState(null);
  const [extras, setExtras] = useState(null);
  const [presets, setPresets] = useState(null);
  const [tools, setTools] = useState(null);
  const [text, setText] = useState('');
  const [dept, setDept] = useState('비서실');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState(null);     // 맡긴 작업 id
  const [err, setErr] = useState(null);

  useEffect(() => {
    api.setupStatus().then((s) => { setSt(s); w.setStatus(s); }).catch(() => {});
    api.setupAi().then(setAi).catch(() => setAi({}));
    api.setupDepts().then((r) => setDepts(r.depts ?? [])).catch(() => setDepts([]));
    api.setupExtras().then(setExtras).catch(() => setExtras({}));
    api.setupPresets().then(setPresets).catch(() => setPresets({}));
    api.setupTools().then((t) => setTools(t.tools ?? [])).catch(() => setTools([]));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const paths = st?.paths ?? w.paths;
  const appDir = paths.brain ? `${paths.brain}\\app` : '<설치 폴더>\\app';
  // 기본 엔진을 쓸 수 있나 (멀티엔진 설계서 6.4) — 옛 서버면 Claude 로그인 그대로
  const n = normalizeAi(ai && Object.keys(ai).length ? ai : null);
  const defE = n?.defEngine ?? null;
  const loggedIn = n?.multi ? !!defE?.usable : !!ai?.claude?.loggedIn;
  const defLabel = defE?.label ?? 'Claude';
  const others = (n?.engines ?? []).filter((e) => !e.isDefault);
  const showOthers = !!n?.multi && (defE?.id !== 'claude' || others.some((e) => e.installed));
  const onlyClaude = !showOthers && defE?.id === 'claude';
  const defModel = !defE ? '—' : defE.id === 'claude' ? (ai?.defaultModel ?? '—') : (defE.models.find((m) => (m.id ?? null) === defE.model)?.label ?? defE.model ?? 'CLI 기본값 따름');
  const skipped = (w.state.skipped ?? []).filter((k) => k !== 'finish');
  const vaultRow = (st?.preflight ?? []).find((r) => r.key === 'vault');
  const packs = w.state.draft?.depts?.packs ?? [];
  const examples = (() => {
    const xs = (presets?.packs ?? []).filter((p) => packs.includes(p.id)).flatMap((p) => p.firstTasks ?? []);
    return xs.length ? xs.slice(0, 4) : [FALLBACK_TASK];
  })();
  const hooks = ai?.hooks;
  const dotnet = (tools ?? []).find((t) => t.key === 'dotnet');

  const give = async () => {
    setBusy(true); setErr(null);
    try { const { id } = await api.createTask({ dept, instruction: text.trim() }); setMade(id); setText(''); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const finish = async (to = null) => {
    try { await api.setupDone(); } catch { /* 옛 서버면 그냥 연다 */ }
    await w.flush();
    w.exit(typeof to === 'string' ? to : made ? `#/?p=${encodeURIComponent(made)}` : '#/');
  };

  const cmd = (k, fallback) => extras?.commands?.[k] ?? fallback;
  return (
    <div>
      <h1 className="su-h1">마무리</h1>
      <p className="su-sub">세팅한 내용을 확인하고, 첫 작업을 하나 맡겨 볼 수 있어요.</p>

      <section className="su-card">
        <h2 className="su-h2">요약</h2>
        {skipped.length > 0 && (
          <div className="su-warn">건너뛴 단계: {skipped.map((k, i) => <span key={k}>{i > 0 && ' · '}{STEP_NAMES[k]}</span>)} · {skipped.map((k) => <button key={k} className="linkbtn" onClick={() => w.go(k)}>{STEP_NAMES[k]} 지금 하기</button>)}</div>
        )}
        <StatusRow tone="done" name="설치 폴더" value={paths.brain} />
        <StatusRow tone={paths.workRoot ? 'done' : 'wait'} name="작업 루트" value={paths.workRoot} />
        <StatusRow tone={!ai ? 'off' : loggedIn ? 'done' : 'wait'} name="기본 엔진" value={onlyClaude || !defE ? engineText(defE) : `${defLabel} · ${engineText(defE)}`} />
        <StatusRow tone={defModel !== '—' ? 'done' : 'off'} name="기본 모델" value={defModel} />
        {showOthers && <StatusRow tone={others.some((e) => e.usable) ? 'done' : 'off'} name="다른 엔진" value={others.map((e) => `${e.label} ${engineText(e)}`).join(' · ')} />}
        <StatusRow tone={hooks?.installed ? 'done' : 'off'} name="전역 훅" value={!hooks ? '—' : hooks.installed ? `설치됨 · 사건 ${hooks.events?.length ?? 8}종` : '설치 안 함 — 두뇌가 띄운 세션만 기록돼요'} />
        {!n?.multi && <StatusRow tone={ai?.codex?.sessions ? 'done' : 'off'} name="코덱스" value={!ai ? '—' : ai.codex?.sessions ? '기록 찾음 — 30초마다 읽어 옵니다' : '코덱스를 쓰지 않는 PC예요. 할 일은 없어요'} />}
        <StatusRow tone={depts?.length ? 'done' : 'off'} name={`부서 ${depts?.length ?? ''}`}>
          <span className="su-chips">{(depts ?? []).map((d) => <span key={d.name} className="su-chip"><span className="dot" style={{ '--c': d.color }} />{d.name}</span>)}</span>
        </StatusRow>
        <StatusRow tone={vaultRow ? (vaultRow.ok ? 'done' : 'err') : 'off'} name="형식 검사" value={vaultRow?.value ?? (vaultRow ? (vaultRow.ok ? '오류 0' : '오류 있음') : '—')} />
      </section>

      <section className="su-card">
        <h2 className="su-h2">첫 작업 맡겨 보기 <span className="muted">— 선택</span></h2>
        <div className="su-chips su-examples">
          {examples.map((x, i) => <button key={i} className="su-chip btnchip" onClick={() => { setText(x.text); if (x.dept && (depts ?? []).some((d) => d.name === x.dept)) setDept(x.dept); }} title={x.text}>{x.dept} · {x.text.length > 34 ? `${x.text.slice(0, 34)}…` : x.text}</button>)}
        </div>
        <textarea className="su-input su-area" value={text} onChange={(e) => setText(e.target.value)} placeholder="부서에 맡길 일을 적어 주세요" disabled={!loggedIn} />
        <div className="su-inline">
          <label className="chipsel">부서
            <select value={dept} onChange={(e) => setDept(e.target.value)} disabled={!loggedIn}>
              {(depts?.length ? depts : [{ name: '비서실' }]).map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
            </select>
          </label>
          <span className="su-hint">{loggedIn ? '실제 호출이라 사용량이 들어요.' : `${defLabel}에 로그인해야 맡길 수 있어요 — AI 연결 단계에서 로그인하세요.`}</span>
          <span className="grow" />
          <button className="btn" disabled={!loggedIn || busy || !text.trim()} onClick={give}>{busy ? '맡기는 중…' : '맡기기'}</button>
        </div>
        {made && <div className="su-note">{made} 을 맡겼어요 — 관제실을 열면 진행이 보여요</div>}
        {err && <div className="su-warn">{err}</div>}
      </section>

      <section className="su-card">
        <h2 className="su-h2">더 켤 수 있는 것 <span className="muted">— 켜는 것은 직접</span></h2>
        <StatusRow tone={extras?.autostart?.registered ? 'done' : 'off'} name="로그인할 때 서버 자동 시작" value={extras?.autostart?.registered ? '등록됨' : '안 됨'} />
        <CopyLine text={cmd('autostart', `powershell -ExecutionPolicy Bypass -File "${appDir}\\scripts\\autostart.ps1" install`)} />
        <StatusRow tone={extras?.tray?.built ? 'done' : 'off'} name="윈도우 트레이 프로그램" value={extras?.tray?.built ? '빌드됨' : '안 됨'}
          hint={`.NET 10 SDK가 필요해요 · ${dotnet ? (dotnet.found ? `dotnet ${dotnet.version ?? '있음'}` : 'dotnet 없음') : 'dotnet 확인 중…'}`} />
        <CopyLine text={cmd('tray', `powershell -ExecutionPolicy Bypass -File "${appDir}\\desktop\\build.ps1"`)} />
        <StatusRow tone={extras?.notify?.phone ? 'done' : 'off'} name="휴대폰 알림" value={extras?.notify?.phone ? '설정됨' : '안 됨'} hint={<>app\notify.json에 아래 한 줄을 넣어요 (&lt;주제&gt;는 직접 정함)</>} />
        <CopyLine text={cmd('notify', '{"ntfy": "https://ntfy.sh/<주제>"}')} />
        <StatusRow tone={extras?.kpi?.set ? 'done' : 'off'} name="목표 지표" value={extras?.kpi?.set ? '설정됨' : '안 됨'}>
          <button className="btn sm" onClick={() => finish('#/doc/KPI')} title="세팅을 마치고 KPI 문서로 갑니다">KPI 문서 열기</button>
        </StatusRow>
      </section>

      <Foot>
        <button className="btn ghost" onClick={w.back}>← 뒤로</button>
        <span className="grow" />
        <button className="btn primary" onClick={() => finish()}>관제실 열기</button>
      </Foot>
    </div>
  );
}
