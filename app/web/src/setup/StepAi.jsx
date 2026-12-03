// 2단계 AI 연결: Claude 로그인·기본 모델·시험 호출 · 전역 훅 · 코덱스 · 도구 (설계서 7.4)
//   앱은 비밀번호·토큰을 받지 않는다. 로그인은 서버가 띄운 창에서 사람이 한다
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Confirm, CopyLine, Foot, Fold, MODEL_RE, StatusRow } from './bits.jsx';

const FALLBACK_MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus — 깊게 생각하는 일', recommended: true },
  { id: 'claude-sonnet-5-5', label: 'Sonnet — 빠른 일' },
];

export function claudeText(c) {
  if (!c) return '확인 중…';
  if (!c.found) return '실행 파일을 못 찾았어요 — 패키지 설치를 다시 해 주세요';
  if (c.loggedIn) return `로그인됨 · ${c.authMethod ?? '계정'}`;
  return '로그인 안 됨';
}

export function StepAi({ w }) {
  const [ai, setAi] = useState(null);
  const [aiErr, setAiErr] = useState(null);
  const [tools, setTools] = useState(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [login, setLogin] = useState(null);   // null | 'wait' | 'stopped' | 오류 글
  const [manual, setManual] = useState(false);
  const [test, setTest] = useState(null);     // null | 'busy' | 결과
  const [custom, setCustom] = useState('');
  const [modelMsg, setModelMsg] = useState(null);
  const [confirm, setConfirm] = useState(null);   // 'install' | 'remove'
  const [hookMsg, setHookMsg] = useState(null);
  const [undoHook, setUndoHook] = useState(false);
  const polls = useRef(0);
  const pollT = useRef(null);
  const undoT = useRef(null);

  const loadAi = async () => {
    try { const a = await api.setupAi(); setAi(a); setAiErr(null); return a; } catch (e) { setAiErr(e.message); return null; }
  };
  useEffect(() => {
    loadAi();
    api.setupTools().then((t) => setTools(t.tools ?? [])).catch(() => setTools([]));
    return () => { clearTimeout(pollT.current); clearTimeout(undoT.current); };
  }, []);

  const claude = ai?.claude;
  const loggedIn = !!claude?.loggedIn;
  const models = ai?.models?.length ? ai.models : FALLBACK_MODELS;
  const model = ai?.defaultModel ?? models.find((m) => m.recommended)?.id ?? models[0].id;
  const known = models.some((m) => m.id === model);
  const [customOn, setCustomOn] = useState(false);
  useEffect(() => { if (ai && !known) { setCustomOn(true); setCustom(model); } }, [ai]); // eslint-disable-line react-hooks/exhaustive-deps

  // 3초마다 상태를 다시 잰다 (100번까지). 로그인되면 멈춘다
  const poll = () => {
    clearTimeout(pollT.current);
    pollT.current = setTimeout(async () => {
      polls.current += 1;
      const a = await loadAi();
      if (a?.claude?.loggedIn) { setLogin(null); return; }
      if (polls.current >= 100) { setLogin('stopped'); return; }
      poll();
    }, 3000);
  };
  const openLogin = async () => {
    try { await api.setupLogin(); } catch (e) { if (e.status !== 409) { setLogin(e.message); return; } }
    polls.current = 0; setLogin('wait'); poll();
  };

  const pickModel = async (id) => {
    setModelMsg(null);
    try { const r = await api.setupModel(id); setAi((a) => ({ ...a, defaultModel: r.defaultModel ?? id })); } catch (e) { setModelMsg(e.message); }
  };
  const runTest = async () => {
    setTest('busy');
    try { setTest(await api.setupTest(model)); } catch (e) { setTest({ ok: false, error: e.message }); }
  };

  const hooks = ai?.hooks;
  const hookRun = async (action) => {
    setHookMsg(null);
    try {
      const h = await api.setupHooks(action);
      setAi((a) => ({ ...a, hooks: h }));
      clearTimeout(undoT.current);
      if (action === 'install') { setUndoHook(true); undoT.current = setTimeout(() => setUndoHook(false), 8000); } else setUndoHook(false);
    } catch (e) { setHookMsg(e.message); }
    setConfirm(null);
  };

  const appDir = w.paths.brain ? `${w.paths.brain}\\app` : '<설치 폴더>\\app';
  const found = (tools ?? []).filter((t) => t.found).length;

  return (
    <div>
      <h1 className="su-h1">AI 연결</h1>
      <p className="su-sub">부서 세션을 돌리는 Claude에 로그인하고, 바깥에서 연 세션도 기록할지 고릅니다.</p>
      {aiErr && <div className="su-warn err">{aiErr}</div>}

      <section className="su-card">
        <h2 className="su-h2">Claude <span className="muted">— 부서 세션을 돌리는 본체 (필수)</span></h2>
        <StatusRow tone={!claude ? 'off' : loggedIn ? 'done' : claude.found ? 'wait' : 'err'} name="로그인" value={claudeText(claude)}>
          {claude?.found && !loggedIn && <button className="btn sm" onClick={openLogin} disabled={login === 'wait'}>로그인 창 열기</button>}
          {login === 'stopped' && <button className="btn sm" onClick={() => { polls.current = 0; setLogin('wait'); poll(); }}>다시 확인</button>}
        </StatusRow>
        {login === 'wait' && <div className="su-note">브라우저가 열리면 직접 로그인하세요. 앱은 비밀번호나 토큰을 받지 않아요. 로그인하면 여기가 저절로 바뀝니다.</div>}
        {login && !['wait', 'stopped'].includes(login) && <div className="su-warn">{login}</div>}
        {claude?.found && !loggedIn && (
          <div className="su-sub-line">
            <Fold label="직접 하기" open={manual} onToggle={() => setManual((v) => !v)} />
            {manual && <CopyLine text={`& "${appDir}\\node_modules\\@anthropic-ai\\claude-agent-sdk-win32-x64\\claude.exe" auth login`} />}
          </div>
        )}
        <StatusRow tone={ai ? 'done' : 'off'} name="기본 모델" value={null}>
          <div className="seg sm" role="radiogroup" aria-label="기본 모델">
            {models.map((m) => (
              <button key={m.id} className={!customOn && model === m.id ? 'on' : ''} onClick={() => { setCustomOn(false); pickModel(m.id); }} title={m.id}>{m.label?.split(' — ')[0] ?? m.id}</button>
            ))}
            <button className={customOn ? 'on' : ''} onClick={() => setCustomOn(true)}>직접 입력</button>
          </div>
        </StatusRow>
        {customOn && (
          <div className="su-inline">
            <input className="su-input mono" value={custom} placeholder="claude-…" onChange={(e) => setCustom(e.target.value.trim())}
              onKeyDown={(e) => { if (e.key === 'Enter' && MODEL_RE.test(custom)) pickModel(custom); }} />
            <button className="btn sm" disabled={!MODEL_RE.test(custom) || custom === model} onClick={() => pickModel(custom)}>이 모델로</button>
            <span className="su-hint">{custom && !MODEL_RE.test(custom) ? 'claude-로 시작하는 모델 이름이어야 해요' : '직접 넣은 이름은 시험 호출로 확인해 보세요'}</span>
          </div>
        )}
        <div className="su-hint">{models.find((m) => m.id === model)?.label ?? model} · 부서마다 따로 바꿀 수 있어요</div>
        {modelMsg && <div className="su-warn">{modelMsg}</div>}
        <div className="su-test">
          <button className="btn sm" onClick={runTest} disabled={!loggedIn || test === 'busy'}>시험 호출 한 번</button>
          <span className="su-hint">{test === 'busy' ? '응답 기다리는 중…'
            : test?.ok ? `응답 받음 · ${((test.ms ?? 0) / 1000).toFixed(1)}초 · ${test.model ?? model}`
              : test ? test.error ?? '실패' : loggedIn ? '실제 호출이라 사용량이 조금 들어요' : '로그인하면 쓸 수 있어요'}</span>
        </div>
        {test?.ok && test.text && <div className="su-quote">{test.text}</div>}
      </section>

      <section className="su-card">
        <h2 className="su-h2">Claude Code 세션 기록 <span className="muted">— 전역 훅 (선택)</span></h2>
        <p className="su-p">데스크톱 앱·터미널에서 직접 연 Claude Code 세션도 작업으로 기록하고, 여기서 멈추거나 지시를 이을 수 있게 합니다.</p>
        <StatusRow tone={hooks?.installed ? 'done' : 'off'} name="상태" value={hooks?.error ? '' : hooks?.installed ? `설치됨 · 사건 ${hooks.events?.length ?? hooks.all ?? 8}종` : hooks ? '설치 안 함 — 두뇌가 띄운 세션만 기록돼요' : '확인 중…'}>
          {hooks && !hooks.error && (hooks.installed
            ? <button className="btn sm danger" onClick={() => setConfirm('remove')}>훅 제거</button>
            : <button className="btn sm" onClick={() => setConfirm('install')}>훅 설치</button>)}
        </StatusRow>
        {hooks?.error && <div className="su-warn">{hooks.error}</div>}
        {hooks && !hooks.error && (
          <div className="su-box mono">
            <div><span className="faint">고칠 파일</span> {hooks.file}</div>
            <div><span className="faint">더할 사건</span> {(hooks.events?.length ? hooks.events : ['8종']).join(' · ')}</div>
            <div><span className="faint">부를 명령</span> {hooks.command}</div>
            <div><span className="faint">사본</span> {hooks.backup ?? `${hooks.file}.brain-bak`}</div>
            <div className="su-box-note">다른 설정은 건드리지 않아요.</div>
          </div>
        )}
        {undoHook && <div className="su-undo">훅을 설치했어요 <button className="linkbtn" onClick={() => hookRun('remove')}>되돌리기</button></div>}
        {hookMsg && <div className="su-warn">{hookMsg}</div>}
      </section>

      <section className="su-card">
        <h2 className="su-h2">코덱스 <span className="muted">— 감지만</span></h2>
        <StatusRow tone={ai?.codex?.sessions ? 'done' : 'off'} name="기록" value={!ai ? '확인 중…' : ai.codex?.sessions ? '기록 찾음 — 30초마다 읽어 옵니다' : '코덱스를 쓰지 않는 PC예요. 할 일은 없어요'} />
        {ai?.codex?.cli && <StatusRow tone="done" name="명령줄" value={ai.codex.cli} />}
      </section>

      <section className="su-card">
        <h2 className="su-h2">이 PC의 도구 <span className="muted">— 표시만</span></h2>
        {tools == null ? <div className="su-hint">도구를 찾는 중…</div> : (
          <>
            <Fold label={`도구 ${tools.length}개 가운데 ${found}개 찾음`} open={toolsOpen} onToggle={() => setToolsOpen((v) => !v)} />
            {toolsOpen && tools.map((t) => (
              <StatusRow key={t.key} tone={t.found ? 'done' : 'off'} name={t.label ?? t.key} value={t.found ? t.version ?? '있음' : '없음 — 그 기능만 비어요'} hint={!t.found ? t.note : null} />
            ))}
          </>
        )}
      </section>

      {confirm === 'install' && (
        <Confirm title="내 Claude Code 설정 파일을 고칩니다" ok="설치"
          body={<>
            <p><code className="mono">{hooks?.file}</code>에 SYNAPSE BRAIN 훅 8종을 더합니다.</p>
            <p>다른 설정은 그대로 두고, 고치기 전 사본을 <code className="mono">settings.json.brain-bak</code>에 남깁니다. 언제든 이 화면에서 제거할 수 있어요.</p>
          </>}
          onOk={() => hookRun('install')} onCancel={() => setConfirm(null)} />
      )}
      {confirm === 'remove' && (
        <Confirm title="훅을 제거합니다" ok="제거" danger body={<p>훅만 뺍니다. 다른 설정은 그대로예요.</p>}
          onOk={() => hookRun('remove')} onCancel={() => setConfirm(null)} />
      )}

      <Foot>
        {!w.only && <button className="btn ghost" onClick={w.back}>← 뒤로</button>}
        <span className="grow" />
        {w.only ? <button className="btn primary" onClick={() => w.exit()}>닫기</button> : (<>
          <button className="btn" onClick={() => w.next('ai', { skip: true })}>이 단계 건너뛰기</button>
          <button className="btn primary" onClick={() => w.next('ai', { also: !loggedIn })}>{loggedIn ? '다음: 관제실 →' : '로그인 없이 다음 →'}</button>
        </>)}
      </Foot>
    </div>
  );
}
