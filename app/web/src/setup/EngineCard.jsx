// AI 연결 단계의 엔진 카드 한 장 + 엔진 목록을 다루는 작은 도우미 (멀티엔진 설계서 6.1·6.5·9.4)
//   서버 /api/setup/ai 의 engines[]를 그대로 그린다. 옛 서버(engines 없음)면 claude 칸으로 엔진 하나짜리 목록을 만들어
//   지금 화면과 같은 Claude 카드 하나로 보인다 (9.5)
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { CopyLine, ENGINE_IDS, ENGINE_LABEL, Fold, MODEL_RULES, StatusRow, modelHint, modelOk } from './bits.jsx';

export const FALLBACK_MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus — 깊게 생각하는 일', recommended: true },
  { id: 'claude-sonnet-5-5', label: 'Sonnet — 빠른 일' },
];
const CLI_DEFAULT = { id: null, label: 'CLI 기본값 따름', recommended: true };
const MAKER = { claude: 'Anthropic', codex: 'OpenAI', agy: 'Google' };
const SOURCE = { bundled: '패키지 내장', env: '환경변수로 지정', path: 'PATH에서 찾음', app: '앱 내장' };
const INSTALL_TEXT = {
  codex: 'Codex 앱이나 CLI를 설치하면 여기서 찾아요',
  agy: 'Antigravity와 agy CLI를 설치하면 여기서 찾아요',
};
const CLAUDE_CAPS = { permissionCard: true, vaultGuard: 'hook', outsideHooks: true, cost: true, tokens: true, resume: true, effort: true };
export const ACCESS = [
  ['read', '읽기만', '읽기만: 아무 파일도 고치지 않아요'],
  ['workspace', '작업 폴더만', '작업 폴더만: 부서 작업 폴더 안에서만 파일을 고쳐요'],
  ['full', '전부', '전부: 막지 않아요 — 작업 폴더 밖의 파일도 묻지 않고 고치고 명령을 실행해요'],
];

export const engineLabel = (id) => ENGINE_LABEL[id] ?? id ?? '';

export function claudeText(c) {
  if (!c) return '확인 중…';
  if (!c.found) return '실행 파일을 못 찾았어요 — 패키지 설치를 다시 해 주세요';
  if (c.loggedIn) return `로그인됨 · ${c.authMethod ?? '계정'}`;
  return '로그인 안 됨';
}

// 엔진 하나의 로그인 상태 글 (StepFinish 요약도 쓴다)
export function engineText(e) {
  if (!e) return '확인 중…';
  if (e.id === 'claude' && e.raw) return claudeText(e.raw);
  if (!e.installed) return e.id === 'claude' ? '실행 파일을 못 찾았어요 — 패키지 설치를 다시 해 주세요' : '없음';
  if (e.loggedIn === true) return `로그인됨 · ${e.method ?? '계정'}`;
  if (e.loggedIn === false) return '로그인 안 됨';
  return e.verifiedAt ? `확인됨 · ${e.verifiedAt} 시험 호출` : '확인 안 됨';
}

// 서버가 notes를 안 줄 때만 쓰는 같은 표 (설계서 6.5 — 원본은 서버 capNotes)
function capNotes(id, caps) {
  if (!caps) return [];
  const out = [];
  if (caps.permissionCard === false) out.push('권한 결정 카드 없음 — 「쓰기 범위」로 대신해요');
  if (caps.vaultGuard === 'after') out.push('보관함 보호는 실행 뒤 검사로 해요 (직접 고친 파일은 되돌림)');
  if (caps.cost === false) out.push('비용 추정 없음 — 토큰만 보여요');
  if (caps.outsideHooks === false) out.push(id === 'codex' ? '바깥 세션 멈추기·지시 잇기 없음 (기록 읽기만)' : '바깥 세션 멈추기·지시 잇기 없음');
  if (caps.tokens === false) out.push('토큰 집계 없음');
  if (id === 'agy') out.push('대화 보기는 두뇌가 띄운 세션만 · 바깥 Antigravity 세션은 기록하지 않아요');
  return out;
}

