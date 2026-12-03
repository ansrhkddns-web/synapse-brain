// 부서 편집 칸: 기본 · 역할 · 더 보기 (설계서 7.5 ② 다듬기)
import { useState } from 'react';
import { Icon } from '../icons.jsx';
import { COLORS, ENGINE_IDS, ENGINE_LABEL, Fold, Lines, MODEL_RULES, NAME_BAD, blockedDir, composeRole, emptyRole, modelOk, parseRole } from './bits.jsx';
import { FolderPicker } from './FolderPicker.jsx';

// 서버가 옛 판이라 엔진별 모델 목록을 안 줄 때만 쓰는 Claude 후보 (원본은 /api/setup/ai 의 engines[].models)
const FALLBACK_MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet' },
];
const engName = (id, engines) => engines?.find((e) => e.id === id)?.label ?? ENGINE_LABEL[id] ?? id;
const okModel = (engine, id) => (MODEL_RULES[engine] ? modelOk(engine, id) : !!String(id ?? '').trim());
export const TAG = { new: '새로', edit: '고침', keep: '그대로', off: '쓰지 않음' };

// 화면에서 보는 검사: 이름·색·모델·경로 모양 (나머지는 계획에서 서버가 본다)
export function deptProblems(d, all, defaultEngine = 'claude', engines = null) {
  const out = [];
  const name = String(d.name ?? '');
  if (!name.trim()) out.push('이름이 비었어요');
  else {
    if (NAME_BAD.test(name)) out.push('이름에 쓸 수 없는 글자가 있어요 (\\ / : * ? " < > | # [ ])');
    if (name.length > 40) out.push('이름은 40자까지예요');
    if (/[.\s]$/.test(name)) out.push('이름 끝에 점이나 빈칸을 둘 수 없어요');
    if (all.filter((x) => x.name === name).length > 1) out.push('같은 이름의 부서가 있어요');
  }
  if (!/^#[0-9a-fA-F]{6}$/.test(d.color ?? '')) out.push('색을 골라 주세요');
  const eng = d.engine ?? defaultEngine ?? 'claude';
  if (d.engine != null && !ENGINE_IDS.includes(d.engine) && !engines?.some((e) => e.id === d.engine)) out.push('엔진 이름이 이상해요');
  else if (d.model != null && !okModel(eng, d.model)) out.push(`모델 이름이 ${engName(eng, engines)}에 맞지 않아요`);
  const wd = blockedDir(d.workdir);
  if (!String(d.workdir ?? '').trim()) out.push('작업 폴더가 비었어요');
  else if (wd) out.push(`작업 폴더: ${wd}`);
  return out;
}

//   engines: /api/setup/ai 의 engines (없으면 Claude만) · defaultEngine: 기본 엔진 id · defaultModel: { 엔진 id: 기본 모델 } (옛 호출의 문자열은 { claude: 문자열 })
export function DeptEditor({ dept: d, all, protect, colors = COLORS, brain, workRoot, engines = null, defaultEngine = 'claude', defaultModel, existingUnits = [], onChange, notice = null, head = null }) {
  const [tab, setTab] = useState('base');
  const [picker, setPicker] = useState(null);     // 'workdir' | 'match'
  const [textErr, setTextErr] = useState(null);
  const [showDoc, setShowDoc] = useState(false);
  const exists = !!d.from;
  const nameLocked = exists || !!protect;
  const role = d.role ?? emptyRole();
  const textMode = d._mode === 'text';
  const setRole = (k, v) => onChange({ role: { ...role, [k]: v } });
  const used = new Set(all.filter((x) => x !== d).map((x) => (x.color ?? '').toLowerCase()));
  const defModels = typeof defaultModel === 'string' ? { claude: defaultModel } : (defaultModel ?? {});
  const engList = engines?.length ? engines : [{ id: 'claude', label: 'Claude' }];
  const eng = d.engine ?? defaultEngine ?? 'claude';
  const engInfo = engList.find((e) => e.id === eng) ?? null;
  const MODELS = (() => {
    const xs = (engInfo?.models ?? []).filter((m) => m.id != null).map((m) => ({ id: m.id, label: m.label?.split(' — ')[0] ?? m.id }));
    return xs.length ? xs : eng === 'claude' ? FALLBACK_MODELS : [];
  })();
  const modelKey = d.model == null ? 'default' : MODELS.some((m) => m.id === d.model) ? d.model : 'custom';
  const [customModel, setCustomModel] = useState(modelKey === 'custom' ? d.model : '');
  const problems = deptProblems(d, all, defaultEngine, engines);
  const defModelText = defModels[eng] ?? (eng === 'claude' ? null : `(${engName(eng, engList)} 설정의 기본 모델)`);
  // 엔진을 바꾸면 지금 모델이 새 엔진 규칙에 안 맞을 때 「기본 모델 따름」으로 되돌린다 (설계서 6.3)
  const pickEngine = (id) => {
    const next = id ?? defaultEngine ?? 'claude';
    const drop = d.model != null && !okModel(next, d.model);
    if (drop) setCustomModel('');
    onChange({ engine: id, ...(drop ? { model: null } : {}) });
  };
  const badEngine = d.engine != null && !!engines?.length && engInfo?.usable === false;
  const deptWork = `${brain ?? ''}\\부서작업\\${d.name || '<이름>'}`;
  const toText = () => { onChange({ _mode: 'text', body: composeRole(d.name, role) }); setTextErr(null); };
  const toFields = () => {
    const { role: r, structured } = parseRole(d.body ?? '');
    if (!structured) { setTextErr('이 글은 칸으로 나눌 수 없어요 — 글로 고치세요'); return; }
    onChange({ _mode: 'fields', role: r, body: undefined });
    setTextErr(null);
  };

  return (
    <div className="su-ed">
      {head}
      {notice}
      <div className="seg su-tabs" role="tablist">
        {[['base', '기본'], ['role', '역할'], ['more', '더 보기']].map(([k, l]) => (
          <button key={k} role="tab" className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {tab === 'base' && (
        <div className="su-ed-body">
          <label className="su-field"><span>이름</span>
            <input className="su-input" value={d.name} maxLength={40} readOnly={nameLocked}
              onChange={(e) => onChange({ name: e.target.value, ...(d._autoDir ? { workdir: `${brain}\\부서작업\\${e.target.value}` } : {}) })} />
            {nameLocked && <span className="su-hint">이름 바꾸기는 다음 판에서</span>}
          </label>
          <label className="su-field"><span>한 줄 설명</span>
            <input className="su-input" value={d.summary ?? ''} maxLength={80} onChange={(e) => onChange({ summary: e.target.value })} />
          </label>
          <label className="su-field"><span>비서실이 이 부서로 보내는 일</span>
            <input className="su-input" value={d.route ?? ''} maxLength={80} placeholder="예: 영상 편집·자막·썸네일" onChange={(e) => onChange({ route: e.target.value })} />
          </label>
          <div className="su-field"><span>작업 폴더</span>
            <div className="su-inline">
              <input className="su-input mono grow" value={d.workdir ?? ''} spellCheck={false} onChange={(e) => onChange({ workdir: e.target.value, _autoDir: false })} />
              <button className="btn sm" onClick={() => setPicker('workdir')}>폴더 고르기</button>
              <button className="btn sm" onClick={() => onChange({ workdir: deptWork, _autoDir: true })} disabled={!d.name}>부서작업 아래에 새로</button>
            </div>
            {d._pick && <span className="su-hint">내 프로젝트 폴더가 있으면 골라 주세요</span>}
          </div>
          <div className="su-field"><span>색</span>
            <div className="su-colors" role="radiogroup" aria-label="색">
              {colors.map((c) => (
                <button key={c} role="radio" aria-checked={(d.color ?? '').toLowerCase() === c.toLowerCase()} title={used.has(c.toLowerCase()) ? `${c} · 다른 부서도 씀` : c}
                  className={`su-color ${(d.color ?? '').toLowerCase() === c.toLowerCase() ? 'on' : ''} ${used.has(c.toLowerCase()) ? 'used' : ''}`}
                  style={{ '--c': c }} onClick={() => onChange({ color: c })} />
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'role' && (
        <div className="su-ed-body">
          <div className="su-ed-bar">
            <Fold label="문서로 보기" open={showDoc} onToggle={() => setShowDoc((v) => !v)} />
            <span className="grow" />
            <div className="seg sm" role="radiogroup" aria-label="고치는 방식">
              <button className={!textMode ? 'on' : ''} onClick={() => textMode && toFields()}>칸으로</button>
              <button className={textMode ? 'on' : ''} onClick={() => !textMode && toText()}>글로</button>
            </div>
          </div>
          {textErr && <div className="su-warn">{textErr}</div>}
          {showDoc && <pre className="su-pre mono">{textMode ? d.body : composeRole(d.name, role)}</pre>}
          {textMode ? (
            <textarea className="su-input su-area su-area-doc mono" value={d.body ?? ''} spellCheck={false} maxLength={20000} onChange={(e) => { onChange({ body: e.target.value }); setTextErr(null); }} />
          ) : (<>
            <label className="su-field"><span>소개</span>
              <textarea className="su-input su-area" value={role.intro ?? ''} onChange={(e) => setRole('intro', e.target.value)} />
            </label>
            <div className="su-field"><span>맡는 일</span><Lines value={role.duties ?? []} onChange={(x) => setRole('duties', x)} /></div>
            <div className="su-field"><span>일하는 순서</span><Lines numbered value={role.steps ?? []} onChange={(x) => setRole('steps', x)} /></div>
            <div className="su-field"><span>지킬 것</span><Lines value={role.rules ?? []} onChange={(x) => setRole('rules', x)} /></div>
            <label className="su-field"><span>결과 보고</span>
              <textarea className="su-input su-area" value={role.report ?? ''} onChange={(e) => setRole('report', e.target.value)} />
            </label>
            {role.extra && <div className="su-hint">그 밖의 본문 {role.extra.split('\n').length}줄은 문서 끝에 그대로 붙어요.</div>}
          </>)}
        </div>
      )}

      {tab === 'more' && (
        <div className="su-ed-body">
          <div className="su-field"><span>하위 항목</span>
            <div className="su-lines">
              {(d.units ?? []).map((u, i) => {
                const old = existingUnits.includes(u.name) && exists;
                const set = (p) => onChange({ units: d.units.map((x, j) => (j === i ? { ...x, ...p } : x)) });
                return (
                  <div className="su-line" key={i}>
                    <input className="su-input su-unit-name" value={u.name} placeholder="이름" readOnly={old} maxLength={40} onChange={(e) => set({ name: e.target.value })} />
                    <input className="su-input grow" value={u.summary ?? ''} placeholder="한 줄 설명" readOnly={old} maxLength={160} onChange={(e) => set({ summary: e.target.value })} />
                    {old ? <span className="su-hint">이미 있음</span>
                      : <button className="iconbtn sm" aria-label="이 하위 항목 빼기" onClick={() => onChange({ units: d.units.filter((_, j) => j !== i) })}><Icon name="x" size={12} /></button>}
                  </div>
                );
              })}
              <div className="su-line-add"><button className="linkbtn" onClick={() => onChange({ units: [...(d.units ?? []), { name: '', summary: '' }] })}>+ 하위 항목 더하기</button></div>
            </div>
          </div>
          {engList.length > 1 && (
            <div className="su-field"><span>엔진</span>
              <div className="su-choice">
                <div className="seg sm" role="radiogroup" aria-label="엔진">
                  <button className={d.engine == null ? 'on' : ''} onClick={() => pickEngine(null)}>기본 엔진 따름</button>
                  {engList.map((e) => <button key={e.id} className={d.engine === e.id ? 'on' : ''} onClick={() => pickEngine(e.id)}
                    title={e.usable === false ? (e.installed === false ? '이 PC에 설치 안 됨' : '이 PC에서 로그인 안 됨') : e.label}>{e.label ?? engName(e.id)}</button>)}
                </div>
              </div>
              {d.engine == null && <span className="su-hint">지금 기본 엔진: {engName(defaultEngine ?? 'claude', engList)}</span>}
              {badEngine && <div className="su-warn">이 PC에는 {engName(d.engine, engList)}가 로그인되어 있지 않아요 — 이 부서 작업은 오류로 멈춰요</div>}
            </div>
          )}
          <div className="su-field"><span>모델</span>
            <div className="su-choice">
              {MODELS.length > 3 ? (
                // 모델이 많으면(agy) 고르기 목록 — 버튼 줄이면 편집기가 가로로 넘친다
                <select className="su-model-sel" aria-label="모델" value={modelKey === 'default' ? '\u0000default' : modelKey === 'custom' ? '\u0000custom' : modelKey}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === '\u0000default') onChange({ model: null });
                    else if (v === '\u0000custom') onChange({ model: customModel || '' });
                    else onChange({ model: v });
                  }}>
                  <option value={'\u0000default'}>기본 모델 따름</option>
                  {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  <option value={'\u0000custom'}>직접 입력…</option>
                </select>
              ) : (
              <div className="seg sm" role="radiogroup" aria-label="모델">
                <button className={modelKey === 'default' ? 'on' : ''} onClick={() => onChange({ model: null })} title={defModelText ?? ''}>기본 모델 따름</button>
                {MODELS.map((m) => <button key={m.id} className={modelKey === m.id ? 'on' : ''} onClick={() => onChange({ model: m.id })}>{m.label}</button>)}
                <button className={modelKey === 'custom' ? 'on' : ''} onClick={() => onChange({ model: customModel || (eng === 'claude' ? 'claude-' : '') })}>직접</button>
              </div>
              )}
              {modelKey === 'custom' && <input className="su-input mono" value={d.model ?? ''} placeholder={MODEL_RULES[eng]?.placeholder ?? '모델 이름'} onChange={(e) => { setCustomModel(e.target.value.trim()); onChange({ model: e.target.value.trim() }); }} />}
            </div>
            {modelKey === 'default' && defModelText && <span className="su-hint mono">지금 기본 모델: {defModelText}</span>}
          </div>
          <div className="su-field"><span>match 경로</span>
            <Lines mono value={d.match ?? []} max={200} onChange={(x) => onChange({ match: x })} add="+ 경로 더하기"
              extra={<button className="btn sm" onClick={() => setPicker('match')}>폴더 고르기</button>} />
            <span className="su-hint">이 경로를 만지는 바깥 세션·프로그램을 이 부서 일로 봅니다. 다른 부서와 겹치지 않게 하세요</span>
          </div>
          <div className="su-field"><span>순서</span><span className="mono">{String(d._order ?? '').padStart(2, '0')}</span></div>
        </div>
      )}

      {problems.length > 0 && <div className="su-warn err">{problems.join(' · ')}</div>}

      {picker && <FolderPicker start={picker === 'workdir' ? d.workdir : workRoot} title={picker === 'workdir' ? '작업 폴더 고르기' : 'match 경로 고르기'}
        shortcuts={[{ label: '작업 루트', path: workRoot }, { label: '부서작업', path: brain ? `${brain}\\부서작업` : '' }]}
        onClose={() => setPicker(null)}
        onPick={(p) => { if (picker === 'workdir') onChange({ workdir: p, _autoDir: false }); else onChange({ match: [...(d.match ?? []).filter(Boolean), p] }); setPicker(null); }} />}
    </div>
  );
}
