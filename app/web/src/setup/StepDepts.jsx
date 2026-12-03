// 4단계 부서: ① 꾸러미 고르기 → ② 부서 다듬기 → ③ 확인·저장 (설계서 7.5)
//   화면 안의 상태는 draft.depts에 그대로 저장된다 — 손대지 않은 기존 부서는 이름만 적고 다시 열 때 서버 값으로 채운다(64KB 한도)
import { useEffect, useMemo, useState } from 'react';
import { api, openSetup } from '../api.js';
import { Icon } from '../icons.jsx';
import { COLORS, Confirm, DiffLines, FIXED_ORDER, Foot, Fold, NAME_BAD, composeRole, emptyRole, errText } from './bits.jsx';
import { DeptEditor, TAG, deptProblems } from './DeptEditor.jsx';
import { normalizeAi } from './EngineCard.jsx';

const TAIL = ['경영지원실', '자원관리부', '비정규직'];
const WALKS = [['pick', '꾸러미 고르기'], ['edit', '부서 다듬기'], ['review', '확인·저장']];

// 비서실 → 일반 부서(지금 순서) → 경영지원실 → 자원관리부 → 비정규직
function arrange(list) {
  const front = list.filter((d) => d.name === '비서실');
  const tail = TAIL.flatMap((n) => list.filter((d) => d.name === n));
  const mid = list.filter((d) => d.name !== '비서실' && !TAIL.includes(d.name));
  return [...front, ...mid, ...tail];
}
function withOrder(list, off) {
  let n = 2;
  return list.map((d) => ({ ...d, _order: FIXED_ORDER[d.name] ?? (off.includes(d.name) ? null : n++) }));
}
const pickColor = (want, used, colors) => {
  const w = String(want ?? '').toLowerCase();
  if (w && !used.has(w)) return want;
  return colors.find((c) => !used.has(c.toLowerCase())) ?? want ?? colors[0];
};

function fromExisting(e) {
  return {
    name: e.name, from: e.name, keep: true, summary: e.summary ?? '', route: e.route ?? '', color: e.color ?? COLORS[0], model: e.model ?? null, engine: e.engine ?? null,
    workdir: e.workdir ?? '', match: e.match ?? [], role: { ...emptyRole(), ...(e.role ?? {}) }, body: e.body ?? '',
    units: (e.units ?? []).map((u) => ({ name: u.name, summary: u.summary ?? '' })), _mode: e.structured ? 'fields' : 'text', _packs: [],
  };
}
function fromPreset(name, p, packId, brain, used, colors) {
  return {
    name, preset: name, summary: p.summary ?? '', route: p.route ?? '', color: pickColor(p.color, used, colors), model: null,
    workdir: p.workdirPath ?? `${brain}\\부서작업\\${name}`, match: [], role: { ...emptyRole(), ...(p.role ?? {}) },
    units: (p.units ?? []).map((u) => ({ name: u.name, summary: u.summary ?? '' })), _mode: 'fields', _packs: packId ? [packId] : [], _pick: p.workdir === '@고르기',
  };
}
// 저장해 두는 모양: 손대지 않은 기존 부서는 이름만
const slim = (d) => (d.keep ? { name: d.name, from: d.from, keep: true, _packs: d._packs ?? [] } : d);
function hydrate(saved, existing) {
  const byName = new Map(existing.map((e) => [e.name, e]));
  const out = [];
  for (const d of saved ?? []) {
    if (d.from) {
      const e = byName.get(d.from);
      if (!e) continue;   // 그 사이 없어진 부서
      out.push(d.keep ? { ...fromExisting(e), _packs: d._packs ?? [] } : { ...d });
    } else out.push({ ...d });
  }
  for (const e of existing) if (!out.some((d) => d.from === e.name)) out.push(fromExisting(e));
  return arrange(out);
}
// 서버로 보내는 DeptInput (화면용 _칸은 뺀다)
function toInput(d) {
  const x = {};
  for (const [k, v] of Object.entries(d)) if (!k.startsWith('_')) x[k] = v;
  x.match = (d.match ?? []).map((s) => s.trim()).filter(Boolean);
  x.units = (d.units ?? []).filter((u) => u.name?.trim()).map((u) => ({ name: u.name.trim(), summary: u.summary ?? '' }));
  x.model = d.model ?? null;
  x.engine = d.engine ?? null;
  if (d._mode === 'text') delete x.role; else delete x.body;
  if (!x.from) delete x.from;
  if (!x.preset) delete x.preset;
  if (!x.keep) delete x.keep;
  return x;
}