// engines[] 한 칸을 빈 칸 없이 채운다
function fillEngine(e, ai) {
  const id = e.id;
  const raw = id === 'claude' ? (ai.claude ?? null) : null;
  const installed = e.installed ?? (id === 'claude' ? !!raw?.found : false);
  const loggedIn = e.loggedIn !== undefined ? e.loggedIn : raw ? !!raw.loggedIn : null;
  const models = Array.isArray(e.models) && e.models.length ? e.models
    : id === 'claude' ? (ai.models?.length ? ai.models : FALLBACK_MODELS) : [CLI_DEFAULT];
  const caps = e.caps ?? (id === 'claude' ? CLAUDE_CAPS : null);
  return {
    ...e,
    id, raw, installed, loggedIn, models, caps,
    label: e.label ?? engineLabel(id),
    maker: e.maker ?? MAKER[id] ?? '',
    method: e.method ?? raw?.authMethod ?? null,
    usable: e.usable ?? (installed && loggedIn === true),
    model: id === 'claude' ? (ai.defaultModel ?? e.model ?? null) : (e.model ?? null),
    access: e.access ?? (id === 'claude' ? null : 'workspace'),
    notes: Array.isArray(e.notes) ? e.notes : capNotes(id, caps),
    manual: e.manual ?? {},
    log: e.log ?? (id === 'codex' && ai.codex ? { sessions: !!ai.codex.sessions } : null),
    verifiedAt: e.verifiedAt ?? null,
    noticed: !!e.noticed,
  };
}

// /api/setup/ai 답 → { multi, engines, def(기본 엔진 id), picked(setup.json engine), suggested, usable[] }
export function normalizeAi(ai) {
  if (!ai) return null;
  const multi = Array.isArray(ai.engines) && ai.engines.length > 0;
  const engines = (multi ? ai.engines : [{ id: 'claude' }]).filter((e) => e?.id).map((e) => fillEngine(e, ai));
  const eff = ai.effective;
  let def = (typeof eff === 'string' ? eff : eff?.engine ?? eff?.id) ?? ai.engine ?? engines.find((e) => e.isDefault)?.id ?? 'claude';
  if (!engines.some((e) => e.id === def)) def = engines[0]?.id ?? 'claude';
  for (const e of engines) e.isDefault = e.id === def;
  return { multi, engines, def, defEngine: engines.find((e) => e.id === def), picked: ai.engine ?? null, suggested: ai.suggested ?? null, usable: engines.filter((e) => e.usable) };
}

// 카드 순서: 기본 엔진 → 쓸 수 있는 것 → 설치만 된 것 → 없는 것. 같은 묶음 안은 Claude·Codex·Antigravity
export function sortEngines(list) {
  const rank = (e) => (e.isDefault ? 0 : e.usable ? 1 : e.installed ? 2 : 3);
  const at = (e) => { const i = ENGINE_IDS.indexOf(e.id); return i < 0 ? 99 : i; };
  return [...list].sort((a, b) => rank(a) - rank(b) || at(a) - at(b));
}

// 엔진 하나의 기본 모델 고르기 (맨 위 「기본 엔진」 카드와 그 엔진 카드가 같은 값을 본다)
export function ModelPicker({ e, onPick }) {
  const models = e.models;
  const isClaude = e.id === 'claude';
  const value = isClaude ? (e.model ?? models.find((m) => m.recommended)?.id ?? models[0]?.id) : (e.model ?? null);
  const known = models.some((m) => (m.id ?? null) === value);
  const [customOn, setCustomOn] = useState(!known);
  const [custom, setCustom] = useState(known ? '' : value ?? '');
  useEffect(() => { if (!known) { setCustomOn(true); setCustom(value ?? ''); } }, [value, known]);
  const ok = (id) => (MODEL_RULES[e.id] ? modelOk(e.id, id) : !!id);
  const shown = models.find((m) => (m.id ?? null) === value)?.label ?? value;
  return (
    <>
      <StatusRow tone="done" name="기본 모델" value={null}>
        {models.length > 4 ? (
          // 모델이 많으면(agy models 20여 개) 버튼 줄 대신 고르기 목록 — 버튼이면 카드가 가로로 넘친다
          <select className="su-model-sel" aria-label={`${e.label} 기본 모델`}
            value={customOn ? '\u0000custom' : (value ?? '\u0000cli')}
            onChange={(ev) => {
              const v = ev.target.value;
              if (v === '\u0000custom') { setCustomOn(true); return; }
              setCustomOn(false); onPick(v === '\u0000cli' ? null : v);
            }}>
            {models.map((m) => <option key={m.id ?? 'cli'} value={m.id ?? '\u0000cli'}>{m.label ?? m.id}</option>)}
            <option value={'\u0000custom'}>직접 입력…</option>
          </select>
        ) : (
        <div className="seg sm" role="radiogroup" aria-label={`${e.label} 기본 모델`}>
          {models.map((m) => (
            <button key={m.id ?? 'cli'} className={!customOn && value === (m.id ?? null) ? 'on' : ''} onClick={() => { setCustomOn(false); onPick(m.id ?? null); }}
              title={m.id ?? `${e.label} 설정의 기본 모델을 씁니다`}>{m.label?.split(' — ')[0] ?? m.id}</button>
          ))}
          <button className={customOn ? 'on' : ''} onClick={() => setCustomOn(true)}>직접 입력</button>
        </div>
        )}
      </StatusRow>
      {customOn && (
        <div className="su-inline">
          <input className="su-input mono" value={custom} placeholder={MODEL_RULES[e.id]?.placeholder ?? '모델 이름'} onChange={(ev) => setCustom(ev.target.value.trim())}
            onKeyDown={(ev) => { if (ev.key === 'Enter' && ok(custom)) onPick(custom); }} />
          <button className="btn sm" disabled={!ok(custom) || custom === value} onClick={() => onPick(custom)}>이 모델로</button>
          <span className="su-hint">{custom && !ok(custom) ? (isClaude ? 'claude-로 시작하는 모델 이름이어야 해요' : `모델 이름은 ${modelHint(e.id)}`) : '직접 넣은 이름은 시험 호출로 확인해 보세요'}</span>
        </div>
      )}
      <div className="su-hint">{shown ?? 'CLI 기본값 따름'} · 부서마다 따로 바꿀 수 있어요</div>
    </>
  );
}

