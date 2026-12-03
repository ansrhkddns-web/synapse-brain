// 2단계 AI 연결: 기본 엔진 · 엔진 카드(Claude·Codex·Antigravity) · 전역 훅 · 도구 (멀티엔진 설계서 6.1, 처음세팅 설계서 7.4)
//   앱은 비밀번호·토큰을 받지 않는다. 로그인은 서버가 띄운 창에서 사람이 한다
//   옛 서버(engines 없음)면 Claude 카드 하나 + 「코덱스 — 감지만」으로 지금 화면 그대로
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Confirm, Foot, Fold, StatusRow } from './bits.jsx';
import { EngineCard, ModelPicker, engineLabel, normalizeAi, sortEngines } from './EngineCard.jsx';

export { claudeText, engineText } from './EngineCard.jsx';

export function StepAi({ w }) {
  const [ai, setAi] = useState(null);
  const [aiErr, setAiErr] = useState(null);
  const [tools, setTools] = useState(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [login, setLogin] = useState(null);   // null | { id, state: 'wait' | 'stopped' | 오류 글 }
  const [modelMsg, setModelMsg] = useState(null);   // { id, text }
  const [accessMsg, setAccessMsg] = useState(null); // { id, text }
  const [engMsg, setEngMsg] = useState(null);
  const [auto, setAuto] = useState(null);      // /ai/auto가 이번에 골랐으면 { engine }
  const [caps, setCaps] = useState(() => new Set());   // 「되는 것/안 되는 것」을 펼친 엔진
  const [confirm, setConfirm] = useState(null);   // 'install' | 'remove' | { kind: 'full'|'agy'|'switch', id, ... }
  const [hookMsg, setHookMsg] = useState(null);
  const [undoHook, setUndoHook] = useState(false);
  const polls = useRef(0);
  const pollT = useRef(null);
  const undoT = useRef(null);

  const loadAi = async (opts) => {
    try { const a = await api.setupAi(opts); setAi(a); setAiErr(null); return a; } catch (e) { setAiErr(e.message); return null; }
  };
  useEffect(() => {
    loadAi();
    // 세팅 중에만 한 번 자동 선택 (단독 화면 #/setup/ai에서는 부르지 않는다 — 설계서 6.6)
    if (!w.only) api.setupAuto().then((r) => { if (r?.picked && r.engine) { setAuto({ engine: r.engine }); loadAi(); } }).catch(() => { /* 옛 서버 */ });
    api.setupTools().then((t) => setTools(t.tools ?? [])).catch(() => setTools([]));
    return () => { clearTimeout(pollT.current); clearTimeout(undoT.current); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const n = normalizeAi(ai);
  const multi = !!n?.multi;
  const byId = (id) => n?.engines.find((e) => e.id === id);
  const def = n?.defEngine;
  const defOk = !!def?.usable;
  const patchEngine = (id, p) => setAi((a) => {
    if (!a) return a;
    const next = { ...a, engines: Array.isArray(a.engines) ? a.engines.map((e) => (e.id === id ? { ...e, ...p } : e)) : a.engines };
    if (id === 'claude' && 'model' in p) next.defaultModel = p.model;
    return next;
  });

  // 3초마다 상태를 다시 잰다 (100번까지). 그 엔진이 로그인되면 멈춘다
  const poll = (id) => {
    clearTimeout(pollT.current);
    pollT.current = setTimeout(async () => {
      polls.current += 1;
      const e = normalizeAi(await loadAi())?.engines.find((x) => x.id === id);
      if (e?.loggedIn === true) { setLogin(null); return; }
      if (polls.current >= 100) { setLogin({ id, state: 'stopped' }); return; }
      poll(id);
    }, 3000);
  };
  const openLogin = async (id) => {
    try { await api.setupLogin(multi ? id : undefined); } catch (e) { if (e.status !== 409) { setLogin({ id, state: e.message }); return; } }
    polls.current = 0; setLogin({ id, state: 'wait' }); poll(id);
  };
  const recheck = (id) => { polls.current = 0; setLogin({ id, state: 'wait' }); poll(id); };

  const pickModel = async (id, model) => {
    setModelMsg(null);
    try {
      const r = await (multi ? api.setupModel(model, id) : api.setupModel(model));
      patchEngine(id, { model: id === 'claude' ? (r.defaultModel ?? r.model ?? model) : (r.model !== undefined ? r.model : model) });
    } catch (e) { setModelMsg({ id, text: e.message }); }
  };
  const setAccess = async (id, access, ok = false) => {
    setAccessMsg(null);
    if (access === 'full' && !ok) { setConfirm({ kind: 'full', id }); return; }
    try { const r = await api.setupAccess(id, access, ok); patchEngine(id, { access: r.access ?? access }); } catch (e) { setAccessMsg({ id, text: e.message }); }
    setConfirm(null);
  };
  const openCaps = (id) => setCaps((s) => new Set(s).add(id));
  const toggleCaps = (id) => setCaps((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); return x; });

  // 기본 엔진 고르기: agy를 처음이면 약관 확인 → 돌고 있는 작업이 있으면 확인 → 저장 (설계서 6.2)
  const running = async () => { try { const s = await api.state(); return (s.tasks ?? []).filter((t) => t.runtime?.phase).length; } catch { return 0; } };
  const makeDefault = async (id, { noticed = false, checked = false, after = null } = {}) => {
    setEngMsg(null);
    if (id !== 'claude') openCaps(id);
    if (id === 'agy' && !noticed && !byId('agy')?.noticed) { setConfirm({ kind: 'agy', id, after }); return; }
    if (!checked && id !== n?.def) {
      const cnt = await running();
      if (cnt > 0) { setConfirm({ kind: 'switch', id, n: cnt, noticed, after }); return; }
    }
    try {
      const r = await api.setupEngine(id, noticed);
      setAi((a) => ({ ...a, engine: r.engine ?? id, effective: r.effective ?? id }));
      setAuto(null); setConfirm(null);
      loadAi();
      after?.();
    } catch (e) {
      if (e.status === 428) { setConfirm({ kind: 'agy', id, after }); return; }
      setConfirm(null); setEngMsg(e.message);
    }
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
  // 여럿이 로그인돼 있는데 아직 안 골랐으면 다음 버튼이 추천을 저장하고 넘어간다
  const needPick = multi && !w.only && n.picked == null && n.usable.length > 1 && !!n.suggested;
  const goNext = () => w.next('ai', { also: !defOk });
  const next = () => (needPick ? makeDefault(n.suggested, { after: goNext }) : goNext());
  const cards = n ? sortEngines(n.engines) : [];

  return (
    <div>
      <h1 className="su-h1">AI 연결</h1>
      <p className="su-sub">부서 세션을 돌릴 AI를 고릅니다. 쓰는 것 하나만 로그인하면 돼요.</p>
      {aiErr && <div className="su-warn err">{aiErr}</div>}
      {multi && n.usable.length === 0 && <div className="su-warn">아직 로그인된 AI가 없어요. 쓰는 것 하나에 로그인하세요.</div>}

      {multi && (
        <section className="su-card">
          <h2 className="su-h2">기본 엔진</h2>
          <StatusRow tone={defOk ? 'done' : 'wait'} name="기본 엔진" value={null}>
            <div className="seg sm" role="radiogroup" aria-label="기본 엔진">
              {n.engines.map((e) => (
                <button key={e.id} className={e.isDefault ? 'on' : ''} disabled={!e.usable}
                  title={!e.installed ? '설치 안 됨' : !e.usable ? '로그인 안 됨' : n.suggested === e.id && n.picked == null ? '추천' : e.label}
                  onClick={() => !e.isDefault && makeDefault(e.id)}>{e.label}</button>
              ))}
            </div>
          </StatusRow>
          {auto?.engine && byId(auto.engine)?.isDefault
            ? <div className="su-hint">{engineLabel(auto.engine)} 하나만 로그인되어 있어 기본으로 골랐어요 · 바꾸려면 위에서 고르세요</div>
            : needPick && <div className="su-hint">{engineLabel(n.suggested)}를 추천해요 — 로그인된 것 가운데 골라 주세요</div>}
          {engMsg && <div className="su-warn">{engMsg}</div>}
          {def?.installed && <ModelPicker key={def.id} e={def} onPick={(m) => pickModel(def.id, m)} />}
          <div className="su-hint">부서마다 엔진과 모델을 따로 바꿀 수 있어요</div>
        </section>
      )}

      {cards.map((e) => (
        <EngineCard key={e.id} e={e} multi={multi} appDir={appDir} login={login} onLogin={openLogin} onRecheck={recheck}
          onPick={pickModel} modelMsg={modelMsg?.id === e.id ? modelMsg.text : null}
          onMakeDefault={(id) => makeDefault(id)} capsOpen={caps.has(e.id)} onCaps={toggleCaps}
          onAccess={setAccess} accessMsg={accessMsg?.id === e.id ? accessMsg.text : null}
          onRefind={() => loadAi({ fresh: true })} onTested={(id) => id === 'agy' && loadAi({ fresh: true })} />
      ))}
      {!n && !aiErr && <section className="su-card"><div className="su-hint">AI를 찾는 중…</div></section>}

      <section className="su-card">
        <h2 className="su-h2">Claude Code 세션 기록 <span className="muted">— 전역 훅 (선택)</span></h2>
        <p className="su-p">데스크톱 앱·터미널에서 직접 연 Claude Code 세션도 작업으로 기록하고, 여기서 멈추거나 지시를 이을 수 있게 합니다.{multi && ' Claude Code 세션에만 해당해요.'}</p>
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

      {!multi && (
        <section className="su-card">
          <h2 className="su-h2">코덱스 <span className="muted">— 감지만</span></h2>
          <StatusRow tone={ai?.codex?.sessions ? 'done' : 'off'} name="기록" value={!ai ? '확인 중…' : ai.codex?.sessions ? '기록 찾음 — 30초마다 읽어 옵니다' : '코덱스를 쓰지 않는 PC예요. 할 일은 없어요'} />
          {ai?.codex?.cli && <StatusRow tone="done" name="명령줄" value={ai.codex.cli} />}
        </section>
      )}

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
      {confirm?.kind === 'full' && (
        <Confirm title={`${engineLabel(confirm.id)}가 PC 어디든 고칠 수 있게 합니다`} ok="전부로" danger
          body={<p>작업 폴더 밖의 파일도 묻지 않고 고치고 명령을 실행합니다. 보관함 보호는 실행 뒤 검사로만 합니다.</p>}
          onOk={() => setAccess(confirm.id, 'full', true)} onCancel={() => setConfirm(null)} />
      )}
      {confirm?.kind === 'agy' && (
        <Confirm title="Antigravity를 다른 프로그램이 대신 실행합니다" ok="기본으로 쓰기"
          body={<p>SYNAPSE BRAIN이 이 PC의 agy를 백그라운드로 실행합니다. 쓰는 요금제에서 이렇게 써도 되는지는 Google 안내를 직접 확인해 주세요.</p>}
          onOk={() => makeDefault(confirm.id, { noticed: true, after: confirm.after })} onCancel={() => setConfirm(null)} />
      )}
      {confirm?.kind === 'switch' && (
        <Confirm title="기본 엔진을 바꿉니다" ok="바꾸기"
          body={<p>지금 진행 중인 작업 {confirm.n}개는 시작한 엔진으로 끝까지 갑니다. 새 작업부터 {engineLabel(confirm.id)}로 돌아요.</p>}
          onOk={() => makeDefault(confirm.id, { noticed: confirm.noticed, checked: true, after: confirm.after })} onCancel={() => setConfirm(null)} />
      )}

      <Foot>
        {!w.only && <button className="btn ghost" onClick={w.back}>← 뒤로</button>}
        <span className="grow" />
        {w.only ? <button className="btn primary" onClick={() => w.exit()}>닫기</button> : (<>
          {needPick && <span className="su-hint">고르지 않으면 {engineLabel(n.suggested)}로 시작해요</span>}
          <button className="btn" onClick={() => w.next('ai', { skip: true })}>이 단계 건너뛰기</button>
          <button className="btn primary" onClick={next}>{defOk ? '다음: 관제실 →' : '로그인 없이 다음 →'}</button>
        </>)}
      </Foot>
    </div>
  );
}