export function StepDepts({ w }) {
  const brain = w.paths.brain ?? '';
  const workRoot = w.paths.workRoot ?? '';
  const draft = w.state.draft?.depts ?? {};
  const [presets, setPresets] = useState(null);
  const [existing, setExisting] = useState(null);
  const [protect, setProtect] = useState({});
  const [loadErr, setLoadErr] = useState(null);
  const [walk, setWalk0] = useState(draft.walk ?? 'pick');
  const [packs, setPacks] = useState(draft.packs ?? []);
  const [list, setList] = useState(null);
  const [off, setOff] = useState(draft.off ?? []);
  const [about, setAbout] = useState(draft.about ?? '');
  const [suggestion, setSuggestion] = useState(draft.suggestion ?? null);
  const [company, setCompany] = useState(draft.company ?? '');
  const [sel, setSel] = useState(null);
  const [openPack, setOpenPack] = useState(null);
  const [ask, setAsk] = useState(null);
  const [claudeOk, setClaudeOk] = useState(null);   // 기본 엔진을 쓸 수 있나 (멀티엔진 설계서 7 — 제안은 기본 엔진으로)
  const [eng, setEng] = useState({ engines: null, def: 'claude', label: 'Claude', models: {} });
  const [sugBusy, setSugBusy] = useState(false);
  const [sugErr, setSugErr] = useState(null);
  const [sugRole, setSugRole] = useState(null);
  const [adding, setAdding] = useState(null);
  const [defaultModel, setDefaultModel] = useState(w.state.defaultModel ?? null);

  const colors = presets?.colors?.length ? presets.colors : COLORS;

  // 꾸러미·기존 부서를 받고, 저장해 둔 목록이 있으면 이어서
  const loadExisting = async () => {
    const r = await api.setupDepts();
    setExisting(r.depts ?? []);
    setProtect(r.protected ?? {});
    return r.depts ?? [];
  };
  useEffect(() => {
    (async () => {
      const [p, d] = await Promise.allSettled([api.setupPresets(), loadExisting()]);
      setPresets(p.status === 'fulfilled' ? p.value : { depts: {}, packs: [], error: p.reason?.message });
      if (d.status === 'rejected') { setLoadErr(d.reason?.message); return; }
      const l = hydrate(draft.list, d.value);
      setList(l);
      setSel(l[0]?.name ?? null);
    })();
    api.setupAi().then((a) => {
      const n = normalizeAi(a);
      setClaudeOk(n.multi ? !!n.defEngine?.usable : !!a.claude?.loggedIn);
      if (a.defaultModel) setDefaultModel(a.defaultModel);
      const models = Object.fromEntries(n.engines.filter((e) => e.id !== 'claude' && e.model).map((e) => [e.id, e.model]));
      setEng({ engines: n.multi ? n.engines : null, def: n.def, label: n.defEngine?.label ?? 'Claude', models });
    }).catch(() => setClaudeOk(null));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 바뀔 때마다 draft.depts로 (늦춰 저장)
  const persist = (patch = {}) => {
    const cur = { walk, packs, list: (list ?? []).map(slim), off, about, suggestion, company, ...patch };
    if (patch.list) cur.list = patch.list.map(slim);
    w.save({ draft: { depts: cur } });
  };
  const setWalk = (v) => { setWalk0(v); persist({ walk: v }); };
  const commit = (l, extra = {}) => { const a = arrange(l); setList(a); persist({ list: a, ...extra }); return a; };

  const exByName = useMemo(() => new Map((existing ?? []).map((e) => [e.name, e])), [existing]);
  const packById = useMemo(() => new Map((presets?.packs ?? []).map((p) => [p.id, p])), [presets]);
  const packDepts = useMemo(() => new Set(packs.flatMap((id) => packById.get(id)?.depts ?? [])), [packs, packById]);
  const ordered = useMemo(() => withOrder(list ?? [], off), [list, off]);
  const active = ordered.filter((d) => !off.includes(d.name));
  const tagOf = (d) => (off.includes(d.name) ? 'off' : !d.from ? 'new' : d.keep ? 'keep' : 'edit');
  const usedColors = (l) => new Set(l.map((d) => String(d.color ?? '').toLowerCase()));

  // ── 꾸러미 넣고 빼기 ──
  const addPreset = (l, name, packId) => {
    const i = l.findIndex((d) => d.name === name);
    if (i >= 0) return l.map((d, j) => (j === i && packId && !(d._packs ?? []).includes(packId) ? { ...d, _packs: [...(d._packs ?? []), packId] } : d));
    const p = presets?.depts?.[name];
    if (!p) return l;
    return [...l, fromPreset(name, p, packId, brain, usedColors(l), colors)];
  };
  const togglePack = (id) => {
    const pack = packById.get(id);
    if (!pack) return;
    if (!packs.includes(id)) {
      let l = list;
      for (const name of pack.depts ?? []) l = addPreset(l, name, id);
      const np = [...packs, id];
      setPacks(np);
      commit(l, { packs: np });
      return;
    }
    const np = packs.filter((x) => x !== id);
    const drop = (keepDirty) => {
      const l = list.flatMap((d) => {
        if (d.from || !(d._packs ?? []).includes(id)) return [d];
        const rest = d._packs.filter((x) => x !== id);
        if (rest.length || d._src) return [{ ...d, _packs: rest }];
        if (d._dirty && keepDirty) return [{ ...d, _packs: rest }];
        return [];
      });
      setPacks(np);
      commit(l, { packs: np });
    };
    const dirty = list.filter((d) => !d.from && d._dirty && (d._packs ?? []).length === 1 && d._packs[0] === id && !d._src);
    if (dirty.length) {
      setAsk({ title: '고친 내용이 사라져요', ok: '빼기', body: <p>{dirty.map((d) => d.name).join(' · ')}은(는) 고친 부서예요. 꾸러미를 빼면 고친 내용이 사라져요.</p>, onOk: () => { drop(false); setAsk(null); } });
    } else drop(false);
  };
  const toggleOne = (name, packId) => {
    const d = list.find((x) => x.name === name);
    if (d?.from) return;
    if (d) {
      const go = () => { commit(list.filter((x) => x !== d)); setAsk(null); };
      if (d._dirty) setAsk({ title: '고친 내용이 사라져요', ok: '빼기', body: <p>{name}을(를) 빼면 고친 내용이 사라져요.</p>, onOk: go });
      else go();
    } else commit(addPreset(list, name, packId));
  };

  // ── 말로 설명해서 제안받기 ──
  const suggest = async () => {
    setSugBusy(true); setSugErr(null);
    try {
      const r = await api.setupSuggest(about.trim());
      const s = { depts: r.depts ?? [], note: r.note ?? '', checked: (r.depts ?? []).map((d) => d.name) };
      setSuggestion(s); persist({ suggestion: s, about });
    } catch (e) { setSugErr(e.message); } finally { setSugBusy(false); }
  };
  const takeSuggestion = () => {
    let l = list;
    for (const s of suggestion.depts.filter((x) => suggestion.checked.includes(x.name))) {
      if (l.some((d) => d.name === s.name)) continue;
      l = [...l, {
        name: s.name, summary: s.summary ?? '', route: s.route ?? '', color: pickColor(s.color, usedColors(l), colors), model: null,
        workdir: s.workdir || `${brain}\\부서작업\\${s.name}`, match: s.match ?? [], role: { ...emptyRole(), ...(s.role ?? {}) },
        units: (s.units ?? []).map((u) => ({ name: u.name, summary: u.summary ?? '' })), _mode: 'fields', _packs: [], _src: 'ai',
      }];
    }
    setSuggestion(null);
    commit(l, { suggestion: null });
  };

  // ── 빈 부서 ──
  const addBlank = (name0) => {
    const name = name0.trim();
    if (!name) { setAdding(null); return; }
    if (NAME_BAD.test(name) || name.length > 40) { setAdding({ name: name0, err: '이름에 쓸 수 없는 글자가 있거나 너무 길어요' }); return; }
    if (list.some((d) => d.name === name)) { setAdding({ name: name0, err: '같은 이름의 부서가 있어요' }); return; }
    const d = { name, summary: '', route: '', color: pickColor(null, usedColors(list), colors), model: null, workdir: `${brain}\\부서작업\\${name}`, _autoDir: true, match: [], role: emptyRole(), units: [], _mode: 'fields', _packs: [], _src: 'manual' };
    setAdding(null);
    commit([...list, d], { walk: 'edit' });
    setWalk0('edit');
    setSel(name);
  };

  // ── 다듬기 ──
  const cur = ordered.find((d) => d.name === sel) ?? ordered[0];
  const update = (patch) => {
    if (!cur) return;
    const i = list.findIndex((d) => d.name === cur.name);
    const l = list.map((d, j) => (j === i ? { ...d, ...patch, keep: false, _dirty: true } : d));
    if (patch.name != null && patch.name !== cur.name) setSel(patch.name);
    commit(l);
  };
  const setOffName = (name, on) => {
    const n = on ? [...new Set([...off, name])] : off.filter((x) => x !== name);
    setOff(n); persist({ off: n });
  };
  const move = (name, dir) => {
    const mid = list.filter((d) => d.name !== '비서실' && !TAIL.includes(d.name));
    const i = mid.findIndex((d) => d.name === name);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= mid.length) return;
    [mid[i], mid[j]] = [mid[j], mid[i]];
    commit([...list.filter((d) => d.name === '비서실'), ...mid, ...list.filter((d) => TAIL.includes(d.name))]);
  };
  const problems = active.flatMap((d) => deptProblems(d, active, eng.def, eng.engines).map((p) => `${d.name || '(이름 없음)'}: ${p}`));

  // ── 확인·저장 ──
  const [createDirs, setCreateDirs] = useState(true);
  const [plan, setPlan] = useState(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [planErr, setPlanErr] = useState(null);
  const [openRow, setOpenRow] = useState(null);
  const [confirmed, setConfirmed] = useState([]);
  const [applyBusy, setApplyBusy] = useState(false);
  const [saved, setSaved] = useState(null);   // { res, undo: bool, msg }
  const needCompany = active.some((d) => d.name === '경영지원실' && !d.from && d.preset === '경영지원실');
  const input = () => ({ depts: active.map(toInput), remove: off, createDirs, ...(needCompany ? { company: company.trim() } : {}) });
  const getPlan = async (cd = createDirs) => {
    setPlanBusy(true); setPlanErr(null);
    try { setPlan(await api.setupPlan({ ...input(), createDirs: cd })); } catch (e) { setPlan(null); setPlanErr(e.message); } finally { setPlanBusy(false); }
  };
  useEffect(() => { if (walk === 'review' && list && !saved) getPlan(); }, [walk, list == null]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = async () => {
    setApplyBusy(true); setPlanErr(null);
    try {
      const res = await api.setupApply({ ...input(), hash: plan.hash, confirmed });
      setSaved({ res, undo: true });
      setTimeout(() => setSaved((s) => (s && s.res === res ? { ...s, undo: false } : s)), 8000);
      // 저장한 뒤로는 모두 기존 부서다 — 다시 고치면 그 차이만
      const ex = await loadExisting().catch(() => null);
      if (ex) { const l = hydrate([], ex); setList(l); setOff([]); setConfirmed([]); persist({ list: l, off: [] }); }
      w.save({ done: { ...(w.state.done ?? {}), depts: true }, skipped: (w.state.skipped ?? []).filter((x) => x !== 'depts') });
    } catch (e) {
      if (e.status === 409) { await getPlan(); setPlanErr('문서가 그 사이 바뀌었어요. 계획을 다시 확인해 주세요.'); } else setPlanErr(errText(e));
    } finally { setApplyBusy(false); }
  };
  const undo = async () => {
    try {
      const r = await api.setupUndo();
      if (r.ok === false) { setSaved((s) => ({ ...s, undo: false, msg: r.reason ?? '휴지통으로 보낸 부서가 있어 자동으로 되돌릴 수 없어요. 휴지통에서 직접 되살린 뒤 부서 단계를 다시 저장하세요.' })); return; }
      const ex = await loadExisting().catch(() => null);
      if (ex) { const l = hydrate([], ex); setList(l); persist({ list: l }); }
      setSaved(null); setPlan(null); setWalk('edit');
    } catch (e) { setSaved((s) => ({ ...s, msg: e.message })); }
  };

  // 오류 줄 맨 앞 부서 이름 → 그 부서 편집으로
  const deptOfError = (msg) => active.find((d) => msg.includes(`부서/${d.name}/`) || msg.startsWith(`${d.name}:`) || msg.startsWith(d.name))?.name;

  if (loadErr) return <div><h1 className="su-h1">부서</h1><div className="su-warn err">{loadErr}</div><Foot><button className="btn ghost" onClick={w.back}>← 뒤로</button></Foot></div>;
  if (!list || !presets) return <div><h1 className="su-h1">부서</h1><div className="su-hint">부서와 꾸러미를 불러오는 중…</div><Foot /></div>;

  const lockChips = Object.entries(protect).filter(([, p]) => p.level === 'lock' || p.level === 'warn').filter(([n]) => list.some((d) => d.name === n));

  const walkBar = (
    <div className="su-walk" role="tablist" aria-label="부서 단계">
      {WALKS.map(([k, l], i) => (
        <span key={k} className="su-walk-i">
          {i > 0 && <span className="su-walk-sep" />}
          <button role="tab" className={walk === k ? 'on' : ''} disabled={!!saved && k !== 'review'} onClick={() => setWalk(k)}><span className="mono">{i + 1}</span> {l}</button>
        </span>
      ))}
    </div>
  );

  // ① 고르기
  const pickView = (
    <>
      <p className="su-sub">하는 일에 가까운 꾸러미를 고르세요. 여러 개를 섞어도 됩니다.</p>
      {presets.error && <div className="su-warn">꾸러미를 읽지 못했어요 — {presets.error}. 빈 부서 추가는 쓸 수 있어요.</div>}
      <div className="su-grid">
        {(presets.packs ?? []).map((p) => {
          const on = packs.includes(p.id);
          const open = openPack === p.id;
          return (
            <div key={p.id} className={`su-card su-pack ${on ? 'on' : ''}`}>
              <button className="su-pack-body" onClick={() => setOpenPack(open ? null : p.id)} aria-expanded={open}>
                <b className="su-pack-name">{p.name}</b>
                <span className="su-pack-for">{p.for}</span>
                <span className="su-chips">
                  {(p.depts ?? []).length === 0 && <span className="faint">기본 부서만</span>}
                  {(p.depts ?? []).map((n) => <span key={n} className="su-chip"><span className="dot" style={{ '--c': presets.depts?.[n]?.color }} />{n}</span>)}
                </span>
              </button>
              {open && (p.depts ?? []).length > 0 && (
                <div className="su-pack-more">
                  {p.depts.map((n) => {
                    const inList = list.some((d) => d.name === n);
                    const ex = list.find((d) => d.name === n)?.from;
                    return (
                      <label key={n} className="su-check">
                        <input type="checkbox" checked={inList} disabled={!!ex} onChange={() => toggleOne(n, p.id)} />
                        <b>{n}</b><span className="muted">{presets.depts?.[n]?.summary}</span>{ex && <span className="faint">이미 있음</span>}
                      </label>
                    );
                  })}
                </div>
              )}
              <div className="su-pack-foot">
                <span className="grow" />
                <button className={`btn sm ${on ? '' : 'ghost'}`} onClick={() => togglePack(p.id)}>{on ? <span className="su-ok">고름 ✓</span> : '고르기'}</button>
              </div>
            </div>
          );
        })}
      </div>

      <section className="su-card">
        <h2 className="su-h2">말로 설명해서 제안받기 <span className="muted">— {eng.label} 로그인 필요</span></h2>
        {claudeOk === false ? (
          <div className="su-hint">2단계에서 {eng.label}에 로그인하면 쓸 수 있어요 · <button className="linkbtn" onClick={() => (w.only ? openSetup('ai') : w.go('ai'))}>AI 연결로 가기</button></div>
        ) : (<>
          <textarea className="su-input su-area" value={about} maxLength={2000} placeholder="예: 유튜브 요리 채널을 혼자 운영하고 주 2회 올려요. 협찬 메일 답장과 정산도 직접 합니다."
            onChange={(e) => { setAbout(e.target.value); persist({ about: e.target.value }); }} />
          <div className="su-inline">
            <span className="su-hint">{about.trim().length < 20 ? '20자 이상 적어 주세요' : `${about.trim().length}자`}</span>
            <span className="grow" />
            <button className="btn" disabled={sugBusy || about.trim().length < 20} onClick={suggest}>{sugBusy ? '제안 만드는 중… 20~40초' : '부서 구성 제안받기'}</button>
          </div>
        </>)}
        {sugErr && <div className="su-warn">{sugErr}</div>}
        {suggestion && (
          <div className="su-sug">
            <div className="su-hint">{eng.label}의 제안이에요. 체크한 부서만 들어갑니다. 넣은 뒤에도 고칠 수 있어요.</div>
            {suggestion.note && <div className="su-quote">{suggestion.note}</div>}
            {suggestion.depts.length === 0 && <div className="su-hint">제안된 부서가 없어요.</div>}
            {suggestion.depts.map((s) => (
              <div key={s.name} className="su-sug-row">
                <label className="su-check">
                  <input type="checkbox" checked={suggestion.checked.includes(s.name)} onChange={(e) => {
                    const c = e.target.checked ? [...suggestion.checked, s.name] : suggestion.checked.filter((x) => x !== s.name);
                    const n = { ...suggestion, checked: c }; setSuggestion(n); persist({ suggestion: n });
                  }} />
                  <b>{s.name}</b><span className="muted">{s.summary}</span>
                </label>
                <Fold label="역할 보기" open={sugRole === s.name} onToggle={() => setSugRole(sugRole === s.name ? null : s.name)} />
                {sugRole === s.name && <pre className="su-pre mono">{composeRole(s.name, s.role ?? {})}</pre>}
              </div>
            ))}
            <div className="su-inline">
              <span className="grow" />
              <button className="btn ghost" onClick={() => { setSuggestion(null); persist({ suggestion: null }); }}>버리기</button>
              <button className="btn" disabled={!suggestion.checked.length} onClick={takeSuggestion}>고른 부서에 넣기 ({suggestion.checked.length})</button>
            </div>
          </div>
        )}
      </section>

      <div className="su-card su-sticky">
        <div className="su-inline wrap">
          <b>고른 부서 {active.length}개</b>
          <span className="su-chips">
            {active.filter((d) => !protect[d.name] || protect[d.name].level === 'name').map((d) => <span key={d.name} className="su-chip"><span className="dot" style={{ '--c': d.color }} />{d.name}</span>)}
            {lockChips.map(([n, p]) => <span key={n} className="su-chip lock" title={p.why}><Icon name="lock" size={11} />{n}</span>)}
          </span>
          <span className="grow" />
          {adding ? (
            <span className="su-inline">
              <input className="su-input" autoFocus value={adding.name} maxLength={40} placeholder="새 부서 이름"
                onChange={(e) => setAdding({ name: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) addBlank(adding.name); if (e.key === 'Escape') { e.stopPropagation(); setAdding(null); } }} />
              <button className="btn sm" onClick={() => addBlank(adding.name)}>추가</button>
            </span>
          ) : <button className="btn sm" onClick={() => setAdding({ name: '' })}><Icon name="plus" size={12} />빈 부서 직접 추가</button>}
        </div>
        {adding?.err && <div className="su-hint err">{adding.err}</div>}
        {needCompany && (
          <label className="su-field su-company"><span>회사 폴더 이름</span>
            <input className="su-input" value={company} maxLength={40} placeholder="예: 내회사" onChange={(e) => { setCompany(e.target.value); persist({ company: e.target.value }); }} />
            <span className="su-hint">예: 내회사 — <code className="mono">부서작업\경영지원실\&lt;이름&gt;\</code>에 세무달력과 기준표가 들어갑니다. 한국 사업자용 세무달력이 함께 들어와요.</span>
          </label>
        )}
      </div>
    </>
  );

  // ② 다듬기
  const curTag = cur ? tagOf(cur) : null;
  const curEx = cur?.from ? exByName.get(cur.from) : null;
  const curProt = cur ? protect[cur.name] : null;
  const records = curEx?.records ?? 0;
  const editHead = cur && (
    <div className="su-ed-head">
      <span className="dot big" style={{ '--c': cur.color }} />
      <b className="su-ed-name">{cur.name || '(이름 없음)'}</b>
      <span className={`su-tag t-${curTag}`}>{TAG[curTag]}</span>
      <span className="grow" />
      {curProt?.level === 'lock' ? <span className="su-lock" title={curProt.why}><Icon name="lock" size={13} />{curProt.why}</span>
        : cur.from ? (off.includes(cur.name)
          ? <button className="btn sm" onClick={() => setOffName(cur.name, false)}>다시 쓰기</button>
          : <button className="btn sm" disabled={records > 0} title={records > 0 ? `이 부서 앞으로 기록 ${records}건이 있어 쓰지 않음으로 바꿀 수 없어요.` : curProt?.why ?? ''} onClick={() => setOffName(cur.name, true)}>쓰지 않음으로</button>)
          : <button className="btn sm danger" onClick={() => { const l = list.filter((d) => d.name !== cur.name); commit(l); setSel(l[0]?.name ?? null); }}>빼기</button>}
    </div>
  );
  const editNotice = cur && (<>
    {curProt && curProt.level !== 'lock' && <div className="su-hint"><Icon name="lock" size={11} /> {curProt.why}</div>}
    {cur.from && records > 0 && !curProt && <div className="su-hint">이 부서 앞으로 기록 {records}건이 있어 쓰지 않음으로 바꿀 수 없어요.</div>}
    {cur.from && !curProt && packs.length > 0 && !packDepts.has(cur.name) && !off.includes(cur.name) && records === 0 && (
      <div className="su-hint">이 꾸러미에는 없는 부서예요 · <button className="linkbtn" onClick={() => setOffName(cur.name, true)}>쓰지 않음으로</button></div>
    )}
  </>);
  const editView = (
    <div className="su-split">
      <div className="su-list" role="listbox" aria-label="부서 목록">
        {ordered.map((d) => {
          const t = tagOf(d);
          const fixed = d.name === '비서실' || TAIL.includes(d.name);
          return (
            <div key={d.name || d._order} className={`su-item ${cur === d || cur?.name === d.name ? 'on' : ''} ${t === 'off' ? 'off' : ''}`}>
              <button className="su-item-main" onClick={() => setSel(d.name)}>
                <span className="mono faint">{d._order == null ? '--' : String(d._order).padStart(2, '0')}</span>
                <span className="dot" style={{ '--c': d.color }} />
                <span className="su-item-name">{d.name || '(이름 없음)'}</span>
                {d.engine && d.engine !== eng.def && <span className="su-hint">{eng.engines?.find((e) => e.id === d.engine)?.label ?? d.engine}</span>}
                {protect[d.name]?.level === 'lock' && <Icon name="lock" size={11} className="faint" />}
                <span className={`su-tag t-${t}`}>{TAG[t]}</span>
              </button>
              {!fixed && <span className="su-item-mv">
                <button className="iconbtn sm" aria-label="위로" onClick={() => move(d.name, -1)}>▲</button>
                <button className="iconbtn sm" aria-label="아래로" onClick={() => move(d.name, 1)}>▼</button>
              </span>}
            </div>
          );
        })}
        <div className="su-list-add">
          {adding ? (
            <input className="su-input" autoFocus value={adding.name} maxLength={40} placeholder="새 부서 이름 · Enter"
              onChange={(e) => setAdding({ name: e.target.value })} onBlur={() => !adding.name.trim() && setAdding(null)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) addBlank(adding.name); if (e.key === 'Escape') { e.stopPropagation(); setAdding(null); } }} />
          ) : <button className="linkbtn" onClick={() => setAdding({ name: '' })}>+ 부서 추가</button>}
          {adding?.err && <div className="su-hint err">{adding.err}</div>}
        </div>
      </div>
      <div className="su-card su-ed-card">
        {cur ? (
          <DeptEditor key={`${cur.from ?? 'new'}:${list.indexOf(list.find((d) => d.name === cur.name))}`} dept={cur} all={active} protect={curProt}
            colors={colors} brain={brain} workRoot={workRoot} engines={eng.engines} defaultEngine={eng.def} defaultModel={{ ...eng.models, ...(defaultModel ? { claude: defaultModel } : {}) }}
            existingUnits={(curEx?.units ?? []).map((u) => u.name)} onChange={update} head={editHead} notice={editNotice} />
        ) : <div className="su-hint">왼쪽에서 부서를 고르세요.</div>}
      </div>
    </div>
  );

  // ③ 확인·저장
  const counts = plan ? (() => {
    const rule = (r) => /^부서\/[^/]+\/규칙\.md$/.test(r);
    const secretaryKeep = list.find((d) => d.name === '비서실')?.keep !== false;
    const together = (plan.update ?? []).filter((u) => u.rel === '비서실장.md' || (u.rel === '부서/비서실/규칙.md' && secretaryKeep));
    return {
      a: (plan.create ?? []).filter((c) => rule(c.rel)).length,
      b: (plan.update ?? []).filter((u) => rule(u.rel) && !together.includes(u)).length,
      c: (plan.trash ?? []).length,
      d: together.length,
    };
  })() : null;
  const needConfirm = (plan?.confirms ?? []).map((c) => c.dept);
  const allConfirmed = needConfirm.every((n) => confirmed.includes(n));
  const rows = plan ? [
    ...(plan.create ?? []).map((c) => ({ k: `c:${c.rel}`, op: '+', rel: c.rel, note: '새로', text: c.text })),
    ...(plan.update ?? []).map((u) => ({ k: `u:${u.rel}`, op: '~', rel: u.rel, note: u.note ?? '고침', lines: u.lines })),
    ...(plan.trash ?? []).map((t) => ({ k: `t:${t.rel}`, op: '−', rel: `${t.rel}/`, note: '휴지통으로' })),
    ...(plan.mkdirs ?? []).map((m) => ({ k: `m:${m}`, op: '+', rel: m, note: '폴더 새로 만듦' })),
    ...(plan.copies ?? []).map((c) => ({ k: `p:${c.to}`, op: '+', rel: c.to, note: '예시에서 복사' })),
  ] : [];
  const reviewView = (
    <div>
      {saved ? (
        <section className="su-card">
          <div className="su-saved">
            <span className="dot" style={{ '--c': 'var(--s-done)' }} />
            <b>새 부서 {saved.res.depts ?? 0}개 · 새 문서 {saved.res.created ?? 0} · 고친 문서 {saved.res.updated ?? 0} · 휴지통 {saved.res.trashed ?? 0}</b>
            {saved.undo && <button className="linkbtn" onClick={undo}>되돌리기</button>}
          </div>
          {saved.res.check && <div className="su-hint">형식 검사: 오류 {saved.res.check.errors ?? 0} · 경고 {saved.res.check.warnings ?? 0}</div>}
          {saved.msg && <div className="su-warn">{saved.msg}</div>}
        </section>
      ) : (<>
        {planBusy && <div className="su-hint">계획을 계산하는 중…</div>}
        {planErr && <div className="su-warn err">{planErr}</div>}
        {plan && (<>
          <div className="su-plan-sum">만들 부서 {counts.a} · 고칠 부서 {counts.b} · 휴지통으로 {counts.c} · 함께 고치는 문서 {counts.d}</div>
          <section className="su-card su-plan">
            {rows.length === 0 && <div className="su-hint">바뀌는 파일이 없어요.</div>}
            {rows.map((r) => {
              const can = r.text != null || r.lines;
              return (
                <div key={r.k}>
                  <button className={`su-plan-row ${can ? '' : 'flat'}`} onClick={() => can && setOpenRow(openRow === r.k ? null : r.k)} aria-expanded={can ? openRow === r.k : undefined}>
                    <span className={`su-plan-op mono op-${r.op === '+' ? 'add' : r.op === '~' ? 'upd' : 'del'}`}>{r.op}</span>
                    <span className="su-plan-rel mono">{r.rel}</span>
                    <span className="su-plan-note">{r.note}</span>
                  </button>
                  {openRow === r.k && (r.text != null ? <pre className="su-pre mono">{r.text}</pre> : <DiffLines lines={r.lines ?? []} />)}
                </div>
              );
            })}
          </section>
          <label className="su-check">
            <input type="checkbox" checked={createDirs} onChange={(e) => { setCreateDirs(e.target.checked); getPlan(e.target.checked); }} />
            없는 작업 폴더는 저장할 때 만듭니다
          </label>
          {(plan.confirms ?? []).map((c) => (
            <div key={c.dept} className="su-warn">
              <label className="su-check">
                <input type="checkbox" checked={confirmed.includes(c.dept)} onChange={(e) => setConfirmed(e.target.checked ? [...confirmed, c.dept] : confirmed.filter((x) => x !== c.dept))} />
                <b>{c.dept}</b> — {c.why} · 알고 지웁니다
              </label>
            </div>
          ))}
          {(plan.errors ?? []).map((e, i) => {
            const d = deptOfError(e);
            return <div key={i} className="su-warn err">{d ? <button className="linkbtn" onClick={() => { setSel(d); setWalk('edit'); }}>{d}</button> : null} {d ? e.replace(d, '').replace(/^[:\s]+/, '') : e}</div>;
          })}
          {(plan.warnings ?? []).length > 0 && (
            <div className="su-warns">{plan.warnings.map((x, i) => <div key={i} className="su-hint">경고 · {x}</div>)}</div>
          )}
        </>)}
      </>)}
    </div>
  );

  const canSave = plan && !(plan.errors ?? []).length && allConfirmed && !applyBusy && !planBusy;
  return (
    <div>
      <h1 className="su-h1">{w.only ? '부서 추가·고치기' : '부서'}</h1>
      {walkBar}
      {walk === 'pick' ? pickView : walk === 'edit' ? editView : reviewView}

      {ask && <Confirm title={ask.title} ok={ask.ok} danger body={ask.body} onOk={ask.onOk} onCancel={() => setAsk(null)} />}

      <Foot>
        {walk === 'pick' && (<>
          {!w.only && <button className="btn ghost" onClick={w.back}>← 뒤로</button>}
          <span className="grow" />
          <button className="btn" onClick={() => (w.only ? w.exit() : w.next('depts', { skip: true }))}>기본 부서 그대로 쓰기</button>
          <button className="btn primary" onClick={() => setWalk('edit')}>다음: 다듬기 →</button>
        </>)}
        {walk === 'edit' && (<>
          <button className="btn ghost" onClick={() => setWalk('pick')}>← 고르기</button>
          <span className="grow" />
          {problems.length > 0 && <span className="su-hint err" title={problems.join('\n')}>고칠 곳 {problems.length}개</span>}
          <button className="btn primary" disabled={problems.length > 0} onClick={() => { setPlan(null); setConfirmed([]); setWalk('review'); }}>다음: 확인 →</button>
        </>)}
        {walk === 'review' && (saved ? (<>
          <span className="grow" />
          {w.only ? <button className="btn primary" onClick={() => w.exit('#/map')}>지도에서 보기</button>
            : <button className="btn primary" onClick={() => w.next('depts')}>다음: 마무리 →</button>}
        </>) : (<>
          <button className="btn ghost" onClick={() => setWalk('edit')}>← 다듬기로</button>
          <span className="grow" />
          <button className="btn primary" disabled={!canSave} onClick={apply}>{applyBusy ? '저장하는 중…' : '저장'}</button>
        </>))}
      </Foot>
    </div>
  );
}