// 엔진 카드 한 장
//   login: { id, state: 'wait'|'stopped'|오류 글 } | null — 한 번에 한 엔진만 로그인 창을 연다
export function EngineCard({ e, multi, appDir, login, onLogin, onRecheck, onPick, modelMsg, onMakeDefault, capsOpen, onCaps, onAccess, accessMsg, onRefind, onTested }) {
  const [manual, setManual] = useState(false);
  const [test, setTest] = useState(null);     // null | 'busy' | 결과
  const isClaude = e.id === 'claude';
  const mine = login?.id === e.id ? login.state : null;
  const waiting = login?.state === 'wait';
  const loginLine = e.manual?.login ?? (isClaude ? `& "${appDir}\\node_modules\\@anthropic-ai\\claude-agent-sdk-win32-x64\\claude.exe" auth login` : null);
  const verified = e.loggedIn == null && !!e.verifiedAt;
  const loggedIn = e.loggedIn === true || verified;
  const canTest = e.installed && (e.id === 'agy' ? e.loggedIn !== false : e.loggedIn === true);
  const model = isClaude ? (e.model ?? e.models.find((m) => m.recommended)?.id ?? e.models[0]?.id) : e.model;
  const access = ACCESS.find((a) => a[0] === e.access) ?? ACCESS[1];

  const runTest = async () => {
    setTest('busy');
    try {
      const r = await (multi ? api.setupTest(e.id, model ?? null) : api.setupTest(model));
      setTest(r);
      if (r?.ok) onTested?.(e.id);
    } catch (err) { setTest({ ok: false, error: err.message }); }
  };

  const head = !multi
    ? <h2 className="su-h2">Claude <span className="muted">— 부서 세션을 돌리는 본체 (필수)</span></h2>
    : (
      <div className="su-eng">
        <h2 className="su-h2">{e.label} {e.maker && <span className="muted">— {e.maker}</span>}</h2>
        {e.isDefault ? <span className="su-chip">기본 엔진</span>
          : e.usable ? <button className="btn sm" onClick={() => onMakeDefault(e.id)}>기본으로 쓰기</button> : null}
      </div>
    );

  return (
    <section className="su-card">
      {head}
      {!isClaude && (
        <StatusRow tone={e.installed ? 'done' : 'off'} name="설치" value={e.installed ? [e.version, SOURCE[e.source] === '앱 내장' ? `${e.label} 앱 내장` : SOURCE[e.source]].filter(Boolean).join(' · ') || '있음' : '없음'}>
          {!e.installed && <button className="btn sm" onClick={onRefind}>다시 찾기</button>}
        </StatusRow>
      )}
      {!isClaude && !e.installed && (
        <div className="su-sub-line">
          <div className="su-hint">{e.installHint?.text ?? INSTALL_TEXT[e.id] ?? '설치하면 여기서 찾아요'}</div>
          {(e.manual?.install ?? e.installHint?.url) && <CopyLine text={e.manual?.install ?? e.installHint.url} />}
        </div>
      )}
      {e.installed && e.error && <div className="su-warn">{e.error}</div>}

      {(isClaude || e.installed) && (<>
        <StatusRow tone={!e.raw && isClaude ? 'off' : loggedIn ? 'done' : e.installed ? 'wait' : 'err'} name="로그인" value={engineText(e)}>
          {e.installed && !loggedIn && <button className="btn sm" onClick={() => onLogin(e.id)} disabled={waiting}>로그인 창 열기</button>}
          {mine === 'stopped' && <button className="btn sm" onClick={() => onRecheck(e.id)}>다시 확인</button>}
        </StatusRow>
        {mine === 'wait' && <div className="su-note">{e.id === 'agy' ? '새 창에서 agy가 열리면 직접 로그인하고 그 창을 닫으세요. 앱은 비밀번호나 토큰을 받지 않아요. 로그인하면 여기가 저절로 바뀝니다.' : '브라우저가 열리면 직접 로그인하세요. 앱은 비밀번호나 토큰을 받지 않아요. 로그인하면 여기가 저절로 바뀝니다.'}</div>}
        {mine && !['wait', 'stopped'].includes(mine) && <div className="su-warn">{mine}</div>}
        {e.installed && !loggedIn && (
          <div className="su-sub-line">
            {isClaude && <div className="su-hint">두뇌가 부서 세션을 띄울 때 쓰는 로그인이에요. 데스크톱 앱·터미널의 Claude 로그인과는 따로라, 그쪽이 되어 있어도 여기는 안 될 수 있어요. 로그인 기간이 끝났을 때도 이렇게 떠요.</div>}
            {e.id === 'agy' && <div className="su-hint">로그인 상태를 묻는 명령이 없어, 시험 호출이 되면 확인됨으로 바뀌어요.</div>}
            {loginLine && <Fold label="직접 하기" open={manual} onToggle={() => setManual((v) => !v)} />}
            {manual && loginLine && <CopyLine text={loginLine} />}
          </div>
        )}
        <ModelPicker e={e} onPick={(m) => onPick(e.id, m)} />
        {modelMsg && <div className="su-warn">{modelMsg}</div>}
      </>)}

      {!isClaude && e.installed && (<>
        <StatusRow tone="done" name="쓰기 범위" value={null}>
          <div className="seg sm" role="radiogroup" aria-label={`${e.label} 쓰기 범위`}>
            {ACCESS.map(([k, l]) => <button key={k} className={e.access === k ? 'on' : ''} onClick={() => e.access !== k && onAccess(e.id, k)}>{l}</button>)}
          </div>
        </StatusRow>
        <div className="su-hint">{access[2]}</div>
        {e.id === 'agy' && e.access === 'workspace' && <div className="su-hint">명령 실행(빌드·렌더)은 거절돼요. 필요하면 「전부」로</div>}
        {e.id === 'codex' && <div className="su-hint">Codex CLI의 비대화형 실행(codex exec)을 씁니다.</div>}
        {accessMsg && <div className="su-warn">{accessMsg}</div>}
        {e.unguarded?.length > 0 && <div className="su-warn">작업 폴더가 보관함을 포함해 미리 막지 못하는 부서: {e.unguarded.join(' · ')} — 실행 뒤 검사로만 지켜요</div>}
      </>)}

      {e.id === 'codex' && e.log && (
        <StatusRow tone={e.log.sessions ? 'done' : 'off'} name="기록" value={e.log.sessions ? '바깥 Codex 세션 기록 찾음 — 30초마다 읽어 옵니다' : '바깥 Codex 세션 기록 없음'} />
      )}

      {(isClaude || e.installed) && (<>
        <div className="su-test">
          <button className="btn sm" onClick={runTest} disabled={!canTest || test === 'busy'}>시험 호출 한 번</button>
          <span className="su-hint">{test === 'busy' ? '응답 기다리는 중…'
            : test?.ok ? `응답 받음 · ${((test.ms ?? 0) / 1000).toFixed(1)}초 · ${test.model ?? model ?? 'CLI 기본값'}`
              : test ? test.error ?? '실패' : canTest ? '실제 호출이라 사용량이 조금 들어요' : '로그인하면 쓸 수 있어요'}</span>
        </div>
        {test?.ok && test.text && <div className="su-quote">{test.text}</div>}
      </>)}

      {multi && (isClaude || e.notes.length > 0) && (<>
        <Fold label={isClaude ? '이 엔진에서 되는 것' : '이 엔진에서 안 되는 것'} open={capsOpen} onToggle={() => onCaps(e.id)} />
        {capsOpen && (isClaude
          ? <ul className="su-caps"><li>권한 결정 카드 · 보관함 쓰기 막기 · 바깥 세션 기록(훅) · 비용 추정</li></ul>
          : <ul className="su-caps">{e.notes.map((t) => <li key={t}>{t}</li>)}</ul>)}
      </>)}
    </section>
  );
}
